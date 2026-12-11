// Dot commands typed into the dashboard console, e.g.  .walk forward 3   .respawn   .look east
// They are handled locally and never sent to the server as chat.
// Use  .say <text>  (or start with two dots: ..hello) to send a message that begins with a dot.

const HEADINGS = { n: 0, north: 0, e: 90, east: 90, s: 180, south: 180, w: 270, west: 270 };
const DIRS = { forward: 'forward', fwd: 'forward', f: 'forward', back: 'back', backward: 'back', b: 'back', left: 'left', l: 'left', right: 'right', r: 'right' };
const onOff = (v) => (/^(on|true|1|yes)$/i.test(v) ? true : /^(off|false|0|no)$/i.test(v) ? false : null);
const num = (v, name) => {
  const n = Number(v);
  if (v == null || v === '' || !Number.isFinite(n)) throw new Error(`${name} must be a number.`);
  return n;
};
const fmt = (n) => (Math.round(n * 10) / 10).toString();

const COMMANDS = {};
function def(names, usage, desc, opts, fn) {
  const list = [].concat(names);
  const cmd = { name: list[0], usage, desc, online: opts.online !== false, fn };
  for (const n of list) COMMANDS[n] = cmd;
}

// ── General ──────────────────────────────────────────────────
def(['help', 'h', '?'], '.help [command]', 'List commands, or show one.', { online: false }, (inst, args) => helpText(args[0]));

def('say', '.say <text>', 'Send text as chat (even if it starts with / or .).', {}, (inst, args, raw) => {
  const text = raw.replace(/^\s*\S+\s*/, '');
  if (!text) throw new Error('Usage: .say <text>');
  inst.bot.chat(text);
  return `Said: ${text}`;
});

def(['pos', 'where'], '.pos', 'Show position, facing and dimension.', {}, (inst) => {
  const b = inst.bot, p = b.entity.position;
  return `x ${fmt(p.x)}  y ${fmt(p.y)}  z ${fmt(p.z)}  ·  facing ${fmt(headingOf(b.entity.yaw))}° (${compass(b.entity.yaw)}), pitch ${fmt(b.entity.pitch * 180 / Math.PI)}°  ·  ${b.game?.dimension || '?'}`;
});

def(['info', 'status', 'health'], '.info', 'Health, food, held item and state.', {}, (inst) => {
  const b = inst.bot;
  const held = b.heldItem ? `${b.heldItem.displayName || b.heldItem.name} x${b.heldItem.count}` : 'nothing';
  return `${b.username}: health ${fmt(b.health ?? 0)}/20 · food ${fmt(b.food ?? 0)}/20 · ${inst.dead ? 'DEAD' : 'alive'} · holding ${held} · auto-respawn ${inst.autoRespawn ? 'on' : 'off'}`;
});

def('players', '.players', 'List players the bot can see.', {}, (inst) => {
  const names = Object.keys(inst.bot.players || {});
  return names.length ? `${names.length} player(s): ${names.join(', ')}` : 'No players listed.';
});

// ── Connection ───────────────────────────────────────────────
def(['start', 'connect'], '.start', 'Queue this bot to connect (needs a saved server).', { online: false }, (inst) => (inst.start() ? 'Queued to connect.' : 'Already running.'));
def('disconnect', '.disconnect', 'Disconnect (keeps the account saved).', { online: false }, (inst) => { inst.halt(); return 'Disconnected.'; });
def('reconnect', '.reconnect', 'Disconnect and connect again.', { online: false }, (inst) => { inst.halt('Reconnecting'); inst.start(); return 'Reconnecting.'; });

