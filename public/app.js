const $ = (id) => document.getElementById(id);

// Sidebar navigation: keep the current section visually selected.
document.querySelectorAll('.side-link').forEach((link) => {
  link.addEventListener('click', () => {
    document.querySelectorAll('.side-link').forEach((item) => item.classList.remove('active'));
    link.classList.add('active');
  });
});

const form = $('connect-form');
let lastLogKey = '';
let rowsSig = '';

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

// ── Sounds (synthesised with WebAudio, so there are no audio files to host) ──
const sfx = (() => {
  let ctx = null;
  let muted = false;
  const lastPlayed = {};
  try { muted = localStorage.getItem('afk_muted') === '1'; } catch {}

  const audio = () => {
    if (!ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      ctx = new C();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  function tone(c, { f = 440, f2 = null, at = 0, dur = 0.08, type = 'sine', vol = 0.07 }) {
    const t0 = c.currentTime + at;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t0);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(c.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.03);
  }

  const sounds = {
    click:   [{ f: 700, f2: 500, dur: 0.045, type: 'triangle', vol: 0.05 }],
    send:    [{ f: 480, f2: 900, dur: 0.09, type: 'triangle', vol: 0.06 }],
    info:    [{ f: 600, f2: 820, dur: 0.08, vol: 0.06 }],
    success: [{ f: 523, dur: 0.09 }, { f: 659, at: 0.08, dur: 0.09 }, { f: 784, at: 0.16, dur: 0.18 }],
    error:   [{ f: 220, f2: 150, dur: 0.16, type: 'sawtooth', vol: 0.045 }, { f: 160, f2: 110, at: 0.14, dur: 0.2, type: 'sawtooth', vol: 0.045 }],
    warn:    [{ f: 392, dur: 0.1, type: 'square', vol: 0.03 }, { f: 330, at: 0.1, dur: 0.14, type: 'square', vol: 0.03 }],
    remove:  [{ f: 520, f2: 200, dur: 0.2, type: 'triangle', vol: 0.07 }],
    drop:    [{ f: 180, f2: 90, dur: 0.14, vol: 0.09 }, { f: 440, at: 0.05, dur: 0.08, type: 'triangle', vol: 0.04 }]
  };

  return {
    get muted() { return muted; },
    setMuted(v) {
      muted = !!v;
      try { localStorage.setItem('afk_muted', muted ? '1' : '0'); } catch {}
    },
    play(name) {
      if (muted || !sounds[name]) return;
      const now = performance.now();
      if (now - (lastPlayed[name] || 0) < 40) return;   // don't stack identical sounds
      lastPlayed[name] = now;
      const c = audio();
      if (!c) return;
      try { for (const t of sounds[name]) tone(c, t); } catch {}
    }
  };
})();

// Sound toggle
function paintMute() {
  const b = $('mute');
  b.textContent = sfx.muted ? '🔇' : '🔊';
  b.title = sfx.muted ? 'Turn button sounds on' : 'Turn button sounds off';
  b.setAttribute('aria-pressed', String(!sfx.muted));
  b.classList.toggle('off', sfx.muted);
}
$('mute').addEventListener('click', () => {
  sfx.setMuted(!sfx.muted);
  paintMute();
  if (!sfx.muted) sfx.play('info');
});
paintMute();

// Click tick on every button (works for keyboard activation too) + ripple on press
document.addEventListener('click', (e) => {
  const b = e.target.closest('button, .file-pick');
  if (b && !b.disabled && b.id !== 'mute' && !b.dataset.nosfx) sfx.play('click');
});
document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('button, .file-pick');
  if (!b || b.disabled) return;
  const r = b.getBoundingClientRect();
  const size = Math.max(r.width, r.height) * 2;
  const rip = el('span', 'ripple');
  rip.style.width = rip.style.height = `${size}px`;
  rip.style.left = `${e.clientX - r.left - size / 2}px`;
  rip.style.top = `${e.clientY - r.top - size / 2}px`;
  b.append(rip);
  rip.addEventListener('animationend', () => rip.remove());
});

// ── Toasts (pop-up notifications) ─────────────────────────────
const toastHost = el('div', 'toasts');
toastHost.setAttribute('role', 'status');
toastHost.setAttribute('aria-live', 'polite');
document.body.append(toastHost);

const TOAST_ICON = { success: '✓', error: '✕', warn: '!', info: 'i' };

function toast(message, type = 'info', opts = {}) {
  const duration = opts.duration ?? (type === 'error' ? 6500 : 3500);
  for (const t of [...toastHost.children]) if (t.dataset.msg === message) t.remove();   // no duplicates
  while (toastHost.children.length >= 4) toastHost.firstElementChild.remove();

  const t = el('div', `toast toast-${type}`);
  t.dataset.msg = message;
  t.style.setProperty('--dur', `${duration}ms`);
  t.append(el('span', 'toast-icon', TOAST_ICON[type] || 'i'), el('span', 'toast-msg', message));
  const dismiss = () => {
    if (t.classList.contains('out')) return;
    t.classList.add('out');
    setTimeout(() => t.remove(), 200);
  };
  t.addEventListener('click', dismiss);
  toastHost.append(t);
  setTimeout(dismiss, duration);

  const snd = opts.sound === undefined ? type : opts.sound;
  if (snd) sfx.play(snd);
  return t;
}

// ── Confirm dialog (replaces the browser's confirm()) ─────────
function confirmDialog({ title = 'Are you sure?', message = '', confirmText = 'Confirm', danger = true } = {}) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const overlay = el('div', 'modal-overlay');
    const box = el('div', 'modal');
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'modal-title');
    const h = el('h3', null, title);
    h.id = 'modal-title';
    const cancel = el('button', 'quiet', 'Cancel');
    const ok = el('button', danger ? 'danger' : 'primary', confirmText);
    cancel.type = ok.type = 'button';
    box.append(h, el('p', null, message), (() => { const a = el('div', 'modal-actions'); a.append(cancel, ok); return a; })());
    overlay.append(box);

    const close = (val) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.classList.add('closing');
      setTimeout(() => overlay.remove(), 150);
      prevFocus?.focus?.();
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(false); }
      else if (e.key === 'Tab') {
        e.preventDefault();
        (document.activeElement === cancel ? ok : cancel).focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(false); });
    cancel.addEventListener('click', () => close(false));
    ok.addEventListener('click', () => close(true));
    document.body.append(overlay);
    sfx.play('warn');
    cancel.focus();   // safe default: Enter won't delete anything
  });
}

