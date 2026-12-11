const mineflayer = require('mineflayer');
const { randomUUID, createHash } = require('node:crypto');
const config = require('./config');
const store = require('./store');
const commands = require('./commands');

// Optional: pathfinding for .goto / .follow (npm i mineflayer-pathfinder, already in optionalDependencies)
let pathfinderLib = null;
try { pathfinderLib = require('mineflayer-pathfinder'); } catch {}

// ── Shared log ring ───────────────────────────────────────────
const sharedLogs = [];
// meta (optional): { bot, botId, kind, text } so the dashboard can group identical
// lines coming from different bots. kind: 'chat' (incoming) · 'send' (outgoing) · 'sys'
function pushLog(message, level = 'info', meta = {}) {
  const entry = {
    time: new Date().toISOString(),
    level,
    message: String(message).slice(0, 800),
    ...(meta.botId ? {
      bot: meta.bot,
      botId: meta.botId,
      kind: meta.kind || 'sys',
      text: String(meta.text ?? message).slice(0, 800)
    } : {})
  };
  sharedLogs.push(entry);
  if (sharedLogs.length > 1000) sharedLogs.shift();
  console.log(`[${level}] ${entry.message}`);
}

// ── Diagnostics helpers ───────────────────────────────────────
const net = require('node:net');
const dns = require('node:dns').promises;
let mcProtocol = null;
try { mcProtocol = require('minecraft-protocol'); } catch {}

function jwtInfo(token) {
  try {
    const part = token.split('.')[1];
    const json = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (!json.exp) return 'JWT has no exp field';
    const mins = Math.round((json.exp * 1000 - Date.now()) / 60000);
    return mins > 0 ? `JWT valid, expires in ${mins} min` : `JWT EXPIRED ${-mins} min ago`;
  } catch {
    return 'not a JWT (cannot read expiry)';
  }
}

function tcpCheck(host, port, ms = 6000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const sock = net.connect({ host, port });
    const done = (r) => { sock.destroy(); resolve(r); };
    sock.setTimeout(ms, () => done(`TCP timeout after ${ms}ms`));
    sock.once('connect', () => done(`TCP connect OK (${Date.now() - t0}ms)`));
    sock.once('error', (e) => done(`TCP error: ${e.code || e.message}`));
  });
}

async function preflight(log, host, port) {
  try {
    const a = await dns.lookup(host);
    log(`DNS ${host} -> ${a.address}`);
  } catch (e) {
    log(`DNS lookup FAILED for ${host}: ${e.code || e.message}`, 'error');
  }
  log(await tcpCheck(host, port));
  if (mcProtocol?.ping) {
    try {
      const r = await Promise.race([
        mcProtocol.ping({ host, port }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('ping timeout 8s')), 8000))
      ]);
      const desc = typeof r.description === 'string' ? r.description : JSON.stringify(r.description || '');
      log(`Server ping OK: version "${r.version?.name}" (protocol ${r.version?.protocol}), players ${r.players?.online}/${r.players?.max}, motd ${desc.slice(0, 100)}`);
    } catch (e) {
      log(`Server ping FAILED: ${e.message}`, 'warn');
    }
  }
}

