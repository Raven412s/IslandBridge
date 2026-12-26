Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Ensure UTF-8 without BOM on both stdout and stdin so JSON lines (including emoji/Unicode) round-trip cleanly.
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8NoBom
[Console]::InputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom

Add-Type -AssemblyName System.Runtime.WindowsRuntime

$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$mediaPropsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$playbackStatusType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus, Windows.Media.Control, ContentType = WindowsRuntime]
$streamType = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]

$asTaskGeneric = @([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and
    $_.IsGenericMethodDefinition -and
    $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

if ($null -eq $asTaskGeneric) {
    throw 'Could not locate WindowsRuntimeSystemExtensions.AsTask<T>(IAsyncOperation<T>).'
}

function Await-WinRtOperation {
    param(
        [Parameter(Mandatory = $true)] $Operation,
        [Parameter(Mandatory = $true)] [Type] $ResultType,
        [int] $TimeoutMs = 5000
    )
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $task = $asTask.Invoke($null, @($Operation))
    $completed = $task.Wait($TimeoutMs)
    if (-not $completed) {
        throw "WinRT operation timed out for $($ResultType.FullName)"
    }
    if ($task.IsFaulted) {
        if ($null -ne $task.Exception -and $null -ne $task.Exception.InnerException) {
            throw $task.Exception.InnerException
        }
        throw $task.Exception
    }
    return $task.Result
}

function Write-MediaStateJson {
    param(
        [Parameter(Mandatory = $true)] [bool] $Playing,
        [Parameter(Mandatory = $true)] [AllowEmptyString()] [string] $Title,
        [Parameter(Mandatory = $true)] [AllowEmptyString()] [string] $Artist,
        [Parameter(Mandatory = $true)] [AllowEmptyString()] [string] $Album,
        [Parameter(Mandatory = $true)] [AllowEmptyString()] [string] $SourceApp,
        [Parameter(Mandatory = $true)] [int64] $PositionMs,
        [Parameter(Mandatory = $true)] [int64] $DurationMs,
        [AllowNull()] $ThumbnailDataUrl,
        [Parameter(Mandatory = $true)] [bool] $CanSeek
    )
    # PowerShell coerces $null to "" for [string]-typed params; keep JSON null explicit.
    $thumbValue = if ([string]::IsNullOrEmpty($ThumbnailDataUrl)) { $null } else { [string]$ThumbnailDataUrl }
    $payload = [ordered]@{
        playing          = $Playing
        title            = $Title
        artist           = $Artist
        album            = $Album
        sourceApp        = $SourceApp
        positionMs       = $PositionMs
        durationMs       = $DurationMs
        thumbnailDataUrl = $thumbValue
        canSeek          = $CanSeek
        updatedAt        = [DateTimeOffset]::UtcNow.ToString('o')
    }
    $json = $payload | ConvertTo-Json -Compress -Depth 3
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}

function Convert-ThumbnailToDataUrl {
    param($ThumbnailRef)
    if ($null -eq $ThumbnailRef) {
        return $null
    }
    $winStream = $null
    $netStream = $null
    $memStream = $null
    try {
        $winStream = Await-WinRtOperation -Operation ($ThumbnailRef.OpenReadAsync()) -ResultType $streamType
        if ($null -eq $winStream) {
            return $null
        }
        $mimeType = 'image/png'
        $rawContentType = $winStream.ContentType
        if (-not [string]::IsNullOrWhiteSpace($rawContentType)) {
            $candidate = ([string]$rawContentType).Split(';')[0].Trim().ToLowerInvariant()
            if ($candidate.StartsWith('image/')) {
                $mimeType = $candidate
            }
        }
        $netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($winStream)
        $memStream = New-Object System.IO.MemoryStream
        $buffer = New-Object byte[] 16384
        $totalBytes = 0
        $maxBytes = 2097152 # 2 MiB cap for album art IPC payloads
        while ($true) {
            $read = $netStream.Read($buffer, 0, $buffer.Length)
            if ($read -le 0) {
                break
            }
            $totalBytes += $read
            if ($totalBytes -gt $maxBytes) {
                return $null
            }
            $memStream.Write($buffer, 0, $read)
        }
        if ($totalBytes -eq 0) {
            return $null
        }
        $base64 = [Convert]::ToBase64String($memStream.ToArray())
        return "data:$mimeType;base64,$base64"
    } catch {
        return $null
    } finally {
        if ($null -ne $memStream) { $memStream.Dispose() }
        if ($null -ne $netStream) { $netStream.Dispose() }
        if ($null -ne $winStream) { $winStream.Dispose() }
    }
}

function Select-ActiveMediaSession {
    param(
        [Parameter(Mandatory = $true)] $Manager
    )
    $current = $null
    try {
        $current = $Manager.GetCurrentSession()
    } catch {
        $current = $null
    }

    $sessions = @()
    try {
        $rawSessions = $Manager.GetSessions()
        if ($null -ne $rawSessions) {
            foreach ($s in $rawSessions) {
                if ($null -ne $s) {
                    $sessions += $s
                }
            }
        }
    } catch {
        $sessions = @()
    }

    if ($sessions.Count -eq 0) {
        return $current
    }

    # Prefer actively playing sessions (handles Opera / Opera GX alongside paused Chrome/Spotify).
    $bestPlaying = $null
    $bestPlayingUpdated = [DateTimeOffset]::MinValue
    $bestPlayingIsCurrent = $false
    foreach ($s in $sessions) {
        try {
            $pb = $s.GetPlaybackInfo()
            if ($null -ne $pb -and $pb.PlaybackStatus -eq $playbackStatusType::Playing) {
                $tl = $s.GetTimelineProperties()
                $updated = if ($null -ne $tl -and $tl.LastUpdatedTime.Year -gt 1970) { $tl.LastUpdatedTime } else { [DateTimeOffset]::MinValue }
                $isCurrent = ($null -ne $current -and $s.SourceAppUserModelId -eq $current.SourceAppUserModelId)
                if (
                    $null -eq $bestPlaying -or
                    $updated -gt $bestPlayingUpdated -or
                    ($updated -eq $bestPlayingUpdated -and $isCurrent -and -not $bestPlayingIsCurrent)
                ) {
                    $bestPlaying = $s
                    $bestPlayingUpdated = $updated
                    $bestPlayingIsCurrent = $isCurrent
                }
            }
        } catch {
            # Skip transient session query failure.
        }
    }

    if ($null -ne $bestPlaying) {
        return $bestPlaying
    }

    if ($null -ne $current) {
        return $current
    }

    return $sessions[0]
}

function Format-SourceAppName {
    param([AllowEmptyString()] [string] $RawId)
    if ([string]::IsNullOrWhiteSpace($RawId)) {
        return ''
    }
    $lower = $RawId.ToLowerInvariant()
    if ($lower -match 'opera[\s_-]*gx') { return 'Opera GX' }
    if ($lower -match 'opera') { return 'Opera' }
    if ($lower -match 'chrome') { return 'Chrome' }
    if ($lower -match 'msedge|edge') { return 'Edge' }
    if ($lower -match 'firefox') { return 'Firefox' }
    if ($lower -match 'brave') { return 'Brave' }
    if ($lower -match 'spotify') { return 'Spotify' }
    if ($lower -match 'vlc') { return 'VLC' }
    return $RawId
}

function Invoke-MediaCommand {
    param(
        $Manager,
        [string] $RawLine
    )
    if ([string]::IsNullOrWhiteSpace($RawLine)) {
        return 'noop'
    }
    try {
        $cmdObj = $RawLine | ConvertFrom-Json
    } catch {
        return 'noop'
    }
    if ($null -eq $cmdObj) {
        return 'noop'
    }
    $cmdProp = $cmdObj.PSObject.Properties['cmd']
    if ($null -eq $cmdProp -or -not ($cmdProp.Value -is [string])) {
        return 'noop'
    }
    $cmd = $cmdProp.Value.Trim().ToLowerInvariant()
    if ($cmd -eq 'quit') {
        return 'quit'
    }
    if ($null -eq $Manager) {
        return 'noop'
    }
    try {
        $session = Select-ActiveMediaSession -Manager $Manager
        if ($null -eq $session) {
            return 'noop'
        }
        switch ($cmd) {
            'play' {
                $null = Await-WinRtOperation -Operation ($session.TryPlayAsync()) -ResultType ([bool])
            }
            'pause' {
                $null = Await-WinRtOperation -Operation ($session.TryPauseAsync()) -ResultType ([bool])
            }
            'toggle' {
                $null = Await-WinRtOperation -Operation ($session.TryTogglePlayPauseAsync()) -ResultType ([bool])
            }
            'next' {
                $null = Await-WinRtOperation -Operation ($session.TrySkipNextAsync()) -ResultType ([bool])
            }
            'prev' {
                $null = Await-WinRtOperation -Operation ($session.TrySkipPreviousAsync()) -ResultType ([bool])
            }
            'seek' {
                $posProp = $cmdObj.PSObject.Properties['positionMs']
                if ($null -eq $posProp -or $null -eq $posProp.Value) {
                    return 'noop'
                }
                $posMs = [double]$posProp.Value
                if ([double]::IsNaN($posMs) -or [double]::IsInfinity($posMs) -or $posMs -lt 0) {
                    return 'noop'
                }
                $timeline = $session.GetTimelineProperties()
                $startTicks = [int64]0
                if ($null -ne $timeline) {
                    $startTicks = [int64]$timeline.StartTime.Ticks
                    $durationMs = ($timeline.EndTime - $timeline.StartTime).TotalMilliseconds
                    if ($durationMs -gt 0 -and $posMs -gt $durationMs) {
                        $posMs = $durationMs
                    }
                }
                $targetTicks = $startTicks + ([int64][Math]::Round($posMs) * [int64]10000)
                $null = Await-WinRtOperation -Operation ($session.TryChangePlaybackPositionAsync($targetTicks)) -ResultType ([bool])
            }
            default {
                return 'noop'
            }
        }
        return 'ran'
    } catch {
        return 'noop'
    }
}

$manager = $null
$running = $true
$lastTrackKey = ''
$lastThumbnailDataUrl = $null
$lastStateSignature = ''
$lastPollUtc = [DateTimeOffset]::MinValue
$forcePoll = $true
# On .NET Framework 4.x / PowerShell 5.1, Console.In.ReadLineAsync() runs synchronously on
# redirected stdin (SyncTextReader), so read lines on a dedicated background runspace and
# dequeue non-blockingly inside the 250ms loop.
$stdinState = [hashtable]::Synchronized(@{
    Eof   = $false
    Queue = (New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]')
})
$readerPs = [powershell]::Create()
$null = $readerPs.AddScript({
    param($State)
    try {
        while ($true) {
            $inputLine = [Console]::In.ReadLine()
            if ($null -eq $inputLine) {
                $State.Eof = $true
                break
            }
            $State.Queue.Enqueue($inputLine)
        }
    } catch {
        $State.Eof = $true
    }
}).AddArgument($stdinState)
$readerAsync = $readerPs.BeginInvoke()

while ($running) {
    $queuedLine = $null
    while ($stdinState.Queue.TryDequeue([ref]$queuedLine)) {
        $cmdResult = Invoke-MediaCommand -Manager $manager -RawLine $queuedLine
        if ($cmdResult -eq 'quit') {
            $running = $false
            break
        }
        if ($cmdResult -eq 'ran') {
            $forcePoll = $true
        }
    }

    if (-not $running) {
        break
    }

    if ($stdinState.Eof -or $readerAsync.IsCompleted) {
        # Drain any lines enqueued right before EOF, then exit cleanly.
        while ($stdinState.Queue.TryDequeue([ref]$queuedLine)) {
            $null = Invoke-MediaCommand -Manager $manager -RawLine $queuedLine
        }
        $running = $false
        break
    }

    $nowUtc = [DateTimeOffset]::UtcNow
    $elapsedMs = ($nowUtc - $lastPollUtc).TotalMilliseconds

    if ($forcePoll -or $elapsedMs -ge 1000) {
        $forcePoll = $false
        $lastPollUtc = $nowUtc

        try {
            if ($null -eq $manager) {
                $manager = Await-WinRtOperation -Operation ($managerType::RequestAsync()) -ResultType $managerType
            }

            $session = $null
            if ($null -ne $manager) {
                $session = Select-ActiveMediaSession -Manager $manager
            }

            if ($null -eq $session) {
                $lastTrackKey = ''
                $lastThumbnailDataUrl = $null
                $signature = 'idle'
                if ($signature -ne $lastStateSignature) {
                    $lastStateSignature = $signature
                    Write-MediaStateJson -Playing $false -Title '' -Artist '' -Album '' -SourceApp '' -PositionMs 0 -DurationMs 0 -ThumbnailDataUrl $null -CanSeek $false
                }
            } else {
                $playbackInfo = $session.GetPlaybackInfo()
                $playing = ($null -ne $playbackInfo) -and ($playbackInfo.PlaybackStatus -eq $playbackStatusType::Playing)
                $canSeek = ($null -ne $playbackInfo) -and ($null -ne $playbackInfo.Controls) -and ([bool]$playbackInfo.Controls.IsPlaybackPositionEnabled)

                $mediaProps = Await-WinRtOperation -Operation ($session.TryGetMediaPropertiesAsync()) -ResultType $mediaPropsType
                $title = if ($null -ne $mediaProps -and $null -ne $mediaProps.Title) { [string]$mediaProps.Title } else { '' }
                $artist = if ($null -ne $mediaProps -and $null -ne $mediaProps.Artist) { [string]$mediaProps.Artist } else { '' }
                $album = if ($null -ne $mediaProps -and $null -ne $mediaProps.AlbumTitle) { [string]$mediaProps.AlbumTitle } else { '' }
                $rawSourceApp = if ($null -ne $session.SourceAppUserModelId) { [string]$session.SourceAppUserModelId } else { '' }
                $sourceApp = Format-SourceAppName -RawId $rawSourceApp

                $timeline = $session.GetTimelineProperties()
                $durationMs = [int64]0
                $positionMs = [int64]0
                if ($null -ne $timeline) {
                    $rawDurationMs = ($timeline.EndTime - $timeline.StartTime).TotalMilliseconds
                    if ($rawDurationMs -gt 0) {
                        $durationMs = [int64][Math]::Round($rawDurationMs)
                    }
                    $rawPosMs = ($timeline.Position - $timeline.StartTime).TotalMilliseconds
                    if ($playing -and $timeline.LastUpdatedTime.Year -gt 1970) {
                        $deltaMs = ([DateTimeOffset]::UtcNow - $timeline.LastUpdatedTime).TotalMilliseconds
                        if ($deltaMs -gt 0) {
                            $rawPosMs += $deltaMs
                        }
                    }
                    if ($rawPosMs -lt 0) {
                        $rawPosMs = 0
                    }
                    if ($durationMs -gt 0 -and $rawPosMs -gt $durationMs) {
                        $rawPosMs = $durationMs
                    }
                    $positionMs = [int64][Math]::Round($rawPosMs)
                }

                # Re-encode thumbnail when track changes or if art arrives slightly after metadata (e.g., Opera/Chrome).
                $trackKey = "$sourceApp|$title|$artist|$album"
                if ($trackKey -ne $lastTrackKey -or ($null -eq $lastThumbnailDataUrl -and $trackKey -ne '|||' -and $null -ne $mediaProps -and $null -ne $mediaProps.Thumbnail)) {
                    $lastTrackKey = $trackKey
                    if ($trackKey -eq '|||' -or $null -eq $mediaProps) {
                        $lastThumbnailDataUrl = $null
                    } else {
                        $lastThumbnailDataUrl = Convert-ThumbnailToDataUrl -ThumbnailRef $mediaProps.Thumbnail
                    }
                }

                $thumbLen = if ($null -ne $lastThumbnailDataUrl) { $lastThumbnailDataUrl.Length } else { 0 }
                $signature = "$playing|$title|$artist|$album|$sourceApp|$positionMs|$durationMs|$canSeek|$thumbLen"
                if ($signature -ne $lastStateSignature) {
                    $lastStateSignature = $signature
                    Write-MediaStateJson -Playing $playing -Title $title -Artist $artist -Album $album -SourceApp $sourceApp -PositionMs $positionMs -DurationMs $durationMs -ThumbnailDataUrl $lastThumbnailDataUrl -CanSeek $canSeek
                }
            }
        } catch {
            # Reset manager on transient COM/WinRT errors so the next poll reconnects cleanly.
            $manager = $null
            $lastTrackKey = ''
            $lastThumbnailDataUrl = $null
            $signature = 'idle'
            if ($signature -ne $lastStateSignature) {
                $lastStateSignature = $signature
                Write-MediaStateJson -Playing $false -Title '' -Artist '' -Album '' -SourceApp '' -PositionMs 0 -DurationMs 0 -ThumbnailDataUrl $null -CanSeek $false
            }
        }
    }

    if ($running) {
        Start-Sleep -Milliseconds 250
    }
}

if ($readerAsync.IsCompleted) {
    $readerPs.Dispose()
} else {
    # Background runspace may still be blocked in Console.In.ReadLine(); exit immediately on quit.
    [Environment]::Exit(0)
}