// ── Auth: the session cookie is sent automatically ───────────
function apiFetch(url, opts = {}) {
  return fetch(url, opts).then((r) => {
    if (r.status === 401) { location.href = '/login'; throw new Error('Not authenticated'); }
    return r;
  });
}

function timeLabel(seconds) {
  const h = String(Math.floor(seconds / 3600)).padStart(2, '0');
  const m = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0');
  const s = String(seconds % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function post(url, body = {}) {
  return apiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).then((r) => r.json());
}

function serverFields() {
  return { host: $('token-host').value.trim(), port: Number($('token-port').value) || 25565 };
}

// ── Token drop zone: tokens go straight to the server as idle bots ──
const dropZone = $('drop-zone');
const fileInput = $('file-input');

dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  sfx.play('drop');
  handleFiles([...e.dataTransfer.files]);
});
dropZone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });
fileInput.addEventListener('change', () => { handleFiles([...fileInput.files]); fileInput.value = ''; });

async function addTokenText(rawText) {
  const tokens = [...new Set(
    String(rawText || '').split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 10)
  )];
  if (!tokens.length) {
    $('token-notice').textContent = 'No tokens found. Paste one token per line.';
    toast('No tokens found.', 'warn');
    return;
  }
  if (tokens.length > 200) {
    $('token-notice').textContent = 'Please add no more than 200 tokens at a time.';
    toast('Maximum 200 tokens at a time.', 'warn');
    return;
  }
  try {
    const r = await post('/api/add-token', { tokens });
    const text = r.ok
      ? `Added ${r.added}${r.duplicates ? `, ${r.duplicates} already in the list` : ''}${r.invalid ? `, ${r.invalid} invalid` : ''}. Press Start on a bot to connect it.`
      : r.error;
    $('token-notice').textContent = text;
    toast(r.ok ? `Added ${r.added} account${r.added === 1 ? '' : 's'}${r.duplicates ? ` (${r.duplicates} duplicate)` : ''}` : text, r.ok && r.added ? 'success' : (r.ok ? 'warn' : 'error'));
    if (r.ok) $('token-paste-input').value = '';
  } catch {
    $('token-notice').textContent = 'Could not add tokens.';
    toast('Could not add tokens.', 'error');
  }
  refresh();
}

async function handleFiles(files) {
  const txtFiles = files.filter(f => f.name.endsWith('.txt') || f.type === 'text/plain');
  if (!txtFiles.length) { toast('Please drop .txt files only.', 'error'); return; }
  const texts = await Promise.all(txtFiles.map(f => f.text()));
  await addTokenText(texts.join('\n'));
}

$('add-pasted-tokens').addEventListener('click', () => {
  addTokenText($('token-paste-input').value);
});

$('start-all').addEventListener('click', async () => {
  const f = serverFields();
  if (!f.host) {
    $('token-notice').textContent = 'Enter a server address first.';
    toast('Enter a server address first.', 'warn');
    $('token-host').focus();
    return;
  }
  try {
    const r = await post('/api/start-all', f);
    $('token-notice').textContent = r.ok ? `Queued ${r.started} bot(s). They connect one at a time.` : r.error;
    if (!r.ok) toast(r.error, 'error');
    else if (r.started) toast(`Queued ${r.started} bot${r.started === 1 ? '' : 's'}: they connect one at a time`, 'success');
    else toast('Nothing to start: every bot is already running.', 'info');
  } catch {
    toast('Could not start the bots.', 'error');
  }
  refresh();
});

$('remove-all').addEventListener('click', async () => {
  const yes = await confirmDialog({
    title: 'Remove all bots?',
    message: 'Every bot will be disconnected and every token deleted from memory. This cannot be undone.',
    confirmText: 'Remove all'
  });
  if (!yes) return;
  await post('/api/remove-all');
  $('token-notice').textContent = 'All bots and tokens removed.';
  toast('All bots and tokens removed.', 'info', { sound: 'remove' });
  refresh();
});

// Per-row buttons (event delegation, rows are rebuilt on every refresh)
$('bot-rows').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const { act, id } = btn.dataset;
  btn.disabled = true;
  try {
    const who = btn.dataset.name || 'bot';
    if (act === 'start') {
      const f = serverFields();
      const r = await post('/api/start-bot', { id, ...(f.host ? f : {}) });
      if (!r.ok) { $('token-notice').textContent = r.error; toast(r.error, 'error'); }
      else toast(`${who}: ${r.message || 'Queued to connect.'}`, 'success');
    } else if (act === 'respawn') {
      const r = await post('/api/control', { id, action: 'respawn' });
      if (r.ok && !r.errors?.length) toast(`${who}: respawn requested`, 'success');
      else toast(r.error || r.errors?.[0] || 'Could not respawn.', 'error');
    } else if (act === 'interrupt') {
      await post('/api/interrupt', { id });
      toast(`${who}: connection attempt cancelled`, 'info');
    } else if (act === 'disconnect') {
      await post('/api/stop-bot', { id });
      toast(`${who} disconnected`, 'info');
    } else if (act === 'remove') {
      const yes = await confirmDialog({
        title: `Remove ${who}?`,
        message: 'The bot will be disconnected and its token deleted entirely.',
        confirmText: 'Remove'
      });
      if (!yes) { btn.disabled = false; return; }
      await post('/api/remove-bot', { id });
      toast(`${who} removed`, 'info', { sound: 'remove' });
    }
  } catch {
    toast('Request failed.', 'error');
  } finally {
    refresh();
  }
});

function actionButton(label, act, id, cls = 'quiet', title = '', name = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = label;
  b.dataset.act = act;
  b.dataset.id = id;
  if (name) b.dataset.name = name;
  if (title) b.title = title;
  return b;
}

// ── Microsoft device-code sign-in (microsoft.com/link) ────────
const MSA_LINK = 'https://www.microsoft.com/link';
let msaSig = '';
function msaLeft(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function renderMsa(bots) {
  const panel = $('msa-panel');
  const list = $('msa-list');
  const pending = bots.filter((b) => b.msaCode && b.msaCode.expiresAt > Date.now());
  panel.hidden = pending.length === 0;
  const sig = JSON.stringify(pending.map((b) => [b.id, b.msaCode.code]));
  if (sig !== msaSig) {
    msaSig = sig;
    list.replaceChildren();
    for (const b of pending) {
      const box = document.createElement('div');
      box.className = 'msa-item';
      const who = document.createElement('p');
      who.className = 'hint';
      who.textContent = `Account: ${b.username || b.label}`;
      const code = document.createElement('div');
      code.className = 'msa-code';
      code.textContent = b.msaCode.code;
      const steps = document.createElement('p');
      steps.className = 'hint';
      steps.textContent = '1. Open microsoft.com/link  2. Enter this code  3. Sign in with the Microsoft account';
      const left = document.createElement('span');
      left.className = 'msa-left';
      left.dataset.exp = String(b.msaCode.expiresAt);
      const acts = document.createElement('div');
      acts.className = 'acts';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'primary small';
      open.textContent = 'Open microsoft.com/link';
      open.addEventListener('click', () => window.open(MSA_LINK, '_blank', 'noopener,noreferrer'));
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'quiet small';
      copy.textContent = 'Copy code';
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(b.msaCode.code); toast('Code copied', 'success'); }
        catch { toast('Could not copy. Select the code and copy it manually.', 'warn'); }
      });
      acts.append(open, copy, left);
      box.append(who, code, steps, acts);
      list.append(box);
    }
  }
  for (const el of list.querySelectorAll('.msa-left')) {
    el.textContent = `expires in ${msaLeft(Number(el.dataset.exp) - Date.now())}`;
  }
}

