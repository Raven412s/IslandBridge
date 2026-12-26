export function renderSendPageHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>IslandBridge Send</title>
<style>
  :root {
    --bg: #0b0d12;
    --surface: #141822;
    --surface-2: #1c2230;
    --border: rgba(255, 255, 255, 0.1);
    --text: #eef2ff;
    --muted: #98a2b3;
    --accent: #60a5fa;
    --accent-strong: #3b82f6;
    --ok: #34d399;
    --warn: #fbbf24;
    --err: #f87171;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    background: radial-gradient(circle at top, #161f33 0%, var(--bg) 55%);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    padding: 16px 14px 36px;
    line-height: 1.45;
  }
  .shell {
    max-width: 520px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    border-radius: 999px;
    background: rgba(20, 24, 34, 0.9);
    border: 1px solid var(--border);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;
    font-size: 15px;
    letter-spacing: -0.01em;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 12px var(--accent);
  }
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 18px;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .hidden { display: none !important; }
  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .muted { color: var(--muted); font-size: 13px; }
  label {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 13px;
    color: var(--muted);
  }
  input[type="text"], input[type="tel"], select {
    width: 100%;
    padding: 12px 14px;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    font-size: 16px;
    outline: none;
  }
  input[type="text"]:focus, input[type="tel"]:focus, select:focus {
    border-color: var(--accent);
  }
  .row {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }
  .btn {
    appearance: none;
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    border-radius: 12px;
    padding: 12px 14px;
    font-size: 15px;
    font-weight: 600;
    cursor: pointer;
    flex: 1 1 auto;
    text-align: center;
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .btn-primary {
    background: var(--accent-strong);
    border-color: transparent;
    color: #fff;
  }
  .btn-danger {
    background: rgba(248, 113, 113, 0.14);
    border-color: rgba(248, 113, 113, 0.35);
    color: #fecaca;
  }
  .btn-small {
    padding: 6px 10px;
    font-size: 12px;
    border-radius: 999px;
    flex: 0 0 auto;
  }
  .pickers {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .picker {
    position: relative;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 14px 10px;
    border-radius: 14px;
    border: 1px dashed rgba(96, 165, 250, 0.45);
    background: rgba(59, 130, 246, 0.08);
    color: #dbeafe;
    font-weight: 600;
    font-size: 14px;
    cursor: pointer;
    text-align: center;
  }
  .picker input[type="file"] {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
  }
  .file-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 240px;
    overflow-y: auto;
  }
  .file-item {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .file-top {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-size: 13px;
  }
  .file-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .file-size { color: var(--muted); flex-shrink: 0; }
  .bar-track {
    width: 100%;
    height: 8px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    width: 0%;
    background: linear-gradient(90deg, var(--accent), var(--ok));
    transition: width 120ms linear;
  }
  .status {
    font-size: 13px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--surface-2);
    border: 1px solid var(--border);
  }
  .status.ok { border-color: rgba(52, 211, 153, 0.4); color: #a7f3d0; }
  .status.warn { border-color: rgba(251, 191, 36, 0.4); color: #fde68a; }
  .status.err { border-color: rgba(248, 113, 113, 0.4); color: #fecaca; }
</style>
</head>
<body>
<div class="shell">
  <header>
    <div class="brand"><span class="dot"></span><span>IslandBridge Send</span></div>
    <button id="unpairBtn" class="btn btn-small hidden" type="button">Unpair</button>
  </header>

  <section id="pairCard" class="card">
    <h2>Pair this device</h2>
    <p class="muted">Enter the 6-digit PIN shown on your laptop's IslandBridge window.</p>
    <label>
      6-digit PIN
      <input id="pinInput" type="tel" inputmode="numeric" maxlength="6" placeholder="123456" autocomplete="one-time-code">
    </label>
    <label>
      Device name
      <input id="deviceNameInput" type="text" maxlength="120" placeholder="Galaxy Tab A9">
    </label>
    <label>
      Device type
      <select id="deviceTypeInput">
        <option value="tablet">Tablet</option>
        <option value="phone">Phone</option>
        <option value="other">Other</option>
      </select>
    </label>
    <button id="pairBtn" class="btn btn-primary" type="button">Pair device</button>
    <div id="pairStatus" class="status hidden"></div>
  </section>

  <section id="sendCard" class="card hidden">
    <div class="row" style="align-items:center; justify-content:space-between;">
      <div>
        <h2 id="targetHeading">Send to laptop</h2>
        <div id="targetMeta" class="muted"></div>
      </div>
    </div>

    <div class="pickers">
      <div class="picker">
        <span>Pick files</span>
        <input id="fileInput" type="file" multiple>
      </div>
      <div class="picker">
        <span>Pick folder</span>
        <input id="folderInput" type="file" webkitdirectory directory multiple>
      </div>
    </div>

    <div id="selectionSummary" class="muted">No files selected.</div>
    <div id="fileList" class="file-list"></div>

    <div class="bar-track">
      <div id="overallBar" class="bar-fill"></div>
    </div>
    <div id="sendStatus" class="status hidden"></div>

    <div class="row">
      <button id="sendBtn" class="btn btn-primary" type="button" disabled>Send to laptop</button>
      <button id="retryBtn" class="btn hidden" type="button">Resume / Retry</button>
      <button id="cancelBtn" class="btn btn-danger hidden" type="button">Cancel</button>
    </div>
    <div class="muted">Files larger than 256 MB are best sent with the native Android app for disk-streamed SHA-256 hashing.</div>
  </section>
</div>

<script>
(function () {
  var STORAGE_KEY = 'islandbridge_send_auth_v1';
  var CHUNK_SIZE = 8 * 1024 * 1024;
  var auth = loadAuth();
  var selectedEntries = [];
  var activeTransfer = null;
  var activeWs = null;
  var aborted = false;

  var pairCard = document.getElementById('pairCard');
  var sendCard = document.getElementById('sendCard');
  var unpairBtn = document.getElementById('unpairBtn');
  var pinInput = document.getElementById('pinInput');
  var deviceNameInput = document.getElementById('deviceNameInput');
  var deviceTypeInput = document.getElementById('deviceTypeInput');
  var pairBtn = document.getElementById('pairBtn');
  var pairStatus = document.getElementById('pairStatus');
  var targetHeading = document.getElementById('targetHeading');
  var targetMeta = document.getElementById('targetMeta');
  var fileInput = document.getElementById('fileInput');
  var folderInput = document.getElementById('folderInput');
  var selectionSummary = document.getElementById('selectionSummary');
  var fileList = document.getElementById('fileList');
  var overallBar = document.getElementById('overallBar');
  var sendStatus = document.getElementById('sendStatus');
  var sendBtn = document.getElementById('sendBtn');
  var retryBtn = document.getElementById('retryBtn');
  var cancelBtn = document.getElementById('cancelBtn');

  deviceNameInput.value = guessDeviceName();

  function guessDeviceName() {
    var ua = navigator.userAgent || '';
    if (/Android/i.test(ua)) return 'Android Device';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/iPhone/i.test(ua)) return 'iPhone';
    return 'Web Sender';
  }

  function loadAuth() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed.token === 'string' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function saveAuth(next) {
    auth = next;
    try {
      if (next) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch (_) {}
  }

  function setStatus(el, text, kind) {
    if (!text) {
      el.classList.add('hidden');
      el.textContent = '';
      el.className = 'status hidden';
      return;
    }
    el.textContent = text;
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    var value = bytes / Math.pow(1024, i);
    return (i === 0 ? value : value.toFixed(1)) + ' ' + units[i];
  }

  function makeId() {
    if (crypto && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'tx-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }

  function toHex(buffer) {
    var bytes = new Uint8Array(buffer);
    var out = '';
    for (var i = 0; i < bytes.length; i += 1) {
      out += bytes[i].toString(16).padStart(2, '0');
    }
    return out;
  }

  function normalizeRelativePath(file) {
    var raw = file.webkitRelativePath || file.name || 'file';
    return raw.replace(/\\\\/g, '/').replace(/^\\/+/, '');
  }

  function renderView() {
    if (auth && auth.token) {
      pairCard.classList.add('hidden');
      sendCard.classList.remove('hidden');
      unpairBtn.classList.remove('hidden');
      targetHeading.textContent = 'Send to ' + (auth.laptopName || 'laptop');
      targetMeta.textContent = 'Edge: ' + (auth.assignedEdge || 'right');
    } else {
      pairCard.classList.remove('hidden');
      sendCard.classList.add('hidden');
      unpairBtn.classList.add('hidden');
      closeWs();
    }
  }

  function renderFiles() {
    fileList.textContent = '';
    var total = 0;
    for (var i = 0; i < selectedEntries.length; i += 1) {
      var entry = selectedEntries[i];
      total += entry.file.size;
      var row = document.createElement('div');
      row.className = 'file-item';
      row.dataset.fileId = entry.fileId;

      var top = document.createElement('div');
      top.className = 'file-top';

      var nameEl = document.createElement('span');
      nameEl.className = 'file-name';
      nameEl.textContent = entry.relativePath;

      var sizeEl = document.createElement('span');
      sizeEl.className = 'file-size';
      sizeEl.textContent = entry.stateLabel || formatBytes(entry.file.size);

      top.appendChild(nameEl);
      top.appendChild(sizeEl);

      var track = document.createElement('div');
      track.className = 'bar-track';
      var fill = document.createElement('div');
      fill.className = 'bar-fill';
      fill.style.width = (entry.progressPct || 0) + '%';
      track.appendChild(fill);

      row.appendChild(top);
      row.appendChild(track);
      fileList.appendChild(row);
    }
    if (selectedEntries.length === 0) {
      selectionSummary.textContent = 'No files selected.';
      sendBtn.disabled = true;
    } else {
      selectionSummary.textContent = selectedEntries.length + ' file(s) • ' + formatBytes(total);
      sendBtn.disabled = false;
    }
  }

  function updateEntryUi(entry, label, pct) {
    entry.stateLabel = label;
    entry.progressPct = pct;
    var row = fileList.querySelector('[data-file-id="' + entry.fileId + '"]');
    if (!row) return;
    var sizeEl = row.querySelector('.file-size');
    var fill = row.querySelector('.bar-fill');
    if (sizeEl) sizeEl.textContent = label;
    if (fill) fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
  }

  function addPickedFiles(list) {
    if (!list || list.length === 0) return;
    selectedEntries = [];
    activeTransfer = null;
    retryBtn.classList.add('hidden');
    overallBar.style.width = '0%';
    setStatus(sendStatus, '', '');
    for (var i = 0; i < list.length; i += 1) {
      var file = list[i];
      selectedEntries.push({
        fileId: 'f' + (i + 1),
        file: file,
        relativePath: normalizeRelativePath(file),
        sha256: null,
        stateLabel: formatBytes(file.size),
        progressPct: 0,
      });
    }
    renderFiles();
  }

  async function apiFetch(path, options) {
    var headers = Object.assign({}, (options && options.headers) || {});
    if (auth && auth.token) {
      headers.Authorization = 'Bearer ' + auth.token;
    }
    var res = await fetch(path, Object.assign({}, options || {}, { headers: headers }));
    if (res.status === 401 && auth) {
      saveAuth(null);
      renderView();
      setStatus(pairStatus, 'Session expired or revoked. Please pair again.', 'warn');
      throw new Error('Unauthorized — please pair again.');
    }
    return res;
  }

  async function parseError(res) {
    try {
      var data = await res.json();
      if (data && typeof data.error === 'string') return data.error;
    } catch (_) {}
    return 'Request failed (' + res.status + ')';
  }

  async function computeSha256(entry, index, totalCount) {
    if (entry.sha256) return entry.sha256;
    var file = entry.file;
    var buffer;
    if (file.stream && typeof file.stream === 'function') {
      var reader = file.stream().getReader();
      var chunks = [];
      var loaded = 0;
      while (true) {
        if (aborted) throw new Error('Cancelled');
        var step = await reader.read();
        if (step.done) break;
        chunks.push(step.value);
        loaded += step.value.byteLength;
        var pct = file.size > 0 ? Math.round((loaded / file.size) * 100) : 100;
        updateEntryUi(entry, 'Hashing ' + pct + '%', pct * 0.2);
        setStatus(sendStatus, 'Computing SHA-256 (' + (index + 1) + '/' + totalCount + '): ' + pct + '%', '');
      }
      var merged = new Uint8Array(loaded);
      var cursor = 0;
      for (var c = 0; c < chunks.length; c += 1) {
        merged.set(chunks[c], cursor);
        cursor += chunks[c].byteLength;
      }
      buffer = merged.buffer;
    } else {
      setStatus(sendStatus, 'Computing SHA-256 (' + (index + 1) + '/' + totalCount + ')…', '');
      buffer = await file.arrayBuffer();
    }
    var digestBuffer = await crypto.subtle.digest('SHA-256', buffer);
    entry.sha256 = toHex(digestBuffer);
    updateEntryUi(entry, 'Hashed • ' + formatBytes(file.size), 20);
    return entry.sha256;
  }

  function closeWs() {
    if (activeWs) {
      try { activeWs.close(); } catch (_) {}
      activeWs = null;
    }
  }

  function waitForAcceptance(transferId, offerPayload) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var pollTimer = null;

      function finish(fn, val) {
        if (done) return;
        done = true;
        if (pollTimer) clearInterval(pollTimer);
        closeWs();
        fn(val);
      }

      function handleEvent(msg) {
        if (!msg || typeof msg !== 'object') return;
        var tid = msg.transferId || (msg.transfer && msg.transfer.id);
        if (tid !== transferId) return;
        var t = msg.type;
        if (t === 'accepted' || t === 'transfer:accepted') {
          finish(resolve, {});
        } else if (t === 'failed' || t === 'transfer:failed') {
          finish(reject, new Error(msg.error || 'Transfer failed on laptop'));
        } else if ((t === 'status' || t === 'transfer:status') && msg.status === 'CANCELLED') {
          finish(reject, new Error('Transfer cancelled on laptop'));
        }
      }

      try {
        var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
        var ws = new WebSocket(proto + location.host + '/ws?token=' + encodeURIComponent(auth.token));
        activeWs = ws;
        ws.onmessage = function (ev) {
          try {
            handleEvent(JSON.parse(ev.data));
          } catch (_) {}
        };
      } catch (_) {}

      pollTimer = setInterval(async function () {
        if (aborted || !auth) {
          finish(reject, new Error(!auth ? 'Unauthorized — please pair again.' : 'Cancelled'));
          return;
        }
        try {
          var res = await apiFetch('/api/transfers/offer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(offerPayload),
          });
          if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 409) {
            finish(reject, new Error(await parseError(res)));
            return;
          }
          if (!res.ok) return;
          var data = await res.json();
          if (data.status === 'ACCEPTED') {
            finish(resolve, data.resumeOffsets || {});
          } else if (data.status === 'REJECTED') {
            finish(reject, new Error(data.error || 'Transfer rejected'));
          }
        } catch (err) {
          if (!auth) {
            finish(reject, err instanceof Error ? err : new Error('Unauthorized — please pair again.'));
          }
        }
      }, 2500);
    });
  }

  async function runTransfer(isResume) {
    if (selectedEntries.length === 0 || !auth) return;
    aborted = false;
    sendBtn.disabled = true;
    retryBtn.classList.add('hidden');
    cancelBtn.classList.remove('hidden');

    var totalBytes = selectedEntries.reduce(function (sum, e) { return sum + e.file.size; }, 0);

    try {
      for (var i = 0; i < selectedEntries.length; i += 1) {
        await computeSha256(selectedEntries[i], i, selectedEntries.length);
      }

      var transferId = isResume && activeTransfer ? activeTransfer.transferId : makeId();
      var clientCreatedAt = isResume && activeTransfer ? activeTransfer.clientCreatedAt : new Date().toISOString();
      activeTransfer = { transferId: transferId, clientCreatedAt: clientCreatedAt };

      var offerPayload = {
        transferId: transferId,
        clientCreatedAt: clientCreatedAt,
        files: selectedEntries.map(function (e) {
          return {
            fileId: e.fileId,
            relativePath: e.relativePath,
            sizeBytes: e.file.size,
            mimeType: e.file.type || 'application/octet-stream',
            sha256: e.sha256,
          };
        }),
        totalBytes: totalBytes,
      };

      setStatus(sendStatus, 'Sending offer to laptop…', '');
      var offerRes = await apiFetch('/api/transfers/offer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(offerPayload),
      });
      if (!offerRes.ok) {
        throw new Error(await parseError(offerRes));
      }
      var offerData = await offerRes.json();
      var resumeOffsets = offerData.resumeOffsets || {};

      if (offerData.status === 'WAITING_DEST') {
        setStatus(sendStatus, 'Waiting for destination on laptop…', 'warn');
        resumeOffsets = await waitForAcceptance(transferId, offerPayload);
      } else if (offerData.status === 'REJECTED') {
        throw new Error(offerData.error || 'Transfer rejected by laptop');
      }

      var uploadedBefore = 0;
      for (var fi = 0; fi < selectedEntries.length; fi += 1) {
        var entry = selectedEntries[fi];
        if (aborted) throw new Error('Cancelled');

        var offset = typeof resumeOffsets[entry.fileId] === 'number' ? resumeOffsets[entry.fileId] : 0;
        var headRes = await apiFetch('/api/transfers/' + encodeURIComponent(transferId) + '/files/' + encodeURIComponent(entry.fileId), {
          method: 'HEAD',
        });
        if (headRes.ok) {
          var serverOffset = parseInt(headRes.headers.get('X-Bytes-Received') || '0', 10);
          if (Number.isFinite(serverOffset) && serverOffset >= 0) {
            offset = serverOffset;
          }
        }

        if (entry.file.size === 0) {
          updateEntryUi(entry, 'Done', 100);
          continue;
        }

        while (offset < entry.file.size) {
          if (aborted) throw new Error('Cancelled');
          var end = Math.min(offset + CHUNK_SIZE, entry.file.size) - 1;
          var slice = entry.file.slice(offset, end + 1);
          setStatus(sendStatus, 'Uploading ' + (fi + 1) + '/' + selectedEntries.length + ': ' + entry.relativePath, '');

          var putRes = await apiFetch(
            '/api/transfers/' + encodeURIComponent(transferId) + '/files/' + encodeURIComponent(entry.fileId),
            {
              method: 'PUT',
              headers: {
                'Content-Range': 'bytes ' + offset + '-' + end + '/' + entry.file.size,
                'Content-Type': 'application/octet-stream',
              },
              body: slice,
            }
          );
          if (!putRes.ok) {
            throw new Error(await parseError(putRes));
          }
          var putData = await putRes.json();
          offset = typeof putData.bytesReceived === 'number' ? putData.bytesReceived : end + 1;
          var filePct = 20 + Math.round((offset / entry.file.size) * 80);
          updateEntryUi(entry, formatBytes(offset) + ' / ' + formatBytes(entry.file.size), filePct);
          var overallPct = totalBytes > 0 ? Math.round(((uploadedBefore + offset) / totalBytes) * 100) : 100;
          overallBar.style.width = overallPct + '%';
        }

        uploadedBefore += entry.file.size;
        updateEntryUi(entry, 'Uploaded', 100);
      }

      setStatus(sendStatus, 'Verifying SHA-256 on laptop…', '');
      var completeRes = await apiFetch('/api/transfers/' + encodeURIComponent(transferId) + '/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: selectedEntries.map(function (e) {
            return { fileId: e.fileId, sha256: e.sha256 };
          }),
        }),
      });
      if (!completeRes.ok) {
        throw new Error(await parseError(completeRes));
      }

      overallBar.style.width = '100%';
      setStatus(sendStatus, 'Sent ' + selectedEntries.length + ' file(s) • verified with SHA-256.', 'ok');
      activeTransfer = null;
      retryBtn.classList.add('hidden');
      sendBtn.disabled = false;
    } catch (err) {
      var message = err && err.message ? err.message : 'Transfer failed';
      setStatus(sendStatus, message, aborted ? 'warn' : 'err');
      sendBtn.disabled = false;
      if (activeTransfer && !aborted) {
        retryBtn.classList.remove('hidden');
      }
    } finally {
      cancelBtn.classList.add('hidden');
      closeWs();
    }
  }

  pairBtn.addEventListener('click', async function () {
    var pin = pinInput.value.replace(/\\D/g, '').trim();
    var deviceName = deviceNameInput.value.trim() || 'Web Sender';
    var deviceType = deviceTypeInput.value || 'other';
    if (!/^\\d{6}$/.test(pin)) {
      setStatus(pairStatus, 'Enter the 6-digit numeric PIN.', 'warn');
      return;
    }
    pairBtn.disabled = true;
    setStatus(pairStatus, 'Pairing…', '');
    try {
      var res = await fetch('/api/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pin, deviceName: deviceName, deviceType: deviceType }),
      });
      if (!res.ok) {
        throw new Error(await parseError(res));
      }
      var data = await res.json();
      saveAuth(data);
      pinInput.value = '';
      setStatus(pairStatus, '', '');
      renderView();
    } catch (err) {
      setStatus(pairStatus, err && err.message ? err.message : 'Pairing failed', 'err');
    } finally {
      pairBtn.disabled = false;
    }
  });

  unpairBtn.addEventListener('click', function () {
    saveAuth(null);
    activeTransfer = null;
    renderView();
  });

  fileInput.addEventListener('change', function () {
    addPickedFiles(fileInput.files);
  });

  folderInput.addEventListener('change', function () {
    addPickedFiles(folderInput.files);
  });

  sendBtn.addEventListener('click', function () {
    runTransfer(false);
  });

  retryBtn.addEventListener('click', function () {
    runTransfer(true);
  });

  cancelBtn.addEventListener('click', async function () {
    aborted = true;
    closeWs();
    if (activeTransfer) {
      try {
        await apiFetch('/api/transfers/' + encodeURIComponent(activeTransfer.transferId) + '/cancel', {
          method: 'POST',
        });
      } catch (_) {}
      activeTransfer = null;
    }
    setStatus(sendStatus, 'Transfer cancelled.', 'warn');
    retryBtn.classList.add('hidden');
    cancelBtn.classList.add('hidden');
    sendBtn.disabled = selectedEntries.length === 0;
  });

  renderView();
  renderFiles();
})();
</script>
</body>
</html>`;
}