// ── GUI (container window) helpers ────────────────────────────
// Turn whatever the protocol layer gives us (JSON string, chat component, simplified NBT) into plain text.
function unwrapNbt(n) {
  if (n && typeof n === 'object' && typeof n.type === 'string' && 'value' in n) {
    if (n.type === 'compound') return Object.fromEntries(Object.entries(n.value || {}).map(([k, v]) => [k, unwrapNbt(v)]));
    if (n.type === 'list') return (n.value?.value || []).map(unwrapNbt);
    return n.value;
  }
  return n;
}
function flatText(t) {
  t = unwrapNbt(t);
  if (t == null) return '';
  if (typeof t === 'string') {
    if (/^\s*[\[{"]/.test(t)) { try { return flatText(JSON.parse(t)); } catch {} }
    return t;
  }
  if (typeof t === 'number' || typeof t === 'boolean') return String(t);
  if (Array.isArray(t)) return t.map(flatText).join('');
  if (typeof t === 'object') {
    let out = typeof t.text === 'string' ? t.text : (t.text != null ? flatText(t.text) : '');
    if (!out && t.translate) out = String(t.translate);
    if (t.extra) out += flatText(t.extra);
    return out;
  }
  return '';
}
const cleanText = (t) => flatText(t).replace(/§./g, '').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN_AUTOCLICK_MS = 250;
function fmtDuration(ms) {
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${+s.toFixed(2)} s`;
  if (s < 3600) return `${+(s / 60).toFixed(2)} min`;
  return `${+(s / 3600).toFixed(2)} h`;
}
function withTimeout(promise, ms, msg) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(msg)), ms); })
  ]).finally(() => clearTimeout(timer));
}

// ── Physics / knockback ───────────────────────────────────────
// Mineflayer simulates player physics (gravity, collisions, velocity decay) itself.
// This makes sure it is switched on, and applies server-sent velocity (knockback from
// hits, damage, piston/slime pushes, etc.) straight to the bot so it actually gets thrown.
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
function packetVelocity(p) {
  // Newer protocols: { velocity: { x, y, z } } already in blocks/tick
  if (p.velocity && typeof p.velocity === 'object') {
    const x = num(p.velocity.x), y = num(p.velocity.y), z = num(p.velocity.z);
    if (x != null && y != null && z != null) return [x, y, z];
  }
  // Older protocols: velocityX/Y/Z as int16, 8000 units = 1 block/tick
  const x = num(p.velocityX), y = num(p.velocityY), z = num(p.velocityZ);
  if (x != null && y != null && z != null) return [x / 8000, y / 8000, z / 8000];
  return null;
}

function setupPhysics(inst, bot) {
  if (!config.physics) {
    bot.physicsEnabled = false;
    inst.log('Physics disabled (PHYSICS=false).');
    return;
  }
  const enable = () => { if (inst.bot === bot) bot.physicsEnabled = true; };
  enable();
  bot.on('spawn', enable);       // re-enable after respawn / world change
  bot.on('respawn', enable);

  if (!config.knockback || !bot._client) return;
  bot._client.on('entity_velocity', (packet) => {
    if (inst.bot !== bot || !bot.entity || packet.entityId !== bot.entity.id) return;
    const v = packetVelocity(packet);
    if (!v) return;
    bot.entity.velocity.set(v[0], v[1], v[2]);   // set (not add): safe even if mineflayer also applied it
    bot.entity.onGround = false;
  });
}


// ── Respawn guard ─────────────────────────────────────────────
// A bot only respawns when it is TOLD to: the .respawn command, the dashboard button, or
// auto-respawn (per bot, or AUTO_RESPAWN=true). Any other respawn request (e.g. the library's
// own auto-respawn on death or world change) is dropped before it reaches the server, so an
// idle dead bot stays on the death screen.
function setupRespawnGuard(inst, bot) {
  const c = bot._client;
  if (!c || typeof c.write !== 'function') return;
  const realWrite = c.write.bind(c);
  c.write = (name, data, ...rest) => {
    if (name === 'client_command' && inst.bot === bot && !inst._allowRespawn) {
      const action = data && (data.actionId ?? data.payload);
      if (action === 0) {
        inst.log('Blocked an automatic respawn request (use .respawn or enable auto-respawn).', 'info');
        return;
      }
    }
    return realWrite(name, data, ...rest);
  };
  // Our own, permitted respawn. Both field names are sent: the packet layout differs between
  // protocol versions (payload / actionId) and the serializer ignores the one it doesn't use.
  inst._sendRespawn = () => {
    inst._allowRespawn = true;
    try { c.write('client_command', { actionId: 0, payload: 0 }); }
    finally { inst._allowRespawn = false; }
  };
  // Neutralise the library's helper so nothing else can trigger a respawn.
  bot.respawn = () => {};
}

const CONTROLS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];
let nextViewerPort = Number.parseInt(process.env.VIEWER_PORT_START || '3100', 10);
let mineflayerViewer = null;
try { mineflayerViewer = require('prismarine-viewer').mineflayer; } catch {}

// ── Connection queue ──────────────────────────────────────────
// Only ONE account may be in the "connecting" phase at a time. Every bot
// (first connect AND every reconnect) asks the queue "can I connect now?".
// The slot is handed to the next bot in line only after the previous one
// has logged in (or failed / been interrupted / timed out), plus a small gap.
class ConnectQueue {
  constructor() {
    this.waiting = [];     // entries not yet holding the slot
    this.active = null;    // entry currently holding (or about to get) the slot
    this.lastRelease = 0;
  }

  /** Resolves with a release() function, or null if cancelled while waiting. */
  acquire(inst) {
    return new Promise((resolve) => {
      const entry = { inst, resolve, granted: false, cancelled: false, timer: null };
      inst._queueEntry = entry;
      this.waiting.push(entry);
      this._pump();
    });
  }

  _pump() {
    if (this.active) return;
    const entry = this.waiting.shift();
    if (!entry) return;
    this.active = entry;
    const delay = Math.max(0, this.lastRelease + config.connectGapMs - Date.now());
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (entry.cancelled) return;
      entry.granted = true;
      entry.inst.log('Cleared to connect now.');
      entry.resolve(() => this._release(entry));
    }, delay);
  }

  _release(entry) {
    if (this.active !== entry) return;
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    this.active = null;
    if (entry.granted) this.lastRelease = Date.now();
    this._pump();
  }

  cancel(entry) {
    if (!entry) return;
    entry.cancelled = true;
    const i = this.waiting.indexOf(entry);
    if (i !== -1) this.waiting.splice(i, 1);
    if (!entry.granted) entry.resolve(null);
    this._release(entry);
  }

  /** 1-based position in line (1 = next / about to connect), or 0 if not waiting. */
  position(inst) {
    const e = inst._queueEntry;
    if (!e || e.granted || e.cancelled) return 0;
    if (this.active === e) return 1;
    const i = this.waiting.indexOf(e);
    return i === -1 ? 0 : i + 1 + (this.active && !this.active.granted ? 1 : 0);
  }
}

// ── Single bot instance ───────────────────────────────────────
// States: idle (never started / stopped) · queued · connecting · online · offline (dropped, may auto-retry)
class BotInstance {
  constructor(settings, queue) {
    this.id = randomUUID();
    this.viewerPort = nextViewerPort++;
    this.viewerStarted = false;
    this.queue = queue;
    this.settings = settings;          // { host?, port?, username?, token? }
    this.tokenHash = settings.token ? createHash('sha256').update(settings.token).digest('hex') : null;
    this.bot = null;
    this.state = 'idle';
    this.startedAt = null;
    this.reconnectTimer = null;
    this.manualStop = true;            // true until start() is called
    this.lastError = null;
    this.resolvedName = null;
    this.winTitle = null;              // title of the GUI currently open, if any
    this.attempt = 0;                  // bumped to invalidate in-flight connect() calls
    this.msaCode = null;               // pending Microsoft device-code { code, expiresAt }
    this._queueEntry = null;
    this._releaseSlot = null;
    this.dead = false;
    this.autoRespawn = typeof settings.autoRespawn === 'boolean' ? settings.autoRespawn : config.autoRespawn;
    this.respawnDelayMs = Number.isFinite(settings.respawnDelayMs) ? settings.respawnDelayMs : config.autoRespawnDelayMs;
    this._allowRespawn = false;
    this._sendRespawn = null;
    try { this.bot?.viewer?.close?.(); } catch {}
    this.viewerStarted = false;
    this._respawnTimer = null;
    this._ctlTimers = new Map();       // control name → auto-release timer
    this.autoClicks = new Map();       // auto-click id → { id, slot, button, mode, everyMs, runs, fails, lastError, lastAt, busy, timer }
    this._autoClickSeq = 0;
    this.onChange = null;              // set by the manager: called when saved settings change
  }

  get label() {
    return this.settings.username
      || (this.tokenHash ? 'tok-' + this.tokenHash.slice(0, 6) : this.id.slice(0, 8));
  }

  log(message, level = 'info', kind = 'sys') {
    const name = this.resolvedName || this.label;
    pushLog(`[${name}] ${message}`, level, { bot: name, botId: this.id, kind, text: message });
  }

  statusRow() {
    return {
      id: this.id,
      username: this.bot?.username || this.resolvedName || this.settings.username || null,
      label: this.label,
      kind: this.settings.token ? 'token' : 'microsoft',
      hasToken: !!this.settings.token,
      host: this.settings.host || null,
      port: this.settings.port || null,
      state: this.state,
      viewerPort: this.viewerStarted && this.state === 'online' ? this.viewerPort : null,
      viewerAvailable: !!mineflayerViewer,
      queuePosition: this.state === 'queued' ? this.queue.position(this) : 0,
      reconnecting: !!this.reconnectTimer,
      uptimeSeconds: this.startedAt && this.state === 'online'
        ? Math.floor((Date.now() - this.startedAt) / 1000) : 0,
      lastError: this.lastError,
      msaCode: this.msaCode && this.msaCode.expiresAt > Date.now() && this.state !== 'online'
        ? this.msaCode : null,
      window: this.state === 'online' ? this.winTitle : null,
      dead: this.state === 'online' && this.dead,
      autoRespawn: this.autoRespawn,
      controls: this.state === 'online' && this.bot?.controlState
        ? CONTROLS.filter((k) => this.bot.controlState[k]) : []
    };
  }

  // ── Respawn ──
  /** Respawn a dead bot (the only way a bot respawns, besides auto-respawn). */
  respawn() {
    if (!this.bot || this.state !== 'online') throw new Error('not online');
    if (!this.dead) throw new Error('The bot is alive, nothing to respawn.');
    if (!this._sendRespawn) throw new Error('Respawn is not available for this connection.');
    if (this._respawnTimer) { clearTimeout(this._respawnTimer); this._respawnTimer = null; }
    this._sendRespawn();
    this.log('Respawn requested.', 'info', 'send');
  }

  setAutoRespawn(on, delayMs) {
    this.autoRespawn = !!on;
    if (Number.isFinite(delayMs)) this.respawnDelayMs = Math.max(0, Math.min(60000, delayMs));
    this.settings.autoRespawn = this.autoRespawn;
    this.settings.respawnDelayMs = this.respawnDelayMs;
    this.log(`Auto-respawn ${this.autoRespawn ? 'on' : 'off'}.`);
    if (this.autoRespawn && this.dead && this.state === 'online') this._queueAutoRespawn();
    this.onChange?.();
  }

  _queueAutoRespawn() {
    if (this._respawnTimer) return;
    const bot = this.bot;
    this._respawnTimer = setTimeout(() => {
      this._respawnTimer = null;
      if (this.bot !== bot || !this.dead || !this.autoRespawn) return;
      try { this.respawn(); } catch (e) { this.log(`Auto-respawn failed: ${e.message}`, 'warn'); }
    }, this.respawnDelayMs);
    this._respawnTimer.unref?.();
  }

  // ── Movement / control ──
  /** Press or release a control (forward/back/left/right/jump/sprint/sneak). Auto-releases after forMs. */
  setControl(name, on, forMs = 30000) {
    if (!CONTROLS.includes(name)) throw new Error(`Unknown control "${name}".`);
    if (!this.bot || this.state !== 'online') throw new Error('not online');
    this.bot.setControlState(name, !!on);
    const old = this._ctlTimers.get(name);
    if (old) { clearTimeout(old); this._ctlTimers.delete(name); }
    // Sneak/sprint are toggles the user expects to stay; movement and jump get a safety timeout
    // so a lost "release" (closed tab, dropped connection) can't leave a bot walking forever.
    if (on && name !== 'sneak' && name !== 'sprint') {
      const t = setTimeout(() => {
        this._ctlTimers.delete(name);
        try { this.bot?.setControlState(name, false); } catch {}
      }, forMs);
      t.unref?.();
      this._ctlTimers.set(name, t);
    }
  }

  releaseAll() {
    for (const t of this._ctlTimers.values()) clearTimeout(t);
    this._ctlTimers.clear();
    const bot = this.bot;
    if (!bot) return;
    for (const k of CONTROLS) { try { bot.setControlState(k, false); } catch {} }
  }

  async look(yaw, pitch) {
    if (!this.bot || this.state !== 'online') throw new Error('not online');
    await this.bot.look(yaw, pitch, true);
  }

  /** Turn by degrees: positive = right (clockwise seen from above). Pitch: positive = up. */
  async turn(deg, pitchDeg = 0) {
    const e = this.bot?.entity;
    if (!e || this.state !== 'online') throw new Error('not online');
    const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, e.pitch + pitchDeg * Math.PI / 180));
    await this.look(e.yaw - deg * Math.PI / 180, pitch);
  }

  _pathfinder() {
    if (!pathfinderLib) throw new Error('Pathfinding is not installed. Run: npm install mineflayer-pathfinder');
    const bot = this.bot;
    if (!bot || this.state !== 'online') throw new Error('not online');
    if (!bot.pathfinder) bot.loadPlugin(pathfinderLib.pathfinder);
    bot.pathfinder.setMovements(new pathfinderLib.Movements(bot));
    return { bot, goals: pathfinderLib.goals };
  }
  pathGoto(x, y, z) {
    const { bot, goals } = this._pathfinder();
    bot.pathfinder.setGoal(new goals.GoalBlock(Math.floor(x), Math.floor(y), Math.floor(z)));
  }
  pathFollow(name) {
    const { bot, goals } = this._pathfinder();
    const target = bot.players?.[name]?.entity;
    if (!target) throw new Error(`Can't see player "${name}".`);
    bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
  }
  stopPath() {
    try { this.bot?.pathfinder?.setGoal(null); } catch {}
  }

  // ── GUI ──
  /** Plain, JSON-safe view of one item stack (or null). */
  _slotView(it) {
    if (!it) return null;
    let lore = [];
    try { lore = (it.customLore || []).slice(0, 8).map(cleanText).filter(Boolean); } catch {}
    let name = it.displayName || it.name;
    try { if (it.customName) name = cleanText(it.customName) || name; } catch {}
    return { name, id: it.name, count: it.count, lore };
  }

  /** Snapshot of the container window this bot has open, or null. */
  windowSnapshot() {
    const w = this.bot?.currentWindow;
    if (!w || this.state !== 'online') return null;
    const size = Number.isInteger(w.inventoryStart) ? w.inventoryStart : w.slots.length;
    const type = String(w.type ?? '');
    let cols = 9;
    const m = /generic_(\d)x\d/.exec(type);
    if (m) cols = Number(m[1]);
    else if (/3x3|dispenser|dropper/.test(type)) cols = 3;
    else if (/hopper/.test(type) || size === 5) cols = 5;
    else if (size % 9 === 0) cols = 9;
    const slots = [];
    for (let i = 0; i < size; i++) slots.push(this._slotView(w.slots[i]));
    return { title: this.winTitle || cleanText(w.title) || type || 'Window', type, cols, size, slots };
  }

  /**
   * The bot's own inventory (27 main + 9 hotbar), numbered with the slot ids of whatever window
   * is active, so the same numbers can be used for clicks: inside a chest the player inventory
   * starts at the container size; with no GUI open it is the normal inventory window (9..44).
   */
  inventorySnapshot() {
    const bot = this.bot;
    if (!bot || this.state !== 'online') return null;
    const w = bot.currentWindow || bot.inventory;
    if (!w) return null;
    const start = bot.currentWindow
      ? (Number.isInteger(w.inventoryStart) ? w.inventoryStart : Math.max(0, w.slots.length - 36))
      : 9;
    const slots = [];
    for (let i = 0; i < 36; i++) {
      const slot = start + i;
      if (slot >= w.slots.length) break;
      slots.push({ slot, item: this._slotView(w.slots[slot]) });
    }
    const cursor = this._slotView(w.selectedItem || bot.inventory?.selectedItem);
    return { slots, hotbarFrom: 27, inGui: !!bot.currentWindow, cursor };
  }

  /** Click a slot in the open GUI. button: 0 left / 1 right · mode: 0 normal / 1 shift. */
  async clickSlot(slot, button = 0, mode = 0, quiet = false) {
    const bot = this.bot;
    if (!bot || this.state !== 'online') throw new Error('not online');
    const w = bot.currentWindow || bot.inventory;
    if (!w) throw new Error('no inventory available');
    if (!Number.isInteger(slot) || slot < 0 || slot >= w.slots.length) throw new Error(`slot ${slot} does not exist in this window`);
    await withTimeout(bot.clickWindow(slot, button, mode), 4000, 'the server did not confirm the click');
    if (!quiet) this.log(`GUI click: slot ${slot} (${mode === 1 ? 'shift' : button === 1 ? 'right' : 'left'})`, 'info', 'send');
  }

  // ── Auto-click: click a slot over and over on a timer ──
  /** Start clicking `slot` every `everyMs`. Replaces an existing auto-click on the same slot + button. */
  addAutoClick({ slot, everyMs, button = 0, mode = 0 }) {
    if (!Number.isInteger(slot) || slot < 0 || slot > 255) throw new Error('Invalid slot.');
    if (!Number.isFinite(everyMs) || everyMs < MIN_AUTOCLICK_MS) throw new Error(`Interval must be at least ${MIN_AUTOCLICK_MS} ms.`);
    if (everyMs > 24 * 3600 * 1000) throw new Error('Interval must be at most 24 hours.');
    for (const ac of [...this.autoClicks.values()]) {
      if (ac.slot === slot && ac.button === button && ac.mode === mode) this.removeAutoClick(ac.id, true);
    }
    if (this.autoClicks.size >= 20) throw new Error('Too many auto-clicks on this bot (max 20).');
    const ac = { id: ++this._autoClickSeq, slot, button, mode, everyMs, runs: 0, fails: 0, lastError: null, lastAt: null, busy: false, timer: null };
    ac.timer = setInterval(() => this._autoClickTick(ac), everyMs);
    this.autoClicks.set(ac.id, ac);
    this.log(`Auto-click started: slot ${slot} (${mode === 1 ? 'shift' : button === 1 ? 'right' : 'left'}) every ${fmtDuration(everyMs)}.`, 'info', 'send');
    return ac.id;
  }

  async _autoClickTick(ac) {
    if (ac.busy || !this.bot || this.state !== 'online') return;   // paused while offline; resumes on reconnect
    ac.busy = true;
    try {
      await this.clickSlot(ac.slot, ac.button, ac.mode, true);
      ac.runs++;
      ac.lastAt = Date.now();
      if (ac.lastError) { this.log(`Auto-click slot ${ac.slot} works again.`); ac.lastError = null; ac.fails = 0; }
    } catch (e) {
      ac.fails++;
      ac.lastError = e.message;
      if (ac.fails === 1 || ac.fails % 30 === 0) this.log(`Auto-click slot ${ac.slot} failed: ${e.message} (still trying every ${fmtDuration(ac.everyMs)})`, 'warn');
    } finally { ac.busy = false; }
  }

  /** Stop one auto-click by id, or all of them with 'all'. Returns how many were stopped. */
  removeAutoClick(id, silent = false) {
    const list = id === 'all' ? [...this.autoClicks.values()] : [this.autoClicks.get(Number(id))].filter(Boolean);
    for (const ac of list) { clearInterval(ac.timer); this.autoClicks.delete(ac.id); }
    if (list.length && !silent) this.log(`Auto-click stopped (${list.length}).`, 'info', 'send');
    return list.length;
  }

  autoClickList() {
    return [...this.autoClicks.values()].map((ac) => ({
      id: ac.id, slot: ac.slot, button: ac.button, mode: ac.mode, everyMs: ac.everyMs,
      runs: ac.runs, lastAt: ac.lastAt, error: ac.lastError
    }));
  }

  /**
   * Drag & drop: pick the stack up in slot `from` and put it down in slot `to`
   * (works between the container and the inventory in both directions). If the target
   * swapped a different stack onto the cursor, that stack is put back into `from`.
   */
  async moveItem(from, to) {
    const bot = this.bot;
    if (!bot || this.state !== 'online') throw new Error('not online');
    const w = bot.currentWindow || bot.inventory;
    if (!w) throw new Error('no inventory available');
    for (const s of [from, to]) {
      if (!Number.isInteger(s) || s < 0 || s >= w.slots.length) throw new Error(`slot ${s} does not exist in this window`);
    }
    if (from === to) return;
    if (!w.slots[from]) throw new Error(`slot ${from} is empty`);
    await withTimeout(bot.clickWindow(from, 0, 0), 4000, 'the server did not confirm the pick-up');
    try {
      await withTimeout(bot.clickWindow(to, 0, 0), 4000, 'the server did not confirm the drop');
    } finally {
      // Never leave a stack stuck on the cursor (it would be dropped when the GUI closes)
      const cur = w.selectedItem || bot.inventory?.selectedItem;
      if (cur) { try { await withTimeout(bot.clickWindow(from, 0, 0), 4000, 'could not put the item back'); } catch {} }
    }
    this.log(`GUI drag: slot ${from} → slot ${to}`, 'info', 'send');
  }

  closeGui() {
    const bot = this.bot;
    if (!bot || !bot.currentWindow) return false;
    bot.closeWindow(bot.currentWindow);
    return true;
  }

  async _fetchProfile(accessToken) {
    // Ask Mojang for the real UUID + username tied to this access token
    const res = await fetch('https://api.minecraftservices.com/minecraft/profile', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10000)
    });
    this.log(`Mojang profile lookup -> HTTP ${res.status}`);
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Mojang profile lookup failed (${res.status}): ${body.slice(0, 120)}`);
    }
    return res.json(); // { id, name, skins, capes }
  }

  /** Start button. Safe to call when already running (does nothing). */
  start(overrides = {}) {
    if (['queued', 'connecting', 'online'].includes(this.state)) return false;
    if (overrides.host) this.settings.host = overrides.host;
    if (overrides.port) this.settings.port = overrides.port;
    if (!this.settings.host) throw new Error('No server address set.');
    if (!this.settings.port) this.settings.port = 25565;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    this.manualStop = false;
    this.onChange?.();                 // remember the server address
    this.connect();
    return true;
  }

  async connect() {
    if (this.manualStop) return;
    const attempt = ++this.attempt;
    const alive = () => this.attempt === attempt && !this.manualStop;

    // 1) Ask the queue whether we may connect right now
    this.state = 'queued';
    this.log(`Asking to connect… ${this.queue.active ? 'waiting for the account ahead to finish connecting' : 'slot is free'}`);
    const release = await this.queue.acquire(this);
    if (!release) return;                       // interrupted while waiting
    if (!alive()) { release(); return; }

    // Slot is ours until we log in, fail, get interrupted, or time out.
    let slotTimer = null;
    const done = () => {
      if (slotTimer) { clearTimeout(slotTimer); slotTimer = null; }
      release();
      if (this._releaseSlot === done) this._releaseSlot = null;
    };
    this._releaseSlot = done;
    slotTimer = setTimeout(() => {
      this.log(`Not logged in after ${Math.round(config.connectTimeoutMs / 1000)}s: letting the next account go ahead.`, 'warn');
      done();
    }, config.connectTimeoutMs);
    slotTimer.unref?.();

    // 2) Connect
    this.state = 'connecting';
    this.log(`Connecting to ${this.settings.host}:${this.settings.port}… (MC_VERSION=${config.defaultVersion || 'auto'})`);
    await preflight((m, l) => this.log(m, l), this.settings.host, this.settings.port);
    if (!alive()) return;

    const options = {
      host: this.settings.host,
      port: this.settings.port,
      version: config.defaultVersion || false,
      hideErrors: false,
      respawn: false                   // never respawn: stay on the death screen
    };

    if (this.settings.token) {
      // Resolve the real UUID/username from Mojang before connecting
      let profile;
      try {
        profile = await this._fetchProfile(this.settings.token);
      } catch (err) {
        if (!alive()) return;
        this.state = 'offline';
        this.lastError = err.message;
        const expired = /\(401\)/.test(err.message);
        this.log(`Token rejected by Mojang${expired ? ' (expired or invalid; grab a fresh one, they last ~24h)' : ''}: ${err.message}`, 'error');
        done();
        if (!expired) this._scheduleReconnect();   // retrying an expired token is pointless
        return;
      }
      if (!alive()) return;
      this.resolvedName = profile.name;
      this.log(`Token resolved → ${profile.name} (${profile.id}); ${jwtInfo(this.settings.token)}`);
      const session = {
        accessToken: this.settings.token,
        selectedProfile: { id: profile.id, name: profile.name },
        clientToken: randomUUID().replace(/-/g, '')
      };
      options.username = profile.name;
      // Custom auth function: hands the token straight to the protocol layer
      // (the old 'microsoft' + session combo could silently start a device-code flow and hang).
      options.auth = (client, opts) => {
        this.log('Auth hook reached: using supplied token session.');
        client.username = profile.name;
        client.session = session;
        opts.accessToken = session.accessToken;
        opts.haveCredentials = true;
        client.emit('session', session);
        opts.connect(client);
      };
      options.onMsaCode = () => { this.log('Microsoft device-code flow was triggered, which means the token was ignored.', 'error'); };
    } else {
      options.username = this.settings.username;
      options.auth = 'microsoft';
      options.profilesFolder = config.profilesFolder;
      // Device-code login (microsoft.com/link): surface the code in the dashboard.
      // Once signed in, the session is cached in data/profiles, so no code is needed next time.
      options.onMsaCode = (data) => {
        const code = String(data?.user_code || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 16);
        const seconds = Number(data?.expires_in) > 0 ? Number(data.expires_in) : 900;
        this.msaCode = { code, expiresAt: Date.now() + seconds * 1000 };
        this.log(`Microsoft sign-in needed: open https://www.microsoft.com/link and enter code ${code}`, 'warn');
      };
    }

    try {
      this.bot = mineflayer.createBot(options);
    } catch (error) {
      this.state = 'offline';
      this.lastError = error.message;
      this.log(`Could not create bot: ${error.message}`, 'error');
      done();
      this._scheduleReconnect();
      return;
    }

    const bot = this.bot;
    setupPhysics(this, bot);
    setupRespawnGuard(this, bot);

    // Watchdog: tell the user if nothing happens
    const watchdog = setTimeout(() => {
      if (this.bot === bot && this.state !== 'online') {
        this.log('Still not logged in after 30s. Check the lines above (ping, auth hook, kicks). Server may be whitelisted, wrong version, or blocking this IP.', 'warn');
      }
    }, 30000);
    watchdog.unref?.();

    const c = bot._client;
    if (c) {
      c.on('connect', () => this.log('Protocol: TCP socket connected.'));
      c.on('session', () => this.log('Protocol: session set.'));
      c.on('state', (n, o) => this.log(`Protocol: state ${o} -> ${n}`));
      c.on('disconnect', (p) => this.log(`Protocol: server sent disconnect: ${JSON.stringify(p).slice(0, 400)}`, 'warn'));
      c.on('error', (e) => this.log(`Protocol error: ${e.message}`, 'error'));
      c.on('end', (r) => this.log(`Protocol: connection ended (${r || 'no reason'})`, 'warn'));
    }
    bot.on('version', (v) => this.log(`Using protocol version ${v}`));
    bot.on('login', () => this.log('Login packet received.'));

    bot.once('login', () => {
      if (this.bot !== bot) return;
      this.state = 'online';
      this.startedAt = Date.now();
      this.lastError = null;
      this.msaCode = null;
      this.log(`Logged in as ${bot.username}.`);
      done();                                   // next account in line may now connect
    });

    let spawnedOnce = false;
    bot.on('spawn', () => {
      if (mineflayerViewer && !this.viewerStarted) {
        try {
          mineflayerViewer(bot, { port: this.viewerPort, firstPerson: true, viewDistance: 6 });
          this.viewerStarted = true;
          this.log(`Live 3D viewer started on local port ${this.viewerPort}.`);
        } catch (error) {
          this.log(`Live viewer could not start: ${error.message}`, 'warn');
        }
      }
      const wasDead = this.dead;
      this.dead = false;
      this.log(wasDead ? 'Respawned.' : spawnedOnce ? 'World changed.' : 'Spawned in the world.');
      spawnedOnce = true;
    });
    bot.on('death', () => {
      this.dead = true;
      this.releaseAll();
      this.stopPath();
      if (this.autoRespawn) {
        this.log(`Died. Respawning in ${Math.round(this.respawnDelayMs / 100) / 10}s (auto-respawn on).`, 'warn');
        this._queueAutoRespawn();
      } else {
        this.log('Died. Staying on the death screen: use .respawn or the Respawn button.', 'warn');
      }
    });
    bot.on('windowOpen', (w) => {
      this.winTitle = cleanText(w.title) || String(w.type || 'window');
      this.log(`GUI opened: "${this.winTitle}"`);
    });
    bot.on('windowClose', () => {
      if (this.winTitle != null) { this.winTitle = null; this.log('GUI closed.'); }
    });
    bot.on('message', (jsonMsg) => {
      const msg = jsonMsg.toString();
      if (msg) this.log(`CHAT ${msg}`, 'info', 'chat');
    });
    bot.on('kicked', (reason) => {
      const text = typeof reason === 'string' ? reason : JSON.stringify(reason);
      this.lastError = `Kicked: ${text}`;
      this.log(this.lastError, 'warn');
    });
    bot.on('error', (error) => {
      this.lastError = error.message;
      this.log(`Error: ${error.message}`, 'error');
    });
    bot.once('end', (reason) => {
      clearTimeout(watchdog);
      if (this.bot !== bot) return;
      try { bot.viewer?.close?.(); } catch {}
      this.viewerStarted = false;
      this.bot = null;
      this.winTitle = null;
      this.msaCode = null;
      this.state = 'offline';
      this.startedAt = null;
      this._resetLive();
      this.log(`Disconnected${reason ? `: ${reason}` : '.'}`, 'warn');
      done();                                   // never hold the slot after a failed attempt
      this._scheduleReconnect();
    });
  }

  /** Clear per-connection state when the connection goes away. */
  _resetLive() {
    this.dead = false;
    this._allowRespawn = false;
    this._sendRespawn = null;
    try { this.bot?.viewer?.close?.(); } catch {}
    this.viewerStarted = false;
    if (this._respawnTimer) { clearTimeout(this._respawnTimer); this._respawnTimer = null; }
    for (const t of this._ctlTimers.values()) clearTimeout(t);
    this._ctlTimers.clear();
  }

  _scheduleReconnect() {
    if (this.manualStop || !config.autoReconnect || this.reconnectTimer) return;
    this.log(`Reconnect in ${Math.ceil(config.reconnectDelayMs / 1000)}s.`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualStop && this.state === 'offline') this.connect();   // goes through the queue again
    }, config.reconnectDelayMs);
    this.reconnectTimer.unref?.();
  }

  /**
   * Interrupt / disconnect: abort whatever this bot is doing (waiting in line,
   * connecting, online, or waiting to retry) and park it as "idle".
   * The token is kept so Start can be pressed again.
   */
  halt(reason = 'Stopped from dashboard') {
    const wasState = this.state;
    this.manualStop = true;
    this.attempt++;                              // invalidates any in-flight connect()
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    this.queue.cancel(this._queueEntry);         // leave the line
    this._queueEntry = null;
    this._releaseSlot?.();                       // free the slot if we held it
    this.removeAutoClick('all', true);
    const bot = this.bot;
    this.releaseAll();
    this.bot = null;
    this.winTitle = null;
    this.msaCode = null;
    this.state = 'idle';
    this.startedAt = null;
    this._resetLive();
    if (bot) { try { bot.quit(reason); } catch { try { bot.end(); } catch {} } }
    this.log(wasState === 'queued' || wasState === 'connecting' ? 'Interrupted.' : 'Stopped.');
  }

  /** Remove: halt and wipe the token from memory. */
  destroy() {
    this.halt('Removed from dashboard');
    this.settings.token = null;
    this.tokenHash = null;
    this.resolvedName = null;
  }
}