// ── Status / log polling ──────────────────────────────────────
async function refresh() {
  try {
    const response = await apiFetch('/api/status');
    const data = await response.json();

    // Header dot: online if any bot is online
    const anyOnline = (data.bots || []).some(b => b.state === 'online');
    $('state').textContent = anyOnline ? 'Online' : 'Offline';
    $('dot').classList.toggle('online', anyOnline);

    // Bot table: rebuilt only when something other than the uptime clock changed,
    // so hover / press animations aren't wiped out every 2 seconds.
    const rows = $('bot-rows');
    const noBots = $('no-bots');
    const bots = data.bots || [];
    $('bot-badge').textContent = bots.length;
    syncConsoleSelector(bots);
    syncGuiSelector(bots);
    syncControl(bots);
    syncLiveViewer(bots);
    renderMsa(bots);
    noBots.style.display = bots.length ? 'none' : '';

    const sig = JSON.stringify(bots.map((b) => ({ ...b, uptimeSeconds: 0, controls: undefined })));
    if (sig === rowsSig) {
      for (const b of bots) {
        const c = rows.querySelector(`td[data-uptime="${b.id}"]`);
        if (c) c.textContent = timeLabel(b.uptimeSeconds || 0);
      }
    } else {
      rowsSig = sig;
      rows.replaceChildren();
      bots.forEach((b, i) => {
        const botName = b.username || b.label || 'bot';
        const tr = document.createElement('tr');
        const cell = (child, cls) => {
          const td = document.createElement('td');
          if (cls) td.className = cls;
          if (child instanceof Node) td.append(child); else td.textContent = child;
          tr.append(td);
          return td;
        };
        cell(String(i + 1), 'idx');
        const acct = cell(b.username || b.label || '—');
        if (b.lastError && b.state !== 'online') {
          const err = document.createElement('span');
          err.className = 'err';
          err.textContent = b.lastError;
          err.title = b.lastError;
          acct.append(err);
        }
        cell(b.host ? `${b.host}:${b.port}` : '—');
        let stateText = b.state;
        if (b.state === 'queued') stateText = `waiting (${b.queuePosition || 1} in line)`;
        if (b.state === 'offline' && b.reconnecting) stateText = 'offline, retrying';
        if (b.dead) stateText = 'online · dead';
        cell(stateText, `state-${b.state}${b.dead ? ' is-dead' : ''}`);
        cell(timeLabel(b.uptimeSeconds || 0)).dataset.uptime = b.id;

        const acts = document.createElement('div');
        acts.className = 'acts';
        if (b.state === 'queued' || b.state === 'connecting' || b.reconnecting) {
          acts.append(actionButton('Interrupt', 'interrupt', b.id, 'quiet', 'Cancel this connection attempt', botName));
        } else if (b.state === 'online') {
          if (b.dead) acts.append(actionButton('Respawn', 'respawn', b.id, 'primary', 'Respawn this bot', botName));
          acts.append(actionButton('Disconnect', 'disconnect', b.id, 'quiet', 'Disconnect but keep the token', botName));
        } else {
          acts.append(actionButton('Start', 'start', b.id, 'primary', 'Queue this bot to connect', botName));
        }
        acts.append(actionButton('Remove', 'remove', b.id, 'danger', 'Disconnect and delete the token entirely', botName));
        cell(acts);
        rows.append(tr);
      });
    }

    renderLogs(data.logs || []);
  } catch {
    $('notice').textContent = 'Cannot reach the local dashboard server.';
  }
}

// ── Activity log: categories ──────────────────────────────────
// "All bots": identical lines from different bots inside MERGE_MS collapse into one line with a ×N badge
// "Per bot":  everything a single bot logged
// "Raw":      every line, exactly as before
const MERGE_MS = 4000;
let logView = 'merged';
let logBotId = '';
let lastLogs = [];
const expandedGroups = new Set();

function groupLogs(logs) {
  const out = [];
  const open = new Map();   // key -> most recent group for that text
  for (const e of logs) {
    const who = e.botId || e.bot || '';
    const text = e.text ?? e.message;
    const key = `${e.level}|${e.kind || 'sys'}|${text}`;
    const t = Date.parse(e.time);
    const g = open.get(key);
    if (g && who && t - g.last <= MERGE_MS && !g.ids.has(who)) {
      g.last = t;
      g.ids.add(who);
      g.names.push(e.bot || who);
      continue;
    }
    const ng = { level: e.level, kind: e.kind || 'sys', text, time: e.time, first: t, last: t, ids: new Set([who]), names: [e.bot || who], key };
    open.set(key, ng);
    out.push(ng);
  }
  return out;
}

function syncLogBotSelect(logs) {
  const sel = $('log-bot');
  const names = new Map();
  for (const e of logs) if (e.botId) names.set(e.botId, e.bot);
  const sig = [...names].join('|');
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.replaceChildren();
    for (const [id, name] of names) {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = name;
      sel.append(o);
    }
  }
  if (!names.has(logBotId)) logBotId = names.keys().next().value || '';
  sel.value = logBotId;
}

function logLine(level, timeIso, ...parts) {
  const line = el('div', `log-line log-${level}`);
  line.append(el('span', 'log-time', new Date(timeIso).toLocaleTimeString()), ...parts);
  return line;
}

