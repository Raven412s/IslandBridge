use crate::models::MediaState;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

#[derive(Debug, Clone)]
pub enum MediaCommandMsg {
    Cmd(String, Option<f64>),
    Stop,
}

#[derive(Clone)]
pub struct MediaBridge {
    state: Arc<Mutex<MediaState>>,
    tx: mpsc::UnboundedSender<MediaCommandMsg>,
}

impl MediaBridge {
    pub fn start(on_state: Arc<dyn Fn(MediaState) + Send + Sync>) -> Self {
        let initial = MediaState {
            updated_at: chrono::DateTime::from_timestamp(0, 0)
                .unwrap_or_else(chrono::Utc::now)
                .to_rfc3339(),
            ..MediaState::empty()
        };
        let state = Arc::new(Mutex::new(initial));
        let (tx, rx) = mpsc::unbounded_channel();

        #[cfg(windows)]
        {
            let state_clone = state.clone();
            std::thread::Builder::new()
                .name("islandbridge-gsmtc".to_string())
                .spawn(move || {
                    winrt_impl::run_gsmtc_loop(state_clone, rx, on_state);
                })
                .ok();
        }

        #[cfg(not(windows))]
        {
            let _ = rx;
            let _ = on_state;
        }

        Self { state, tx }
    }

    pub fn get_state(&self) -> MediaState {
        self.state.lock().unwrap().clone()
    }

    pub fn send_command(&self, cmd: &str, position_ms: Option<f64>) {
        let _ = self
            .tx
            .send(MediaCommandMsg::Cmd(cmd.trim().to_ascii_lowercase(), position_ms));
    }

    pub fn stop(&self) {
        let _ = self.tx.send(MediaCommandMsg::Stop);
    }
}

pub fn format_source_app_name(raw_id: &str) -> String {
    let trimmed = raw_id.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("opera") && lower.contains("gx") {
        return "Opera GX".to_string();
    }
    if lower.contains("opera") {
        return "Opera".to_string();
    }
    if lower.contains("chrome") {
        return "Chrome".to_string();
    }
    if lower.contains("msedge") || lower.contains("edge") {
        return "Edge".to_string();
    }
    if lower.contains("firefox") {
        return "Firefox".to_string();
    }
    if lower.contains("brave") {
        return "Brave".to_string();
    }
    if lower.contains("spotify") {
        return "Spotify".to_string();
    }
    if lower.contains("vlc") {
        return "VLC".to_string();
    }
    trimmed.to_string()
}

pub fn sniff_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.len() >= 4
        && bytes[0] == 0x89
        && bytes[1] == 0x50
        && bytes[2] == 0x4e
        && bytes[3] == 0x47
    {
        return "image/png";
    }
    if bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff {
        return "image/jpeg";
    }
    if bytes.len() >= 4
        && bytes[0] == 0x47
        && bytes[1] == 0x49
        && bytes[2] == 0x46
        && bytes[3] == 0x38
    {
        return "image/gif";
    }
    if bytes.len() >= 12
        && &bytes[0..4] == b"RIFF"
        && &bytes[8..12] == b"WEBP"
    {
        return "image/webp";
    }
    if bytes.len() >= 2 && bytes[0] == 0x42 && bytes[1] == 0x4d {
        return "image/bmp";
    }
    "image/png"
}