// ── Multi-bot manager ─────────────────────────────────────────
class BotManager {
  constructor() {
    this.bots = new Map();  // id → BotInstance (insertion order = queue order)
    this.queue = new ConnectQueue();
    this._saveTimer = null;
    this._loadSaved();
  }

  // ── Persistence (data/accounts.json) ──
  _track(inst) {
    inst.onChange = () => this.persist();
    return inst;
  }

  /** Debounced save of the whole bot list. */
  persist() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => { this._saveTimer = null; this.persistNow(); }, 300);
    this._saveTimer.unref?.();
  }

  persistNow() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    const accounts = [...this.bots.values()].map((b) => ({
      type: b.settings.token ? 'token' : 'microsoft',
      ...(b.settings.token ? { token: b.settings.token } : { username: b.settings.username }),
      host: b.settings.host || null,
      port: b.settings.port || null,
      autoRespawn: b.autoRespawn,
      respawnDelayMs: b.respawnDelayMs
    }));
    const err = store.save(accounts);
    if (err) pushLog(`Could not save accounts: ${err}`, 'error');
  }

  _loadSaved() {
    const { accounts, error } = store.load();
    if (error) { pushLog(error, 'error'); return; }
    let n = 0;
    for (const a of accounts) {
      try {
        const settings = {
          host: a.host || undefined, port: a.port || undefined,
          autoRespawn: a.autoRespawn, respawnDelayMs: a.respawnDelayMs
        };
        if (a.type === 'token' && a.token) settings.token = String(a.token);
        else if (a.type === 'microsoft' && a.username) settings.username = String(a.username);
        else continue;
        const inst = this._track(new BotInstance(settings, this.queue));
        this.bots.set(inst.id, inst);
        n++;
      } catch (e) { pushLog(`Skipped a saved account: ${e.message}`, 'warn'); }
    }
    if (n) {
      pushLog(`Loaded ${n} saved account${n === 1 ? '' : 's'}${store.encrypted ? ' (encrypted file)' : ''}. Press Start to connect.`);
      if (config.autoStartSaved) setImmediate(() => this.startAll({}));
    }
  }

  get logs() { return sharedLogs; }

  _get(id) {
    const inst = this.bots.get(id);
    if (!inst) throw new Error('Bot not found.');
    return inst;
  }

  /** Microsoft-login bot: added and started right away (as before). */
  startMicrosoft(settings) {
    // Same account added twice: reuse the existing entry instead of duplicating it
    const name = String(settings.username || '').toLowerCase();
    for (const b of this.bots.values()) {
      if (!b.settings.token && String(b.settings.username || '').toLowerCase() === name) {
        b.start({ host: settings.host, port: settings.port });
        return b.id;
      }
    }
    const inst = this._track(new BotInstance(settings, this.queue));
    this.bots.set(inst.id, inst);
    this.persist();
    inst.start();
    return inst.id;
  }

  /** Stage a token as an idle bot. Returns null if that token is already added. */
  addToken(token, { host, port } = {}) {
    const hash = createHash('sha256').update(token).digest('hex');
    for (const b of this.bots.values()) if (b.tokenHash === hash) return null;
    const inst = this._track(new BotInstance({ token, host, port }, this.queue));
    this.bots.set(inst.id, inst);
    inst.log('Token added and saved (idle). Press Start.');
    this.persist();
    return inst.id;
  }

  /** Legacy: add + start immediately. */
  startToken(settings) {
    const id = this.addToken(settings.token, settings);
    if (id) this.bots.get(id).start();
    return id;
  }

  startBot(id, overrides) { return this._get(id).start(overrides); }

  /** Start every idle/offline bot, in list order; the queue connects them one by one. */
  startAll(overrides) {
    let n = 0;
    for (const b of this.bots.values()) {
      try { if (b.start(overrides)) n++; } catch (e) { b.log(e.message, 'error'); }
    }
    return n;
  }

  /** Interrupt a connection attempt or disconnect a running bot. Token is kept. */
  stopBot(id) {
    const inst = this.bots.get(id);
    if (!inst) return false;
    inst.halt();
    return true;
  }

  /** Stop and delete the bot and its token entirely. */
  removeBot(id) {
    const inst = this.bots.get(id);
    if (!inst) return false;
    inst.destroy();
    this.bots.delete(id);
    this.persist();
    return true;
  }

  removeAll() {
    const n = this.bots.size;
    for (const id of [...this.bots.keys()]) this.removeBot(id);
    return n;
  }

  // Legacy: stop the first (oldest) bot — keeps /api/stop working
  stopFirst() {
    const first = [...this.bots.values()][0];
    if (first) this.stopBot(first.id);
  }

  allBots() {
    return [...this.bots.values()].map(b => b.statusRow());
  }

  _targets(id) {
    const targets = id === 'all' ? [...this.bots.values()] : [this.bots.get(id)].filter(Boolean);
    if (!targets.length) throw new Error('No matching bot found.');
    return targets;
  }

  /**
   * Send a chat message or command to one or all bots.
   * Text starting with "." is a dashboard command (see commands.js) and is NOT sent to the server;
   * "..text" sends ".text" as chat.
   * @returns {Promise<{ sent: number, errors: string[], output: string[] }>}
   */
  async chat(id, message) {
    if (message.startsWith('.') && !message.startsWith('..')) return this.runCommand(id, message);
    if (message.startsWith('..')) message = message.slice(1);
    const targets = this._targets(id);

    let sent = 0;
    const errors = [];

    for (const inst of targets) {
      if (!inst.bot || inst.state !== 'online') {
        if (id !== 'all') errors.push(`${inst.bot?.username || inst.label} is not online.`);
        continue;
      }
      try {
        inst.bot.chat(message);  // mineflayer sends a leading / as a command
        inst.log(`→ ${message}`, 'info', 'send');
        sent++;
      } catch (err) {
        errors.push(`${inst.bot?.username || inst.label}: ${err.message}`);
        inst.log(`Send error: ${err.message}`, 'error');
      }
    }
    if (id === 'all' && sent === 0) errors.push('No bots are online.');

    return { sent, errors, output: [] };
  }

  /** Run a dot command on one bot or on all of them. */
  async runCommand(id, line) {
    const { name, args, raw } = commands.parse(line);
    if (!name) return { sent: 0, errors: ['Type .help to see the commands.'], output: [] };
    const cmd = commands.lookup(name);
    if (!cmd) return { sent: 0, errors: [`Unknown command ".${name}". Type .help.`], output: [] };
    if (cmd.name === 'help') return { sent: 0, errors: [], output: [commands.helpText(args[0])] };

    const targets = this._targets(id);
    const many = id === 'all';
    let sent = 0;
    const errors = [];
    const output = [];
    for (const inst of targets) {
      const who = inst.resolvedName || inst.bot?.username || inst.label;
      try {
        const out = await commands.runOn(inst, cmd, args, raw);
        sent++;
        if (out) output.push(many ? `[${who}] ${out}` : out);
        inst.log(`.${name}${args.length ? ' ' + args.join(' ') : ''}`, 'info', 'send');
      } catch (err) {
        // With "all", bots that simply aren't online are skipped quietly
        if (many && err.message === 'not online') continue;
        errors.push(many ? `[${who}] ${err.message}` : (err.message === 'not online' ? `${who} is not online.` : err.message));
      }
    }
    if (many && sent === 0 && !errors.length) errors.push('No bots are online.');
    return { sent, errors, output };
  }

  /**
   * Fast control actions used by the dashboard's control pad (no log spam).
   * actions: press/release {control} · toggle {control} · turn {deg, pitch} · stop · respawn · autorespawn {value}
   */
  async control(id, body) {
    const action = String(body.action || '');
    const online = this._targets(id).filter((b) => b.state === 'online' && b.bot);
    const isAuto = action === 'autorespawn';
    const targets = isAuto ? this._targets(id) : online;
    if (!targets.length) throw new Error(id === 'all' ? 'No bots are online.' : 'That bot is not online.');
    const errors = [];
    let done = 0;
    for (const b of targets) {
      try {
        if (action === 'press') b.setControl(String(body.control), true);
        else if (action === 'release') b.setControl(String(body.control), false);
        else if (action === 'toggle') b.setControl(String(body.control), !b.bot.controlState?.[String(body.control)]);
        else if (action === 'turn') await b.turn(Number(body.deg) || 0, Number(body.pitch) || 0);
        else if (action === 'stop') { b.releaseAll(); b.stopPath(); }
        else if (action === 'respawn') b.respawn();
        else if (action === 'autorespawn') b.setAutoRespawn(!!body.value);
        else throw new Error(`Unknown action "${action}".`);
        done++;
      } catch (e) {
        if (id === 'all' && (action === 'respawn') && /alive/.test(e.message)) continue;   // "all": skip living bots
        errors.push(`${b.resolvedName || b.label}: ${e.message}`);
      }
    }
    return { done, errors };
  }

  // ── GUI control ──
  /** Two bots "share a GUI" when both have the same window open (title + size), or both have none. */
  _guiSig(inst) {
    const w = inst.windowSnapshot();
    return w ? `${w.title}|${w.size}` : (inst.state === 'online' ? 'none' : null);
  }

  /** The GUI a bot has open + its inventory, plus how many OTHER online bots match its GUI. */
  guiOverview(id) {
    const inst = this._get(id);
    const win = inst.windowSnapshot();
    const inventory = inst.inventorySnapshot();
    let others = 0;
    const sig = this._guiSig(inst);
    if (sig) {
      for (const b of this.bots.values()) {
        if (b !== inst && this._guiSig(b) === sig) others++;
      }
    }
    return { window: win, inventory, others, autoClicks: inst.autoClickList() };
  }

  /** Bots to act on: just `id`, or every bot whose GUI matches `refId`'s (never a different menu). */
  _guiTargets(id, refId) {
    if (id !== 'all') return { targets: [this._get(id)], skipped: 0 };
    const sig = this._guiSig(this._get(refId));
    if (!sig) throw new Error('The bot you are viewing is not online.');
    const targets = [];
    let skipped = 0;
    for (const b of this.bots.values()) { if (this._guiSig(b) === sig) targets.push(b); else skipped++; }
    return { targets, skipped };
  }

  async _guiEach(id, refId, fn) {
    const errors = [];
    let done = 0;
    const { targets, skipped } = this._guiTargets(id, refId);
    for (let i = 0; i < targets.length; i++) {
      const b = targets[i];
      try { await fn(b); done++; } catch (e) { errors.push(`${b.resolvedName || b.label}: ${e.message}`); }
      if (config.clickGapMs && i < targets.length - 1) await sleep(config.clickGapMs);
    }
    return { done, skipped, errors };
  }

  /**
   * Click a slot on one bot, or on every bot that has the SAME GUI open as `refId`
   * (same title and size, or no GUI at all for inventory clicks). Others are skipped.
   */
  async guiClick({ id, refId, slot, button, mode }) {
    const r = await this._guiEach(id, refId, (b) => b.clickSlot(slot, button, mode));
    return { clicked: r.done, skipped: r.skipped, errors: r.errors };
  }

  /** Start an auto-click on one bot, or on every bot that matches `refId`'s GUI. */
  async guiAutoClick({ id, refId, slot, everyMs, button, mode }) {
    const r = await this._guiEach(id, refId, async (b) => {
      if (b.state !== 'online') throw new Error('not online');
      b.addAutoClick({ slot, everyMs, button, mode });
    });
    return { started: r.done, skipped: r.skipped, errors: r.errors };
  }

  /** Stop one auto-click (acId) or all of them ('all') on one bot, or on every bot. */
  guiAutoClickStop(id, acId = 'all') {
    const targets = id === 'all' ? [...this.bots.values()] : [this._get(id)];
    let stopped = 0;
    for (const b of targets) stopped += b.removeAutoClick(acId);
    return stopped;
  }

  /** Drag an item from one slot to another (inventory <-> container), on one or all matching bots. */
  async guiMove({ id, refId, from, to }) {
    const r = await this._guiEach(id, refId, (b) => b.moveItem(from, to));
    return { moved: r.done, skipped: r.skipped, errors: r.errors };
  }

  /** Close the GUI on one bot, or on every bot that has one open. */
  guiClose(id) {
    const targets = id === 'all' ? [...this.bots.values()] : [this._get(id)];
    let closed = 0;
    for (const b of targets) { try { if (b.closeGui()) closed++; } catch {} }
    return closed;
  }

  // Legacy status shape (used by the old header dot)
  status() {
    const all = this.allBots();
    const online = all.find(b => b.state === 'online');
    const busy = all.some(b => b.state === 'connecting' || b.state === 'queued');
    return {
      state: online ? 'online' : (busy ? 'connecting' : 'offline'),
      autoReconnect: config.autoReconnect
    };
  }
}

module.exports = new BotManager();