function renderLogs(logs) {
  lastLogs = logs;
  const lastItem = logs[logs.length - 1];
  const logKey = `${logView}|${logBotId}|${logs.length}|${lastItem ? lastItem.time + lastItem.message : ''}`;
  if (logKey === lastLogKey) return;
  lastLogKey = logKey;

  syncLogBotSelect(logs);
  $('log-bot').hidden = logView !== 'bot';
  $('log-hint').textContent = {
    merged: 'Identical lines received by several bots are shown once, with a ×N badge. Click a merged line to see which bots.',
    bot: '',
    raw: 'Every line from every bot, unmerged.'
  }[logView];

  const box = $('logs');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.replaceChildren();

  if (logView === 'merged') {
    for (const g of groupLogs(logs)) {
      const n = g.names.length;
      if (n === 1) {
        box.append(logLine(g.level, g.time, el('span', 'log-bot', g.names[0]), el('span', null, g.text)));
        continue;
      }
      const id = `${g.key}@${g.first}`;
      const line = logLine(g.level, g.time, el('span', 'log-count', `×${n}`), el('span', null, g.text));
      line.classList.add('log-merged');
      line.title = g.names.join(', ');
      if (expandedGroups.has(id)) {
        line.classList.add('open');
        line.append(el('div', 'log-names', g.names.join(', ')));
      }
      line.addEventListener('click', () => {
        if (expandedGroups.has(id)) expandedGroups.delete(id); else expandedGroups.add(id);
        sfx.play('click');
        lastLogKey = '';
        renderLogs(lastLogs);
      });
      box.append(line);
    }
    if (!box.children.length) box.append(el('p', 'muted', 'Waiting for activity…'));
  } else {
    const list = logView === 'bot' ? logs.filter((e) => e.botId === logBotId) : logs;
    for (const e of list) {
      box.append(logLine(e.level, e.time, el('span', null, logView === 'bot' ? (e.text ?? e.message) : e.message)));
    }
    if (!list.length) box.append(el('p', 'muted', logView === 'bot' ? 'No activity from this bot yet.' : 'Waiting for activity…'));
  }
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

document.querySelector('.log-tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab) return;
  logView = tab.dataset.view;
  for (const t of document.querySelectorAll('.log-tabs .tab')) {
    const on = t === tab;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  }
  lastLogKey = '';
  renderLogs(lastLogs);
  $('logs').scrollTop = $('logs').scrollHeight;
});
$('log-bot').addEventListener('change', (e) => {
  logBotId = e.target.value;
  lastLogKey = '';
  renderLogs(lastLogs);
  $('logs').scrollTop = $('logs').scrollHeight;
});

// ── Game GUI ──────────────────────────────────────────────────
// Mirrors the container window (chest / server menu) a bot has open and lets you click slots on
// that bot, or on every bot that has the same GUI open.
const guiSel = $('gui-bot');
const guiGrid = $('gui-grid');
let guiBotId = '';
let guiScope = 'one';
let guiSig = '';
let guiBusy = false;
let guiPollBusy = false;
let guiOnline = [];       // online bots, from the last status poll
let guiOthers = 0;
let guiHasWindow = false;

function hueOf(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h % 360;
}

function syncGuiSelector(bots) {
  guiOnline = bots.filter((b) => b.state === 'online');
  const sig = guiOnline.map((b) => `${b.id}:${b.username}:${b.window || ''}`).join('|');
  if (sig !== guiSel.dataset.sig) {
    guiSel.dataset.sig = sig;
    guiSel.replaceChildren();
    for (const b of guiOnline) {
      const o = document.createElement('option');
      o.value = b.id;
      o.textContent = (b.username || b.id.slice(0, 8)) + (b.window ? '  •  GUI open' : '');
      guiSel.append(o);
    }
  }
  if (!guiOnline.some((b) => b.id === guiBotId)) {
    guiBotId = (guiOnline.find((b) => b.window) || guiOnline[0] || {}).id || '';
  }
  guiSel.value = guiBotId;
}

function paintGuiHint() {
  const hint = $('gui-hint');
  if (!guiOnline.length) hint.textContent = 'No bots are online. Start one to see its inventory and control its GUI.';
  else if (guiScope === 'all') {
    hint.textContent = guiOthers
      ? `Clicks and drags go to this bot and ${guiOthers} other bot${guiOthers === 1 ? '' : 's'} showing the same GUI (or no GUI). Bots on a different GUI are skipped.`
      : 'No other bot shows the same GUI, so only this bot will be affected.';
  } else if (!guiHasWindow) {
    hint.textContent = 'No GUI open: this is the bot’s inventory. Drag items to rearrange them, or open a menu in-game (for example with /menu from the console).';
  } else hint.textContent = 'Click a slot to click it in-game (right-click / Shift+click work too). Drag items between the container and the inventory, or click an inventory item to quick-move it in.';
  $('gui-close').disabled = !guiHasWindow;
}

const invGrid = $('inv-grid');
let dragSlot = null;

// Slots are <div role="button"> (not <button>) so they can be dragged in every browser.
function makeSlot(it, slot, label) {
  const d = el('div', `gui-slot${it ? '' : ' empty'}`);
  d.setAttribute('role', 'button');
  d.tabIndex = 0;
  d.dataset.slot = slot;
  d.dataset.nosfx = '1';
  if (it) {
    d.draggable = true;
    d.style.background = `linear-gradient(160deg, hsl(${hueOf(it.id)} 45% 24%), hsl(${hueOf(it.id)} 40% 14%))`;
    d.append(el('span', 'gs-name', it.name), el('span', 'gs-count', it.count > 1 ? String(it.count) : ''));
    d.title = [`${it.name} (${it.id})`, `${label} slot ${slot}`, ...(it.lore || [])].join('\n');
  } else {
    d.title = `${label} slot ${slot} (empty)`;
  }
  return d;
}

function renderInv(inv) {
  invGrid.className = `gui-grid inv-grid cols-9${guiScope === 'all' ? ' all' : ''}`;
  invGrid.style.gridTemplateColumns = 'repeat(9, auto)';
  invGrid.replaceChildren();
  inv.slots.forEach((s, i) => {
    if (i === inv.hotbarFrom) invGrid.append(el('div', 'inv-gap'));
    invGrid.append(makeSlot(s.item, s.slot, i >= inv.hotbarFrom ? 'hotbar' : 'inventory'));
  });
  $('inv-note').textContent = inv.cursor
    ? `holding ${inv.cursor.count > 1 ? inv.cursor.count + '× ' : ''}${inv.cursor.name} on the cursor`
    : (inv.inGui ? 'drag items into the container above' : '');
}