// ── Respawn ──────────────────────────────────────────────────
def('respawn', '.respawn', 'Respawn a dead bot.', {}, (inst) => { inst.respawn(); return 'Respawn requested.'; });
def('autorespawn', '.autorespawn [on|off] [delaySeconds]', 'Respawn automatically after dying. No argument shows the current setting.', {}, (inst, args) => {
  if (args[0] != null) {
    const v = onOff(args[0]);
    if (v == null) throw new Error('Usage: .autorespawn on|off [delaySeconds]');
    inst.setAutoRespawn(v, args[1] != null ? Math.round(num(args[1], 'Delay') * 1000) : undefined);
  }
  return `Auto-respawn is ${inst.autoRespawn ? 'on' : 'off'} (delay ${fmt(inst.respawnDelayMs / 1000)}s).`;
});

// ── Movement ─────────────────────────────────────────────────
def('walk', '.walk <forward|back|left|right> [seconds]', 'Walk in a direction (default 1s; 0 = until .stop).', {}, (inst, args) => walk(inst, args[0], args[1]));
for (const d of ['forward', 'back', 'left', 'right']) {
  def(d, `.${d} [seconds]`, `Walk ${d} (default 1s; 0 = until .stop).`, {}, (inst, args) => walk(inst, d, args[0]));
}
function walk(inst, dirArg, secArg) {
  const dir = DIRS[String(dirArg || '').toLowerCase()];
  if (!dir) throw new Error('Direction must be forward, back, left or right.');
  const sec = secArg == null ? 1 : num(secArg, 'Seconds');
  if (sec < 0 || sec > 300) throw new Error('Seconds must be between 0 and 300.');
  inst.setControl(dir, true, sec === 0 ? 300000 : sec * 1000);
  return sec === 0 ? `Walking ${dir} until .stop.` : `Walking ${dir} for ${fmt(sec)}s.`;
}

def('stop', '.stop', 'Stop all movement (and any .goto / .follow).', {}, (inst) => { inst.releaseAll(); inst.stopPath(); return 'Stopped.'; });

def('jump', '.jump [on|off]', 'Jump once, or hold/release jump.', {}, (inst, args) => {
  const v = args[0] == null ? null : onOff(args[0]);
  if (args[0] != null && v == null) throw new Error('Usage: .jump [on|off]');
  if (v == null) { inst.setControl('jump', true, 300); return 'Jumped.'; }
  inst.setControl('jump', v);
  return `Jump ${v ? 'held' : 'released'}.`;
});
for (const c of ['sneak', 'sprint']) {
  def(c, `.${c} [on|off]`, `Toggle ${c} (or set it on/off).`, {}, (inst, args) => {
    const cur = !!inst.bot.controlState?.[c];
    const v = args[0] == null ? !cur : onOff(args[0]);
    if (v == null) throw new Error(`Usage: .${c} [on|off]`);
    inst.setControl(c, v);
    return `${c[0].toUpperCase() + c.slice(1)} ${v ? 'on' : 'off'}.`;
  });
}

// ── Looking ──────────────────────────────────────────────────
def('look', '.look <n|e|s|w|heading°|up|down|level> [pitch°]', 'Face a compass direction (0°=N, 90°=E, 180°=S, 270°=W) or look up/down.', {}, async (inst, args) => {
  const a = String(args[0] ?? '').toLowerCase();
  if (!a) throw new Error('Usage: .look <north|east|south|west|heading> [pitch]');
  const cur = inst.bot.entity;
  if (a === 'up' || a === 'down' || a === 'level') {
    await inst.look(cur.yaw, (a === 'up' ? 90 : a === 'down' ? -90 : 0) * Math.PI / 180);
    return `Looking ${a}.`;
  }
  const heading = a in HEADINGS ? HEADINGS[a] : num(a, 'Heading');
  const pitch = args[1] != null ? Math.max(-90, Math.min(90, num(args[1], 'Pitch'))) : cur.pitch * 180 / Math.PI;
  await inst.look(-heading * Math.PI / 180, pitch * Math.PI / 180);
  return `Facing ${fmt(((heading % 360) + 360) % 360)}°.`;
});

def('turn', '.turn <degrees> [pitchDelta]', 'Turn right (positive) or left (negative), optionally tilt up (+) / down (-).', {}, async (inst, args) => {
  const d = num(args[0], 'Degrees');
  const dp = args[1] != null ? num(args[1], 'Pitch change') : 0;
  await inst.turn(d, dp);
  return `Turned ${fmt(d)}°.`;
});

