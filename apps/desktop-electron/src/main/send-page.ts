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
    <div class="muted">Streams in 4 MB chunks with low-memory incremental SHA-256 and automatic retry on Wi-Fi hiccups. Keep this tab open until complete.</div>
  </section>
</div>

<script>
(function () {
  var STORAGE_KEY = 'islandbridge_send_auth_v1';
  var CHUNK_SIZE = 4 * 1024 * 1024;
  var MAX_CHUNK_RETRIES = 3;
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

  var SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function createSha256() {
    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    var block = new Uint8Array(64);
    var blockLen = 0;
    var totalBytes = 0;
    var w = new Uint32Array(64);

    function compress(src, off) {
      for (var i = 0; i < 16; i += 1) {
        var j = off + i * 4;
        w[i] = ((src[j] << 24) | (src[j + 1] << 16) | (src[j + 2] << 8) | src[j + 3]) >>> 0;
      }
      for (var k = 16; k < 64; k += 1) {
        var x = w[k - 15];
        var y = w[k - 2];
        var s0 = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) >>> 0;
        var s1 = (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) >>> 0;
        w[k] = (w[k - 16] + s0 + w[k - 7] + s1) >>> 0;
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (var r = 0; r < 64; r += 1) {
        var S1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
        var ch = ((e & f) ^ ((~e) & g)) >>> 0;
        var temp1 = (h + S1 + ch + SHA256_K[r] + w[r]) >>> 0;
        var S0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        var temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    return {
      update: function (bytes) {
        totalBytes += bytes.byteLength;
        var pos = 0;
        if (blockLen > 0) {
          var take = Math.min(64 - blockLen, bytes.byteLength);
          block.set(bytes.subarray(0, take), blockLen);
          blockLen += take;
          pos += take;
          if (blockLen === 64) {
            compress(block, 0);
            blockLen = 0;
          }
        }
        while (pos + 64 <= bytes.byteLength) {
          compress(bytes, pos);
          pos += 64;
        }
        if (pos < bytes.byteLength) {
          block.set(bytes.subarray(pos), 0);
          blockLen = bytes.byteLength - pos;
        }
      },
      digestHex: function () {
        var totalBits = totalBytes * 8;
        var bitHigh = Math.floor(totalBits / 4294967296) >>> 0;
        var bitLow = (totalBits >>> 0);
        block[blockLen] = 0x80;
        blockLen += 1;
        if (blockLen > 56) {
          while (blockLen < 64) { block[blockLen] = 0; blockLen += 1; }
          compress(block, 0);
          blockLen = 0;
        }
        while (blockLen < 56) { block[blockLen] = 0; blockLen += 1; }
        block[56] = (bitHigh >>> 24) & 0xff; block[57] = (bitHigh >>> 16) & 0xff;
        block[58] = (bitHigh >>> 8) & 0xff;  block[59] = bitHigh & 0xff;
        block[60] = (bitLow >>> 24) & 0xff;  block[61] = (bitLow >>> 16) & 0xff;
        block[62] = (bitLow >>> 8) & 0xff;   block[63] = bitLow & 0xff;
        compress(block, 0);
        var out = [h0, h1, h2, h3, h4, h5, h6, h7];
        var hex = '';
        for (var i = 0; i < out.length; i += 1) {
          hex += out[i].toString(16).padStart(8, '0');
        }
        return hex;
      }
    };
  }

  function delayMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function hashFileRange(hasher, file, endOffset, entry, index, totalCount) {
    var pos = 0;
    while (pos < endOffset) {
      if (aborted) throw new Error('Cancelled');
      var next = Math.min(pos + CHUNK_SIZE, endOffset);
      var buf = await file.slice(pos, next).arrayBuffer();
      hasher.update(new Uint8Array(buf));
      pos = next;
      var pct = file.size > 0 ? Math.round((pos / file.size) * 100) : 100;
      setStatus(sendStatus, 'Resuming hash (' + (index + 1) + '/' + totalCount + '): ' + pct + '%', '');
      updateEntryUi(entry, 'Resuming ' + pct + '%', Math.round((pos / file.size) * 100));
    }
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

        var hasher = createSha256();
        if (offset > 0) {
          await hashFileRange(hasher, entry.file, offset, entry, fi, selectedEntries.length);
        }

        if (entry.file.size === 0) {
          entry.sha256 = hasher.digestHex();
          updateEntryUi(entry, 'Done', 100);
          continue;
        }

        while (offset < entry.file.size) {
          if (aborted) throw new Error('Cancelled');
          var end = Math.min(offset + CHUNK_SIZE, entry.file.size) - 1;
          var slice = entry.file.slice(offset, end + 1);
          var chunkBytes = new Uint8Array(await slice.arrayBuffer());
          setStatus(sendStatus, 'Uploading ' + (fi + 1) + '/' + selectedEntries.length + ': ' + entry.relativePath, '');

          var attempt = 0;
          var nextOffset = offset;
          while (true) {
            try {
              var putRes = await apiFetch(
                '/api/transfers/' + encodeURIComponent(transferId) + '/files/' + encodeURIComponent(entry.fileId),
                {
                  method: 'PUT',
                  headers: {
                    'Content-Range': 'bytes ' + offset + '-' + end + '/' + entry.file.size,
                    'Content-Type': 'application/octet-stream',
                  },
                  body: chunkBytes,
                }
              );
              if (!putRes.ok) {
                var errMsg = await parseError(putRes);
                if (putRes.status >= 500 && attempt < MAX_CHUNK_RETRIES && !aborted) {
                  attempt += 1;
                  setStatus(sendStatus, 'Retrying chunk (' + attempt + '/' + MAX_CHUNK_RETRIES + ')…', 'warn');
                  await delayMs(1000 * attempt);
                  continue;
                }
                throw new Error(errMsg);
              }
              var putData = await putRes.json();
              nextOffset = typeof putData.bytesReceived === 'number' ? putData.bytesReceived : end + 1;
              break;
            } catch (chunkErr) {
              if (aborted || !auth || attempt >= MAX_CHUNK_RETRIES) {
                throw chunkErr;
              }
              attempt += 1;
              setStatus(sendStatus, 'Wi-Fi hiccup — retrying (' + attempt + '/' + MAX_CHUNK_RETRIES + ')…', 'warn');
              await delayMs(1000 * attempt);
            }
          }

          var hashedLen = Math.min(chunkBytes.byteLength, Math.max(0, nextOffset - offset));
          if (hashedLen > 0) {
            hasher.update(hashedLen === chunkBytes.byteLength ? chunkBytes : chunkBytes.subarray(0, hashedLen));
          }
          offset = nextOffset;
          var filePct = Math.round((offset / entry.file.size) * 100);
          updateEntryUi(entry, formatBytes(offset) + ' / ' + formatBytes(entry.file.size), filePct);
          var overallPct = totalBytes > 0 ? Math.round(((uploadedBefore + offset) / totalBytes) * 100) : 100;
          overallBar.style.width = overallPct + '%';
        }

        entry.sha256 = hasher.digestHex();
        uploadedBefore += entry.file.size;
        updateEntryUi(entry, 'Uploaded', 100);
      }

      if (aborted) throw new Error('Cancelled');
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