function renderGui(win, others, inv, autoClicks) {
  renderAutoClicks(autoClicks || []);
  guiOthers = others || 0;
  guiHasWindow = !!win;
  paintGuiHint();
  const all = guiScope === 'all';
  guiGrid.classList.toggle('all', all && guiHasWindow);
  invGrid.classList.toggle('all', all && !!inv);
  const sig = JSON.stringify([win, inv, guiOthers, guiScope]);
  if (sig === guiSig) return;
  guiSig = sig;
  $('gui-title').hidden = guiGrid.hidden = !win;
  $('inv-wrap').hidden = !inv;

  if (win) {
    const t = $('gui-title');
    t.textContent = win.title;
    t.append(el('small', null, `${win.size} slots`));
    guiGrid.className = `gui-grid cols-${win.cols}${all ? ' all' : ''}`;
    guiGrid.style.gridTemplateColumns = `repeat(${win.cols}, auto)`;
    guiGrid.replaceChildren();
    win.slots.forEach((it, i) => guiGrid.append(makeSlot(it, i, 'container')));
  }
  if (inv) renderInv(inv);
}

async function loadGui() {
  if (guiPollBusy || guiBusy) return;
  if (!guiBotId) { renderGui(null, 0, null, []); return; }
  guiPollBusy = true;
  try {
    const r = await apiFetch(`/api/window?id=${encodeURIComponent(guiBotId)}`).then((x) => x.json());
    if (r.ok) renderGui(r.window, r.others, r.inventory, r.autoClicks); else renderGui(null, 0, null, []);
  } catch { /* the next poll will retry */ }
  finally { guiPollBusy = false; }
}

// ── Auto-click (repeat a slot click on a timer) ──
const acList = $('ac-list');
let acSig = '';