def('lookat', '.lookat <x y z | player>', 'Look at a coordinate or a player.', {}, async (inst, args) => {
  const b = inst.bot;
  if (args.length >= 3 && args.slice(0, 3).every((v) => Number.isFinite(Number(v)))) {
    const Vec3 = b.entity.position.constructor;
    await b.lookAt(new Vec3(Number(args[0]), Number(args[1]), Number(args[2])), true);
    return 'Looking at that position.';
  }
  const target = b.players?.[args[0]]?.entity;
  if (!target) throw new Error(args[0] ? `Can't see player "${args[0]}".` : 'Usage: .lookat <x y z | player>');
  await b.lookAt(target.position.offset(0, target.height ?? 1.6, 0), true);
  return `Looking at ${args[0]}.`;
});

// ── Pathfinding (needs the optional mineflayer-pathfinder package) ──
def('goto', '.goto <x y z>', 'Walk to a coordinate.', {}, (inst, args) => {
  if (args.length < 3) throw new Error('Usage: .goto <x> <y> <z>');
  const [x, y, z] = args.slice(0, 3).map((v, i) => num(v, 'xyz'[i]));
  inst.pathGoto(x, y, z);
  return `Heading to ${fmt(x)} ${fmt(y)} ${fmt(z)}.`;
});
def('follow', '.follow <player>', 'Follow a player until .stop.', {}, (inst, args) => {
  if (!args[0]) throw new Error('Usage: .follow <player>');
  inst.pathFollow(args[0]);
  return `Following ${args[0]}.`;
});

// ── Items & interaction ──────────────────────────────────────
def('hotbar', '.hotbar <1-9>', 'Select a hotbar slot.', {}, (inst, args) => {
  const n = Math.round(num(args[0], 'Slot'));
  if (n < 1 || n > 9) throw new Error('Slot must be 1-9.');
  inst.bot.setQuickBarSlot(n - 1);
  return `Selected hotbar slot ${n}.`;
});
def('use', '.use [offhand]', 'Use / right-click the held item.', {}, (inst, args) => {
  inst.bot.activateItem(String(args[0]).toLowerCase() === 'offhand');
  setTimeout(() => { try { inst.bot?.deactivateItem(); } catch {} }, 250);
  return 'Used held item.';
});
def('swing', '.swing', 'Swing the arm.', {}, (inst) => { inst.bot.swingArm('right'); return 'Swung.'; });
def('attack', '.attack [player]', 'Hit the nearest entity within reach (or the named player).', {}, (inst, args) => {
  const b = inst.bot;
  let target;
  if (args[0]) {
    target = b.players?.[args[0]]?.entity;
    if (!target) throw new Error(`Can't see player "${args[0]}".`);
  } else {
    target = b.nearestEntity((e) => e !== b.entity && (e.type === 'player' || e.type === 'mob' || e.type === 'hostile'));
  }
  if (!target) throw new Error('Nothing to attack nearby.');
  const dist = target.position.distanceTo(b.entity.position);
  if (dist > 4) throw new Error(`Target is ${fmt(dist)} blocks away (reach is ~3-4).`);
  b.attack(target);
  return `Attacked ${target.username || target.displayName || target.name || 'entity'}.`;
});
def('drop', '.drop [all]', 'Drop the held item (one, or the whole stack with "all").', {}, async (inst, args) => {
  const item = inst.bot.heldItem;
  if (!item) throw new Error('Nothing in hand.');
  if (String(args[0]).toLowerCase() === 'all') await inst.bot.tossStack(item);
  else await inst.bot.toss(item.type, item.metadata ?? null, 1);
  return `Dropped ${item.displayName || item.name}.`;
});

