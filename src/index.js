require('dotenv').config?.();

const express = require('express');
const path = require('node:path');
const config = require('./config');
const manager = require('./bot-manager');

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

// ── Password auth (cookie session, survives restarts) ─────────
const crypto = require('node:crypto');
app.set('trust proxy', 1); // Railway terminates HTTPS in front of us

// Unauthenticated healthcheck so Railway can tell the app is alive
app.get('/health', (_req, res) => res.type('text').send('ok'));

if (config.dashboardPassword) {
  const COOKIE = 'afk_session';
  const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
  const secret = config.dashboardUsername + ':' + config.dashboardPassword + (process.env.SESSION_SECRET || '');
  const sign = (v) => crypto.createHmac('sha256', secret).update(v).digest('hex');
  const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();
  const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

  const makeSession = () => {
    const exp = String(Date.now() + SESSION_MS);
    return `${exp}.${sign(exp)}`;
  };
  const validSession = (v) => {
    if (!v) return false;
    const [exp, sig] = v.split('.');
    if (!exp || !sig || !(Number(exp) > Date.now())) return false;
    return safeEqual(sig, sign(exp));
  };
  const getCookie = (req, name) => {
    for (const part of (req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return '';
  };

  // Basic brute-force limit: 10 attempts / 15 min / IP
  const attempts = new Map();
  const tooMany = (ip) => {
    const now = Date.now();
    const a = attempts.get(ip);
    if (!a || a.reset < now) { attempts.set(ip, { n: 1, reset: now + 15 * 60 * 1000 }); return false; }
    return ++a.n > 10;
  };

  app.get('/login', (_req, res) => {
    res.sendFile(path.join(config.root, 'public', 'login.html'));
  });

  app.post('/api/login', (req, res) => {
    if (tooMany(req.ip)) {
      return res.status(429).json({ ok: false, error: 'Too many attempts. Try again in 15 minutes.' });
    }
    const user = String(req.body?.username || '').trim();
    const pw = String(req.body?.password || '');
    // Check both before deciding so timing doesn't reveal which one was wrong
    const userOk = safeEqual(user.toLowerCase(), config.dashboardUsername.toLowerCase());
    const passOk = safeEqual(pw, config.dashboardPassword);
    if (!(userOk && passOk)) {
      return res.status(401).json({ ok: false, error: 'Wrong username or password.' });
    }
    res.cookie(COOKIE, makeSession(), {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      maxAge: SESSION_MS
    });
    res.json({ ok: true });
  });

  app.post('/api/logout', (_req, res) => {
    res.clearCookie(COOKIE);
    res.json({ ok: true });
  });

  // Protect everything else
  app.use((req, res, next) => {
    if (req.path === '/style.css') return next();
    if (validSession(getCookie(req, COOKIE))) return next();
    if (req.path.startsWith('/api/')) {
      return res.status(401).json({ ok: false, error: 'Not authenticated.' });
    }
    res.redirect('/login');
  });
}

app.use(express.static(path.join(config.root, 'public')));

function validateHost(body) {
  const host = String(body.host || '').trim();
  const port = Number.parseInt(body.port || '25565', 10);
  if (!host || host.length > 253 || /[\s/\\]/.test(host)) {
    throw new Error('Enter a valid Minecraft server hostname or IP address.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be a number from 1 to 65535.');
  }
  return { host, port };
}

// ── Status ────────────────────────────────────────────────────
app.get('/api/status', (_req, res) => {
  res.json({
    status: manager.status(),
    bots: manager.allBots(),
    logs: manager.logs.slice(-300)
  });
});

// Server compatibility diagnostics: DNS, TCP reachability and Minecraft status/version.
// This reports connection requirements; it does not automate or evade server verification.
app.post('/api/diagnostics', async (req, res) => {
  const dns = require('node:dns').promises;
  const net = require('node:net');
  let mcProtocol = null;
  try { mcProtocol = require('minecraft-protocol'); } catch {}
  try {
    const { host, port } = validateHost(req.body || {});
    const result = { host, port, checks: [], detectedVersion: null, protocol: null };
    try {
      const record = await dns.lookup(host);
      result.checks.push({ name: 'DNS', ok: true, detail: `${record.address} (${record.family === 6 ? 'IPv6' : 'IPv4'})` });
    } catch (e) {
      result.checks.push({ name: 'DNS', ok: false, detail: `${e.code || 'ERROR'}: ${e.message}` });
      return res.json({ ok: true, result });
    }
    const tcp = await new Promise((resolve) => {
      const socket = net.connect({ host, port });
      const timer = setTimeout(() => { socket.destroy(); resolve({ ok: false, detail: 'Timed out after 6 seconds' }); }, 6000);
      socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve({ ok: true, detail: 'TCP connection successful' }); });
      socket.once('error', (e) => { clearTimeout(timer); resolve({ ok: false, detail: `${e.code || 'ERROR'}: ${e.message}` }); });
    });
    result.checks.push({ name: 'TCP', ...tcp });
    if (mcProtocol?.ping) {
      try {
        const ping = await Promise.race([mcProtocol.ping({ host, port }), new Promise((_, reject) => setTimeout(() => reject(new Error('Ping timed out after 8 seconds')), 8000))]);
        result.detectedVersion = ping.version?.name || null;
        result.protocol = ping.version?.protocol ?? null;
        result.checks.push({ name: 'Minecraft status', ok: true, detail: `Version ${result.detectedVersion || 'unknown'} · protocol ${result.protocol ?? 'unknown'} · ${ping.players?.online ?? '?'} / ${ping.players?.max ?? '?'} players` });
        result.checks.push({ name: 'Sonar / server verification', ok: null, detail: 'Not assessed by status ping. Complete any server verification normally; this client does not bypass it.' });
      } catch (e) {
        result.checks.push({ name: 'Minecraft status', ok: false, detail: e.message });
      }
    } else {
      result.checks.push({ name: 'Minecraft status', ok: null, detail: 'minecraft-protocol ping support unavailable.' });
    }
    res.json({ ok: true, result });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

// ── Microsoft device-login (single account) ───────────────────
app.post('/api/start', (req, res) => {
  try {
    const { host, port } = validateHost(req.body || {});
    const username = String(req.body.username || '').trim();
    if (!username || username.length > 120) {
      throw new Error('Enter the Microsoft account email used for Minecraft.');
    }
    manager.startMicrosoft({ host, port, username });
    res.status(202).json({ ok: true, message: 'Connecting. If Microsoft asks you to sign in, a code will appear at the top of this page.' });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

// ── Token accounts ────────────────────────────────────────────
// Add tokens as idle bots (nothing connects until Start is pressed).
app.post('/api/add-token', (req, res) => {
  try {
    const list = Array.isArray(req.body?.tokens) ? req.body.tokens : [req.body?.token];
    if (list.length > 200) throw new Error('Too many tokens at once (max 200).');
    let added = 0, duplicates = 0, invalid = 0;
    for (const raw of list) {
      const token = String(raw || '').trim();
      if (token.length < 10 || token.length > 4096) { invalid++; continue; }
      if (manager.addToken(token)) added++; else duplicates++;
    }
    res.json({ ok: true, added, duplicates, invalid });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

// Start one bot. host/port are optional if the bot already has them.
app.post('/api/start-bot', (req, res) => {
  try {
    const id = String(req.body?.id || '').trim();
    const overrides = req.body?.host ? validateHost(req.body) : {};
    const started = manager.startBot(id, overrides);
    res.status(202).json({ ok: true, message: started ? 'Queued to connect.' : 'Already running.' });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

// Start every idle/offline bot; they connect one at a time, in list order.
app.post('/api/start-all', (req, res) => {
  try {
    const overrides = req.body?.host ? validateHost(req.body) : {};
    const started = manager.startAll(overrides);
    res.status(202).json({ ok: true, started });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

// Interrupt a connection attempt (queued / connecting / waiting to retry)
app.post('/api/interrupt', (req, res) => {
  const ok = manager.stopBot(String(req.body?.id || '').trim());
  res.json({ ok, error: ok ? undefined : 'Bot not found.' });
});

// Disconnect a running bot (keeps the token so it can be started again)
app.post('/api/stop-bot', (req, res) => {
  const ok = manager.stopBot(String(req.body?.id || '').trim());
  res.json({ ok, error: ok ? undefined : 'Bot not found.' });
});

// Remove a bot: disconnect it and delete its token entirely
app.post('/api/remove-bot', (req, res) => {
  const ok = manager.removeBot(String(req.body?.id || '').trim());
  res.json({ ok, error: ok ? undefined : 'Bot not found.' });
});

app.post('/api/remove-all', (_req, res) => {
  res.json({ ok: true, removed: manager.removeAll() });
});

// Legacy: add + start a token immediately
app.post('/api/start-token', (req, res) => {
  try {
    const { host, port } = validateHost(req.body || {});
    const token = String(req.body.token || '').trim();
    if (token.length < 10) throw new Error('Token too short.');
    if (token.length > 4096) throw new Error('Token too long.');
    const id = manager.startToken({ host, port, token });
    res.status(202).json({ ok: true, message: id ? 'Queued to connect.' : 'Token already added.' });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

// ── Console: send chat / command ─────────────────────────────
app.post('/api/chat', async (req, res) => {
  try {
    const id = String(req.body?.id || 'all').trim();
    const message = String(req.body?.message || '').trim();
    if (!message) throw new Error('Message is empty.');
    if (message.length > 256) throw new Error('Message too long (max 256 chars).');
    const result = await manager.chat(id, message);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

// ── Control pad: movement, looking, respawn ──────────────────
app.post('/api/control', async (req, res) => {
  try {
    const id = String(req.body?.id || 'all').trim();
    res.json({ ok: true, ...(await manager.control(id, req.body || {})) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

// ── Game GUI (container windows) ─────────────────────────────
app.get('/api/window', (req, res) => {
  try {
    res.json({ ok: true, ...manager.guiOverview(String(req.query.id || '')) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post('/api/window/click', async (req, res) => {
  try {
    const id = String(req.body?.id || '').trim();
    const refId = String(req.body?.ref || id).trim();
    const slot = Number(req.body?.slot);
    const button = Number(req.body?.button ?? 0);
    const mode = Number(req.body?.mode ?? 0);
    if (!Number.isInteger(slot) || slot < 0 || slot > 255) throw new Error('Invalid slot.');
    if (![0, 1].includes(button)) throw new Error('Invalid mouse button.');
    if (![0, 1].includes(mode)) throw new Error('Invalid click mode.');
    res.json({ ok: true, ...(await manager.guiClick({ id, refId, slot, button, mode })) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post('/api/window/autoclick', async (req, res) => {
  try {
    const id = String(req.body?.id || '').trim();
    const refId = String(req.body?.ref || id).trim();
    const slot = Number(req.body?.slot);
    const everyMs = Math.round(Number(req.body?.everyMs));
    const button = Number(req.body?.button ?? 0);
    const mode = Number(req.body?.mode ?? 0);
    if (!Number.isInteger(slot) || slot < 0 || slot > 255) throw new Error('Invalid slot.');
    if (!Number.isFinite(everyMs)) throw new Error('Invalid interval.');
    if (![0, 1].includes(button)) throw new Error('Invalid mouse button.');
    if (![0, 1].includes(mode)) throw new Error('Invalid click mode.');
    res.json({ ok: true, ...(await manager.guiAutoClick({ id, refId, slot, everyMs, button, mode })) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post('/api/window/autoclick/stop', (req, res) => {
  try {
    const id = String(req.body?.id || '').trim();
    const acId = req.body?.acId == null ? 'all' : req.body.acId;
    res.json({ ok: true, stopped: manager.guiAutoClickStop(id, acId) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post('/api/window/move', async (req, res) => {
  try {
    const id = String(req.body?.id || '').trim();
    const refId = String(req.body?.ref || id).trim();
    const from = Number(req.body?.from);
    const to = Number(req.body?.to);
    for (const n of [from, to]) if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error('Invalid slot.');
    res.json({ ok: true, ...(await manager.guiMove({ id, refId, from, to })) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post('/api/window/close', (req, res) => {
  try {
    res.json({ ok: true, closed: manager.guiClose(String(req.body?.id || '').trim()) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

// ── Legacy stop (stops the oldest bot) ───────────────────────
app.post('/api/stop', (_req, res) => {
  manager.stopFirst();
  res.json({ ok: true });
});

app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
if (!isLoopback && !config.dashboardPassword) {
  console.error('Refusing to start: this server is publicly reachable but DASHBOARD_PASSWORD is not set.');
  console.error('Set DASHBOARD_PASSWORD in your Railway Variables, then redeploy.');
  process.exit(1);
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { try { manager.persistNow(); } catch {} process.exit(0); });
}

app.listen(config.port, config.host, () => {
  console.log(`Mineflayer dashboard: http://${config.host}:${config.port}`);
  if (config.dashboardPassword) {
    console.log(`Login protection: ENABLED (username: ${config.dashboardUsername})`);
  } else {
    console.log('Password protection: DISABLED (set DASHBOARD_PASSWORD to enable)');
  }
});