function fmtEvery(ms) {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${+(ms / 1000).toFixed(2)} s`;
  if (ms < 3600000) return `${+(ms / 60000).toFixed(2)} min`;
  return `${+(ms / 3600000).toFixed(2)} h`;
}

function renderAutoClicks(list) {
  const sig = JSON.stringify([guiBotId, list.map((a) => [a.id, a.runs, a.error])]);
  if (sig === acSig) return;
  acSig = sig;
  acList.replaceChildren();
  for (const a of list) {
    const row = el('div', 'ac-item');
    const info = el('div', 'ac-info');
    info.append(el('span', '', `Slot ${a.slot} · ${a.mode === 1 ? 'shift' : a.button === 1 ? 'right' : 'left'} click · every ${fmtEvery(a.everyMs)} `));
    info.append(el('small', '', `(${a.runs} click${a.runs === 1 ? '' : 's'} so far)`));
    if (a.error) info.append(el('div', 'ac-err', `Last error: ${a.error}`));
    const stop = el('button', 'quiet small', 'Stop');
    stop.type = 'button';
    stop.addEventListener('click', async () => {
      try {
        const r = await post('/api/window/autoclick/stop', { id: guiBotId, acId: a.id });
        if (!r.ok) toast(r.error, 'error'); else toast(`Stopped auto-click on slot ${a.slot}`, 'success', { sound: false });
      } catch { toast('Could not reach the server.', 'error'); }
      acSig = ''; loadGui();
    });
    row.append(info, stop);
    acList.append(row);
  }
  if (list.length > 1) {
    const all = el('button', 'quiet small', 'Stop all');
    all.type = 'button';
    all.addEventListener('click', async () => {
      try { await post('/api/window/autoclick/stop', { id: guiBotId, acId: 'all' }); } catch {}
      acSig = ''; loadGui();
    });
    acList.append(all);
  }
}

$('ac-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!guiBotId) { toast('No online bot selected.', 'error'); return; }
  const slot = Number($('ac-slot').value);
  const everyMs = Math.round(Number($('ac-every').value) * Number($('ac-unit').value));
  const [button, mode] = $('ac-btn').value.split(':').map(Number);
  const all = guiScope === 'all';
  try {
    const r = await post('/api/window/autoclick', { id: all ? 'all' : guiBotId, ref: guiBotId, slot, everyMs, button, mode });
    if (!r.ok) toast(r.error, 'error');
    else if (r.errors?.length && !r.started) toast(r.errors[0], 'error');
    else toast(`Auto-clicking slot ${slot}${all ? ` on ${r.started} bot${r.started === 1 ? '' : 's'}` : ''}`, r.errors?.length ? 'warn' : 'success');
  } catch { toast('Could not reach the server.', 'error'); }
  acSig = ''; loadGui();
});

function setGuiBusy(on) {
  for (const g of [guiGrid, invGrid]) g.classList.toggle('busy', on);
}

function afterGuiAction() {
  // give the server a moment to send the updated slots, then unlock the grids and refresh
  setTimeout(() => { guiBusy = false; setGuiBusy(false); loadGui(); }, 350);
}

async function guiClick(slot, button, mode) {
  if (guiBusy || !guiBotId) return;
  guiBusy = true;
  setGuiBusy(true);
  sfx.play('send');
  const all = guiScope === 'all';
  try {
    const r = await post('/api/window/click', { id: all ? 'all' : guiBotId, ref: guiBotId, slot, button, mode });
    if (!r.ok) toast(r.error, 'error');
    else if (r.errors?.length && !r.clicked) toast(r.errors[0], 'error');
    else if (all) {
      toast(`Clicked slot ${slot} on ${r.clicked} bot${r.clicked === 1 ? '' : 's'}${r.skipped ? `, skipped ${r.skipped} (different GUI)` : ''}`, r.errors?.length ? 'warn' : 'success');
    } else if (r.errors?.length) toast(r.errors[0], 'warn');
    else toast(`Clicked slot ${slot}`, 'success', { sound: false });
  } catch {
    toast('Could not reach the server.', 'error');
  } finally {
    afterGuiAction();
  }
}

async function guiMove(from, to) {
  if (guiBusy || !guiBotId || from === to) return;
  guiBusy = true;
  setGuiBusy(true);
  sfx.play('send');
  const all = guiScope === 'all';
  try {
    const r = await post('/api/window/move', { id: all ? 'all' : guiBotId, ref: guiBotId, from, to });
    if (!r.ok) toast(r.error, 'error');
    else if (r.errors?.length && !r.moved) toast(r.errors[0], 'error');
    else if (all) {
      toast(`Moved slot ${from} → ${to} on ${r.moved} bot${r.moved === 1 ? '' : 's'}${r.skipped ? `, skipped ${r.skipped} (different GUI)` : ''}`, r.errors?.length ? 'warn' : 'success');
    } else if (r.errors?.length) toast(r.errors[0], 'warn');
    else toast(`Moved slot ${from} → ${to}`, 'success', { sound: false });
  } catch {
    toast('Could not reach the server.', 'error');
  } finally {
    afterGuiAction();
  }
}

// One set of listeners for both grids (container + inventory share one slot-number space)
for (const grid of [guiGrid, invGrid]) {
  const inInv = grid === invGrid;
  const slotOf = (e) => e.target.closest('.gui-slot');

  const activate = (c, e) => {
    const slot = Number(c.dataset.slot);
    // inventory items: a plain click quick-moves them (into the open container / between hotbar and bag)
    guiClick(slot, 0, inInv || e.shiftKey ? 1 : 0);
  };
  grid.addEventListener('click', (e) => { const c = slotOf(e); if (c && !guiBusy) activate(c, e); });
  grid.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const c = slotOf(e);
    if (c) { e.preventDefault(); activate(c, e); }
  });
  grid.addEventListener('contextmenu', (e) => {
    const c = slotOf(e);
    if (!c) return;
    e.preventDefault();
    if (!inInv) guiClick(Number(c.dataset.slot), 1, 0);
  });

  grid.addEventListener('dragstart', (e) => {
    const c = slotOf(e);
    if (!c || guiBusy) { e.preventDefault(); return; }
    dragSlot = Number(c.dataset.slot);
    c.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', String(dragSlot)); } catch {}
  });
  grid.addEventListener('dragend', () => {
    dragSlot = null;
    for (const n of document.querySelectorAll('.gui-slot.dragging, .gui-slot.drop-target')) n.classList.remove('dragging', 'drop-target');
  });
  grid.addEventListener('dragover', (e) => {
    const c = slotOf(e);
    if (dragSlot == null || !c) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    for (const n of document.querySelectorAll('.gui-slot.drop-target')) if (n !== c) n.classList.remove('drop-target');
    c.classList.add('drop-target');
  });
  grid.addEventListener('dragleave', (e) => {
    const c = slotOf(e);
    if (c && !c.contains(e.relatedTarget)) c.classList.remove('drop-target');
  });
  grid.addEventListener('drop', (e) => {
    const c = slotOf(e);
    if (dragSlot == null || !c) return;
    e.preventDefault();
    const from = dragSlot;
    dragSlot = null;
    c.classList.remove('drop-target');
    guiMove(from, Number(c.dataset.slot));
  });
}

guiSel.addEventListener('change', () => { guiBotId = guiSel.value; guiSig = ''; loadGui(); });

document.querySelector('.seg').addEventListener('click', (e) => {
  const b = e.target.closest('.tab');
  if (!b) return;
  guiScope = b.dataset.scope;
  for (const t of document.querySelectorAll('.seg .tab')) {
    t.classList.toggle('active', t === b);
    t.setAttribute('aria-pressed', String(t === b));
  }
  guiSig = '';
  loadGui();
});

$('gui-close').addEventListener('click', async () => {
  const all = guiScope === 'all';
  const r = await post('/api/window/close', { id: all ? 'all' : guiBotId });
  if (!r.ok) toast(r.error, 'error');
  else toast(r.closed ? `Closed the GUI on ${r.closed} bot${r.closed === 1 ? '' : 's'}` : 'No GUI was open.', r.closed ? 'success' : 'info');
  loadGui();
});

// ── Console ───────────────────────────────────────────────────
const consoleForm  = $('console-form');
const consoleInput = $('console-input');
const consoleOut   = $('console-out');
const consoleTarget = $('console-target');
const cmdHistory = [];
let cmdHistoryIdx = -1;

function consoleLog(text, cls = 'co-info') {
  const line = document.createElement('div');
  line.className = `co-line ${cls}`;
  line.textContent = text;
  consoleOut.append(line);
  consoleOut.scrollTop = consoleOut.scrollHeight;
}

// Keep the account selector in sync with running bots
let consoleSig = '';
function syncConsoleSelector(bots) {
  const sig = bots.filter((b) => b.state === 'online').map((b) => `${b.id}:${b.username}`).join('|');
  if (sig === consoleSig) return;   // don't touch the dropdown while someone may have it open
  consoleSig = sig;
  const current = consoleTarget.value;
  // Clear everything except the "All bots" option
  while (consoleTarget.options.length > 1) consoleTarget.remove(1);
  for (const b of bots) {
    if (b.state !== 'online') continue;
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = b.username || b.id.slice(0, 8);
    consoleTarget.append(opt);
  }
  // Restore selection if still valid
  if ([...consoleTarget.options].some(o => o.value === current)) {
    consoleTarget.value = current;
  }
}

consoleForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = consoleInput.value.trim();
  if (!text) return;

  cmdHistory.unshift(text);
  if (cmdHistory.length > 50) cmdHistory.pop();
  cmdHistoryIdx = -1;
  consoleInput.value = '';

  const targetId = consoleTarget.value;  // 'all' or a bot id
  const label = targetId === 'all' ? 'ALL' : (consoleTarget.options[consoleTarget.selectedIndex]?.text || targetId.slice(0, 8));
  consoleLog(`[→ ${label}] ${text}`, 'co-sent');
  sfx.play('send');

  try {
    const res = await apiFetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: targetId, message: text })
    });
    const data = await res.json();
    if (!data.ok) {
      consoleLog(`Error: ${data.error}`, 'co-err');
      toast(data.error, 'error');
    } else {
      for (const line of data.output || []) consoleLog(line, 'co-info');
      for (const err of data.errors || []) consoleLog(`Error: ${err}`, 'co-err');
      if (data.errors?.length) toast(data.errors[0], 'warn');
      else if (targetId === 'all' && !(data.output || []).length) {
        consoleLog(`Sent to ${data.sent} bot${data.sent === 1 ? '' : 's'}.`, 'co-info');
      }
    }
  } catch {
    consoleLog('Could not reach the server.', 'co-err');
    toast('Could not reach the server.', 'error');
  }
});

// Arrow-up / arrow-down history navigation
consoleInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (cmdHistoryIdx < cmdHistory.length - 1) cmdHistoryIdx++;
    consoleInput.value = cmdHistory[cmdHistoryIdx] ?? '';
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (cmdHistoryIdx > 0) cmdHistoryIdx--;
    else { cmdHistoryIdx = -1; consoleInput.value = ''; return; }
    consoleInput.value = cmdHistory[cmdHistoryIdx] ?? '';
  }
});

// ── Bot control pad ───────────────────────────────────────────
const ctlTarget = $('ctl-target');
const ctlStatus = $('ctl-status');
let ctlBots = [];
let ctlSig = '';

function syncControl(bots) {
  ctlBots = bots.filter((b) => b.state === 'online');
  const sig = ctlBots.map((b) => `${b.id}:${b.username}`).join('|');
  if (sig !== ctlSig) {
    ctlSig = sig;
    const current = ctlTarget.value;
    while (ctlTarget.options.length > 1) ctlTarget.remove(1);
    for (const b of ctlBots) {
      const o = document.createElement('option');
      o.value = b.id;
      o.textContent = b.username || b.id.slice(0, 8);
      ctlTarget.append(o);
    }
    if ([...ctlTarget.options].some((o) => o.value === current)) ctlTarget.value = current;
  }
  const sel = ctlTarget.value === 'all' ? ctlBots : ctlBots.filter((b) => b.id === ctlTarget.value);
  // Reflect the state of the selected bot(s) on the buttons
  for (const btn of document.querySelectorAll('#ctl-panel [data-hold], #ctl-panel [data-toggle]')) {
    const k = btn.dataset.hold || btn.dataset.toggle;
    btn.classList.toggle('active', sel.length > 0 && sel.every((b) => (b.controls || []).includes(k)));
  }
  $('ctl-autorespawn').checked = sel.length > 0 && sel.every((b) => b.autoRespawn);
  const dead = sel.filter((b) => b.dead).length;
  $('ctl-respawn').disabled = !sel.length || (ctlTarget.value !== 'all' && !dead);
  ctlStatus.textContent = !ctlBots.length
    ? 'No bots are online yet.'
    : dead ? `${dead} bot${dead === 1 ? ' is' : 's are'} dead: press Respawn (or .respawn).`
    : `Controlling ${ctlTarget.value === 'all' ? `${ctlBots.length} online bot${ctlBots.length === 1 ? '' : 's'}` : (sel[0]?.username || 'bot')}.`;
}

async function control(body, { quiet = false } = {}) {
  try {
    const r = await post('/api/control', { id: ctlTarget.value, ...body });
    if (!r.ok) { if (!quiet) toast(r.error, 'error'); return r; }
    if (r.errors?.length && !quiet) toast(r.errors[0], 'warn');
    return r;
  } catch {
    if (!quiet) toast('Could not reach the server.', 'error');
  }
}

// Hold-to-move buttons: press on pointer down, release on up / cancel / leave
const held = new Set();
function press(k) { if (held.has(k)) return; held.add(k); control({ action: 'press', control: k }, { quiet: true }); }
function release(k) { if (!held.delete(k)) return; control({ action: 'release', control: k }, { quiet: true }); }

for (const btn of document.querySelectorAll('#ctl-panel [data-hold]')) {
  const k = btn.dataset.hold;
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); btn.setPointerCapture?.(e.pointerId); btn.classList.add('active'); press(k); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    btn.addEventListener(ev, () => { btn.classList.remove('active'); release(k); });
  }
}
for (const btn of document.querySelectorAll('#ctl-panel [data-toggle]')) {
  btn.addEventListener('click', async () => { await control({ action: 'toggle', control: btn.dataset.toggle }); refresh(); });
}
for (const btn of document.querySelectorAll('#ctl-panel [data-turn]')) {
  btn.addEventListener('click', () => control({ action: 'turn', deg: Number(btn.dataset.turn) }, { quiet: true }));
}
for (const btn of document.querySelectorAll('#ctl-panel [data-pitch]')) {
  btn.addEventListener('click', () => control({ action: 'turn', deg: 0, pitch: Number(btn.dataset.pitch) }, { quiet: true }));
}
$('ctl-stop').addEventListener('click', async () => { held.clear(); await control({ action: 'stop' }); refresh(); });
$('ctl-respawn').addEventListener('click', async () => {
  const r = await control({ action: 'respawn' });
  if (r?.ok && r.done) toast(`Respawn requested for ${r.done} bot${r.done === 1 ? '' : 's'}`, 'success');
  else if (r?.ok) toast('No dead bots to respawn.', 'info');
  refresh();
});
$('ctl-autorespawn').addEventListener('change', async (e) => {
  const r = await control({ action: 'autorespawn', value: e.target.checked });
  if (r?.ok) toast(`Auto-respawn ${e.target.checked ? 'on' : 'off'}`, 'info');
  refresh();
});
ctlTarget.addEventListener('change', () => { for (const k of [...held]) release(k); refresh(); });

// Keyboard control (opt-in): WASD walk · Space jump · Shift sneak · Ctrl sprint · arrows look
const KEYS = { KeyW: 'forward', KeyA: 'left', KeyS: 'back', KeyD: 'right', Space: 'jump' };
const kbToggle = $('kb-toggle');
const typing = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) && t !== kbToggle;
function kbOff() { for (const k of [...held]) release(k); }
kbToggle.addEventListener('change', () => { $('ctl-panel').classList.toggle('kb-on', kbToggle.checked); if (!kbToggle.checked) kbOff(); });
window.addEventListener('blur', kbOff);
document.addEventListener('keydown', (e) => {
  if (!kbToggle.checked || typing(e.target) || e.metaKey || e.altKey) return;
  const k = KEYS[e.code];
  if (k) { e.preventDefault(); press(k); return; }
  if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') { e.preventDefault(); control({ action: 'turn', deg: e.code === 'ArrowLeft' ? -8 : 8 }, { quiet: true }); }
  else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') { e.preventDefault(); control({ action: 'turn', deg: 0, pitch: e.code === 'ArrowUp' ? 6 : -6 }, { quiet: true }); }
  else if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'ControlLeft' || e.code === 'ControlRight') && !e.repeat) {
    const c = e.code.startsWith('Shift') ? 'sneak' : 'sprint';
    control({ action: 'press', control: c }, { quiet: true });
  }
});
document.addEventListener('keyup', (e) => {
  if (!kbToggle.checked) return;
  const k = KEYS[e.code];
  if (k) { release(k); return; }
  if (e.code.startsWith('Shift')) control({ action: 'release', control: 'sneak' }, { quiet: true });
  else if (e.code.startsWith('Control')) control({ action: 'release', control: 'sprint' }, { quiet: true });
});


// ── Live 3D viewer + manual takeover ─────────────────────────
const liveBotSelect = $('live-bot');
const liveFrame = $('live-view-frame');
const liveIframe = $('live-viewer');
const liveEmpty = $('live-view-empty');
const liveState = $('live-state');
const liveHint = $('live-hint');
const takeControlBtn = $('take-control');
const releaseControlBtn = $('release-control');
let liveSelectorSig = '';
let manualLiveControl = false;
let lastPointer = null;

function syncLiveViewer(bots) {
  const online = bots.filter((b) => b.state === 'online');
  const sig = online.map((b) => `${b.id}:${b.username}:${b.viewerPort || ''}:${b.viewerAvailable}`).join('|');
  if (sig !== liveSelectorSig) {
    liveSelectorSig = sig;
    const previous = liveBotSelect.value;
    liveBotSelect.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = online.length ? 'Choose an online bot' : 'No online bots';
    liveBotSelect.append(placeholder);
    for (const b of online) {
      const option = document.createElement('option');
      option.value = b.id;
      option.textContent = b.username || b.label || b.id.slice(0, 8);
      liveBotSelect.append(option);
    }
    if (online.some((b) => b.id === previous)) liveBotSelect.value = previous;
    else if (online.length) liveBotSelect.value = online[0].id;
  }
  const selected = online.find((b) => b.id === liveBotSelect.value);
  if (!selected) {
    liveState.textContent = 'Viewer offline';
    liveEmpty.hidden = false;
    liveEmpty.textContent = online.length ? 'Choose a bot to view its world.' : 'Connect and spawn a bot to start its live 3D view.';
    if (liveIframe.src !== 'about:blank') liveIframe.src = 'about:blank';
    setManualLiveControl(false);
    return;
  }
  if (!selected.viewerAvailable) {
    liveState.textContent = 'Viewer package missing';
    liveEmpty.hidden = false;
    liveEmpty.textContent = 'Install dependencies with npm install, then restart the dashboard.';
    return;
  }
  if (!selected.viewerPort) {
    liveState.textContent = 'Waiting for world spawn';
    liveEmpty.hidden = false;
    liveEmpty.textContent = 'This bot is connected. Its 3D viewer will appear after it spawns into the world.';
    return;
  }
  const viewerUrl = `http://${location.hostname || '127.0.0.1'}:${selected.viewerPort}`;
  if (liveIframe.dataset.viewerUrl !== viewerUrl) {
    liveIframe.dataset.viewerUrl = viewerUrl;
    liveIframe.src = viewerUrl;
  }
  liveEmpty.hidden = true;
  liveState.textContent = manualLiveControl ? 'Manual control active' : 'Live · read only';
}