def(['autoclick', 'ac'], '.autoclick <slot> <every> [right|shift]  ·  .autoclick list  ·  .autoclick stop [slot|all]',
  'Click a slot repeatedly, e.g. ".autoclick 13 30s", ".autoclick 22 1m right", ".autoclick 5 500ms". A plain number means seconds (min 250ms).', {}, (inst, args) => {
  const sub = String(args[0] || '').toLowerCase();
  if (sub === 'list' || !sub) {
    const list = inst.autoClickList();
    if (!list.length) return 'No auto-clicks running. Usage: .autoclick <slot> <every> [right|shift]';
    return list.map((a) => `#${a.id} slot ${a.slot} (${a.mode === 1 ? 'shift' : a.button === 1 ? 'right' : 'left'}) every ${a.everyMs} ms · ${a.runs} clicks${a.error ? ` · last error: ${a.error}` : ''}`).join('\n');
  }
  if (sub === 'stop') {
    const which = args[1] == null || String(args[1]).toLowerCase() === 'all' ? 'all' : null;
    if (which) return `Stopped ${inst.removeAutoClick('all')} auto-click(s).`;
    const slot = Math.round(num(args[1], 'Slot'));
    let n = 0;
    for (const a of inst.autoClickList()) if (a.slot === slot) n += inst.removeAutoClick(a.id);
    return n ? `Stopped ${n} auto-click(s) on slot ${slot}.` : `No auto-click on slot ${slot}.`;
  }
  const slot = Math.round(num(sub, 'Slot'));
  const everyMs = parseDuration(args[1]);
  const flag = String(args[2] || '').toLowerCase();
  const mode = flag === 'shift' ? 1 : 0;
  const button = flag === 'right' || flag === 'r' ? 1 : 0;
  inst.addAutoClick({ slot, everyMs, button, mode });
  return `Clicking slot ${slot} (${mode ? 'shift' : button ? 'right' : 'left'}) every ${args[1]}. Stop with .autoclick stop ${slot}`;
});

// ── Helpers ──────────────────────────────────────────────────
/** "500ms", "30s", "2m", "1h" or a bare number of seconds → milliseconds. */
function parseDuration(v) {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|sec|m|min|h)?$/i.exec(String(v ?? '').trim());
  if (!m) throw new Error('Give an interval like 500ms, 30s, 1m or 1h (a plain number means seconds).');
  const unit = (m[2] || 's').toLowerCase();
  const mult = unit === 'ms' ? 1 : unit === 'm' || unit === 'min' ? 60000 : unit === 'h' ? 3600000 : 1000;
  return Math.round(Number(m[1]) * mult);
}
function headingOf(yaw) { return (((-yaw * 180 / Math.PI) % 360) + 360) % 360; }
function compass(yaw) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(headingOf(yaw) / 45) % 8];
}

function helpText(which) {
  if (which) {
    const c = COMMANDS[String(which).replace(/^\./, '').toLowerCase()];
    return c ? `${c.usage}: ${c.desc}` : `Unknown command: ${which}`;
  }
  const seen = new Set();
  const lines = ['Dot commands (handled by the dashboard, not sent as chat). Use .say <text> to chat something starting with a dot.'];
  for (const c of Object.values(COMMANDS)) {
    if (seen.has(c)) continue;
    seen.add(c);
    lines.push(`  ${c.usage}  ·  ${c.desc}`);
  }
  return lines.join('\n');
}

/** Split a command line into its name + arguments. */
function parse(line) {
  const raw = String(line).trim().replace(/^\./, '');
  const parts = raw.split(/\s+/).filter(Boolean);
  return { name: (parts[0] || '').toLowerCase(), args: parts.slice(1), raw };
}

function lookup(name) { return COMMANDS[name] || null; }

/** Run a parsed command on one bot. Resolves to the output text; throws on user errors. */
async function runOn(inst, cmd, args, raw) {
  if (cmd.online && (!inst.bot || inst.state !== 'online')) throw new Error('not online');
  const out = await cmd.fn(inst, args, raw);
  return out == null ? '' : String(out);
}

module.exports = { parse, lookup, runOn, helpText };