#[cfg(windows)]
mod winrt_impl {
    use super::{format_source_app_name, sniff_image_mime, MediaCommandMsg};
    use crate::models::MediaState;
    use base64::engine::general_purpose::STANDARD as BASE64_STD;
    use base64::Engine;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tokio::sync::mpsc;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as GsmtcSession,
        GlobalSystemMediaTransportControlsSessionManager as GsmtcManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
    };
    use windows::Storage::Streams::{DataReader, IRandomAccessStreamReference};
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    const MAX_THUMBNAIL_BYTES: usize = 2 * 1024 * 1024;
    const POLL_INTERVAL: Duration = Duration::from_millis(750);
    const CMD_WAIT_SLICE: Duration = Duration::from_millis(200);

    pub fn run_gsmtc_loop(
        shared_state: Arc<Mutex<MediaState>>,
        mut rx: mpsc::UnboundedReceiver<MediaCommandMsg>,
        on_state: Arc<dyn Fn(MediaState) + Send + Sync>,
    ) {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }

        let mut manager: Option<GsmtcManager> = None;
        let mut last_track_key = String::new();
        let mut last_thumbnail: Option<String> = None;
        let mut last_signature = String::new();
        let mut last_poll = Instant::now() - POLL_INTERVAL;
        let mut force_poll = true;

        loop {
            let mut stop_requested = false;
            while let Ok(msg) = rx.try_recv() {
                match msg {
                    MediaCommandMsg::Stop => {
                        stop_requested = true;
                        break;
                    }
                    MediaCommandMsg::Cmd(cmd, pos) => {
                        if let Some(ref mgr) = manager {
                            if invoke_command(mgr, &cmd, pos) {
                                force_poll = true;
                            }
                        }
                    }
                }
            }
            if stop_requested {
                break;
            }

            if force_poll || last_poll.elapsed() >= POLL_INTERVAL {
                force_poll = false;
                last_poll = Instant::now();

                if manager.is_none() {
                    manager = GsmtcManager::RequestAsync().ok().and_then(|op| op.get().ok());
                }

                let next_snapshot = match &manager {
                    None => None,
                    Some(mgr) => match select_active_session(mgr) {
                        None => {
                            last_track_key.clear();
                            last_thumbnail = None;
                            Some(("idle".to_string(), idle_state()))
                        }
                        Some(session) => {
                            let snap = read_session_state(
                                &session,
                                &mut last_track_key,
                                &mut last_thumbnail,
                            );
                            if snap.is_none() {
                                // Reset manager on transient COM/WinRT errors so next poll reconnects.
                                manager = None;
                                last_track_key.clear();
                                last_thumbnail = None;
                                Some(("idle".to_string(), idle_state()))
                            } else {
                                snap
                            }
                        }
                    },
                };

                if let Some((sig, next_state)) = next_snapshot {
                    if sig != last_signature {
                        last_signature = sig;
                        if let Ok(mut guard) = shared_state.lock() {
                            *guard = next_state.clone();
                        }
                        on_state(next_state);
                    }
                }
            }

            std::thread::sleep(CMD_WAIT_SLICE);
        }

        unsafe {
            CoUninitialize();
        }
    }

    fn idle_state() -> MediaState {
        MediaState {
            updated_at: chrono::Utc::now().to_rfc3339(),
            ..MediaState::empty()
        }
    }

    fn select_active_session(manager: &GsmtcManager) -> Option<GsmtcSession> {
        let current = manager.GetCurrentSession().ok();
        let current_id = current
            .as_ref()
            .and_then(|s| s.SourceAppUserModelId().ok())
            .map(|h| h.to_string_lossy());

        let sessions = match manager.GetSessions() {
            Ok(list) => list,
            Err(_) => return current,
        };

        let mut best_playing: Option<GsmtcSession> = None;
        let mut best_updated: i64 = i64::MIN;
        let mut best_is_current = false;
        let mut first_session: Option<GsmtcSession> = None;

        for session in sessions {
            if first_session.is_none() {
                first_session = Some(session.clone());
            }
            let Ok(pb) = session.GetPlaybackInfo() else {
                continue;
            };
            let Ok(status) = pb.PlaybackStatus() else {
                continue;
            };
            if status != PlaybackStatus::Playing {
                continue;
            }
            let updated = session
                .GetTimelineProperties()
                .ok()
                .and_then(|tl| tl.LastUpdatedTime().ok())
                .map(|dt| dt.UniversalTime)
                .unwrap_or(i64::MIN);
            let is_current = current_id.as_deref().is_some()
                && session
                    .SourceAppUserModelId()
                    .ok()
                    .map(|h| h.to_string_lossy())
                    == current_id;

            let is_better = best_playing.is_none()
                || updated > best_updated
                || (updated == best_updated && is_current && !best_is_current);
            if is_better {
                best_playing = Some(session);
                best_updated = updated;
                best_is_current = is_current;
            }
        }

        best_playing.or(current).or(first_session)
    }

    fn read_session_state(
        session: &GsmtcSession,
        last_track_key: &mut String,
        last_thumbnail: &mut Option<String>,
    ) -> Option<(String, MediaState)> {
        let pb = session.GetPlaybackInfo().ok()?;
        let playing = pb.PlaybackStatus().ok() == Some(PlaybackStatus::Playing);
        let can_seek = pb
            .Controls()
            .ok()
            .and_then(|c| c.IsPlaybackPositionEnabled().ok())
            .unwrap_or(false);

        let props = session.TryGetMediaPropertiesAsync().ok()?.get().ok()?;
        let title = props.Title().map(|h| h.to_string_lossy()).unwrap_or_default();
        let artist = props.Artist().map(|h| h.to_string_lossy()).unwrap_or_default();
        let album = props
            .AlbumTitle()
            .map(|h| h.to_string_lossy())
            .unwrap_or_default();
        let raw_source = session
            .SourceAppUserModelId()
            .map(|h| h.to_string_lossy())
            .unwrap_or_default();
        let source_app = format_source_app_name(&raw_source);

        let mut duration_ms: i64 = 0;
        let mut position_ms: i64 = 0;
        if let Ok(tl) = session.GetTimelineProperties() {
            let start_ticks = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
            let end_ticks = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
            let pos_ticks = tl.Position().map(|t| t.Duration).unwrap_or(0);
            let raw_dur_ms = (end_ticks - start_ticks) / 10_000;
            if raw_dur_ms > 0 {
                duration_ms = raw_dur_ms;
            }
            let mut raw_pos_ms = (pos_ticks - start_ticks) / 10_000;
            if playing {
                if let Ok(last_updated) = tl.LastUpdatedTime() {
                    // WinRT DateTime::UniversalTime is 100ns intervals since 1601-01-01 UTC.
                    const WINDOWS_TO_UNIX_EPOCH_100NS: i64 = 116_444_736_000_000_000;
                    if last_updated.UniversalTime > WINDOWS_TO_UNIX_EPOCH_100NS {
                        let updated_unix_ms =
                            (last_updated.UniversalTime - WINDOWS_TO_UNIX_EPOCH_100NS) / 10_000;
                        let now_ms = chrono::Utc::now().timestamp_millis();
                        let delta = now_ms - updated_unix_ms;
                        if delta > 0 {
                            raw_pos_ms += delta;
                        }
                    }
                }
            }
            if raw_pos_ms < 0 {
                raw_pos_ms = 0;
            }
            if duration_ms > 0 && raw_pos_ms > duration_ms {
                raw_pos_ms = duration_ms;
            }
            position_ms = raw_pos_ms;
        }

        let track_key = format!("{source_app}|{title}|{artist}|{album}");
        let thumb_ref = props.Thumbnail().ok();
        if track_key != *last_track_key
            || (last_thumbnail.is_none() && track_key != "|||" && thumb_ref.is_some())
        {
            *last_track_key = track_key;
            if last_track_key == "|||" {
                *last_thumbnail = None;
            } else {
                *last_thumbnail = thumb_ref.and_then(|r| read_thumbnail_data_url(&r));
            }
        }

        let thumb_len = last_thumbnail.as_ref().map_or(0, |s| s.len());
        let sig = format!(
            "{playing}|{title}|{artist}|{album}|{source_app}|{position_ms}|{duration_ms}|{can_seek}|{thumb_len}"
        );
        let state = MediaState {
            playing,
            title,
            artist,
            album,
            source_app,
            position_ms,
            duration_ms,
            thumbnail_data_url: last_thumbnail.clone(),
            can_seek,
            updated_at: chrono::Utc::now().to_rfc3339(),
        };
        Some((sig, state))
    }

    fn read_thumbnail_data_url(thumb_ref: &IRandomAccessStreamReference) -> Option<String> {
        let stream = thumb_ref.OpenReadAsync().ok()?.get().ok()?;
        let size = stream.Size().ok()?;
        if size == 0 || (size as usize) > MAX_THUMBNAIL_BYTES {
            return None;
        }
        let len = size as u32;
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        let loaded = reader.LoadAsync(len).ok()?.get().ok()?;
        if loaded == 0 {
            return None;
        }
        let mut buf = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut buf).ok()?;
        let mime = sniff_image_mime(&buf);
        Some(format!("data:{mime};base64,{}", BASE64_STD.encode(buf)))
    }

    fn invoke_command(manager: &GsmtcManager, cmd: &str, position_ms: Option<f64>) -> bool {
        let Some(session) = select_active_session(manager) else {
            return false;
        };
        match cmd {
            "play" => session.TryPlayAsync().ok().and_then(|op| op.get().ok()).unwrap_or(false),
            "pause" => session.TryPauseAsync().ok().and_then(|op| op.get().ok()).unwrap_or(false),
            "toggle" => session
                .TryTogglePlayPauseAsync()
                .ok()
                .and_then(|op| op.get().ok())
                .unwrap_or(false),
            "next" => session
                .TrySkipNextAsync()
                .ok()
                .and_then(|op| op.get().ok())
                .unwrap_or(false),
            "prev" => session
                .TrySkipPreviousAsync()
                .ok()
                .and_then(|op| op.get().ok())
                .unwrap_or(false),
            "seek" => {
                let Some(mut pos_ms) = position_ms else {
                    return false;
                };
                if !pos_ms.is_finite() || pos_ms < 0.0 {
                    return false;
                }
                let mut start_ticks: i64 = 0;
                if let Ok(tl) = session.GetTimelineProperties() {
                    start_ticks = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
                    let end_ticks = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
                    let dur_ms = (end_ticks - start_ticks) as f64 / 10_000.0;
                    if dur_ms > 0.0 && pos_ms > dur_ms {
                        pos_ms = dur_ms;
                    }
                }
                let target_ticks = start_ticks + (pos_ms.round() as i64) * 10_000;
                session
                    .TryChangePlaybackPositionAsync(target_ticks)
                    .ok()
                    .and_then(|op| op.get().ok())
                    .unwrap_or(false)
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_known_browser_and_player_names() {
        assert_eq!(format_source_app_name("OperaStable.exe"), "Opera");
        assert_eq!(format_source_app_name("OperaGX.Browser"), "Opera GX");
        assert_eq!(format_source_app_name("Spotify.exe"), "Spotify");
        assert_eq!(format_source_app_name("msedge"), "Edge");
        assert_eq!(format_source_app_name("vlc.media"), "VLC");
    }

    #[test]
    fn sniffs_image_magic_bytes() {
        assert_eq!(sniff_image_mime(&[0x89, 0x50, 0x4e, 0x47, 0x0d]), "image/png");
        assert_eq!(sniff_image_mime(&[0xff, 0xd8, 0xff, 0xe0]), "image/jpeg");
        assert_eq!(sniff_image_mime(b"RIFF\x00\x00\x00\x00WEBP"), "image/webp");
    }
}