function setManualLiveControl(enabled) {
  manualLiveControl = !!enabled;
  liveFrame.classList.toggle('manual', manualLiveControl);
  $('live-view-panel').classList.toggle('manual', manualLiveControl);
  takeControlBtn.disabled = manualLiveControl || !liveBotSelect.value;
  releaseControlBtn.disabled = !manualLiveControl;
  if (kbToggle.checked !== manualLiveControl) kbToggle.checked = manualLiveControl;
  $('ctl-panel').classList.toggle('kb-on', manualLiveControl);
  liveState.textContent = manualLiveControl ? 'Manual control active' : (liveBotSelect.value ? 'Live · read only' : 'Viewer offline');
  if (!manualLiveControl) {
    lastPointer = null;
    for (const key of [...held]) release(key);
  }
}

liveBotSelect.addEventListener('change', () => {
  setManualLiveControl(false);
  liveSelectorSig = '';
  // Reuse the most recent status snapshot on the next normal refresh.
  refresh();
});
takeControlBtn.addEventListener('click', () => {
  if (!liveBotSelect.value) return;
  ctlTarget.value = liveBotSelect.value;
  setManualLiveControl(true);
  liveHint.textContent = 'Manual control active for this bot only: use WASD, Space, Shift and Ctrl. Drag inside the view to look around. Release control to return to read-only viewing.';
});
releaseControlBtn.addEventListener('click', () => {
  setManualLiveControl(false);
  liveHint.textContent = 'The viewer is local to the computer running this dashboard. Manual controls use WASD, Space, Shift and Ctrl; drag the view to look around.';
});

const liveOverlay = $('live-view-overlay');
liveOverlay.addEventListener('pointerdown', (event) => {
  if (!manualLiveControl) return;
  lastPointer = { x: event.clientX, y: event.clientY };
  liveOverlay.setPointerCapture?.(event.pointerId);
});
liveOverlay.addEventListener('pointermove', (event) => {
  if (!manualLiveControl || !lastPointer) return;
  const dx = event.clientX - lastPointer.x;
  const dy = event.clientY - lastPointer.y;
  lastPointer = { x: event.clientX, y: event.clientY };
  if (Math.abs(dx) + Math.abs(dy) < 2) return;
  control({ action: 'turn', deg: dx * 0.28, pitch: -dy * 0.24 }, { quiet: true });
});
for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  liveOverlay.addEventListener(eventName, () => { lastPointer = null; });
}
kbToggle.addEventListener('change', () => {
  if (!kbToggle.checked && manualLiveControl) setManualLiveControl(false);
});

// ── Single Microsoft account form ─────────────────────────────
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  $('start').disabled = true;
  $('notice').textContent = 'Starting…';
  try {
    const payload = { host: $('host').value, port: $('port').value, username: $('username').value };
    const response = await apiFetch('/api/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    $('notice').textContent = result.ok ? result.message : result.error;
    toast(result.ok ? 'Connecting. If a sign-in code appears at the top, enter it at microsoft.com/link' : result.error, result.ok ? 'success' : 'error');
  } catch {
    $('notice').textContent = 'Could not start the bot.';
    toast('Could not start the bot.', 'error');
  } finally {
    $('start').disabled = false;
    refresh();
  }
});

// ── Server compatibility diagnostics ─────────────────────────
$('run-diagnostics').addEventListener('click', async () => {
  const button = $('run-diagnostics');
  const summary = $('diagnostic-summary');
  const results = $('diagnostic-results');
  button.disabled = true;
  summary.textContent = 'Checking DNS, TCP and Minecraft status…';
  results.replaceChildren();
  try {
    const response = await post('/api/diagnostics', serverFields());
    if (!response.ok) throw new Error(response.error || 'Diagnostics failed.');
    const r = response.result;
    summary.textContent = `Server: ${r.host}:${r.port} · Detected version: ${r.detectedVersion || 'unknown'} · Protocol: ${r.protocol ?? 'unknown'}`;
    for (const check of r.checks || []) {
      const row = el('div', 'diagnostic-row');
      const state = el('span', `diagnostic-state ${check.ok === true ? 'good' : check.ok === false ? 'bad' : 'neutral'}`, check.ok === true ? 'PASS' : check.ok === false ? 'FAIL' : 'INFO');
      const detail = el('div', 'diagnostic-detail');
      detail.append(el('strong', '', check.name), el('span', '', check.detail));
      row.append(state, detail);
      results.append(row);
    }
    toast('Server diagnostics complete.', 'success');
  } catch (error) {
    summary.textContent = error.message;
    toast(error.message, 'error');
  } finally { button.disabled = false; }
});

$('refresh').addEventListener('click', refresh);
refresh();
setInterval(refresh, 2000);
setInterval(loadGui, 1500);
