const path = require('node:path');

const root = path.resolve(__dirname, '..');

function bool(value, fallback) {
  if (value == null || value === '') return fallback;
  return String(value).toLowerCase() === 'true';
}

module.exports = {
  root,
  host: process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1'),
  port: Number.parseInt(process.env.PORT || '3000', 10),
  profilesFolder: path.join(root, 'data', 'profiles'),
  accountsFile: path.join(root, 'data', 'accounts.json'),
  // Optional passphrase: when set, saved tokens are encrypted at rest (AES-256-GCM).
  accountsKey: process.env.ACCOUNTS_KEY || null,
  // Connect saved accounts automatically on startup (they need a saved server address).
  autoStartSaved: bool(process.env.AUTO_START_SAVED, false),
  // Respawn behaviour. Bots never respawn on their own unless AUTO_RESPAWN=true,
  // but they can always be respawned on demand (.respawn command / dashboard button).
  autoRespawn: bool(process.env.AUTO_RESPAWN, false),
  autoRespawnDelayMs: Math.max(0, Number.parseInt(process.env.AUTO_RESPAWN_DELAY_MS || '1500', 10)),
  defaultVersion: process.env.MC_VERSION || false,
  autoReconnect: bool(process.env.AUTO_RECONNECT, true),
  reconnectDelayMs: Math.max(1000, Number.parseInt(process.env.RECONNECT_DELAY_MS || '8000', 10)),
  connectGapMs: Math.max(0, Number.parseInt(process.env.CONNECT_GAP_MS || '5000', 10)),
  clickGapMs: Math.max(0, Number.parseInt(process.env.CLICK_GAP_MS || '150', 10)),
  connectTimeoutMs: Math.max(5000, Number.parseInt(process.env.CONNECT_TIMEOUT_MS || '60000', 10)),
  physics: bool(process.env.PHYSICS, true),
  knockback: bool(process.env.KNOCKBACK, true),
  dashboardUsername: process.env.DASHBOARD_USERNAME || 'admin',
  dashboardPassword: process.env.DASHBOARD_PASSWORD || null
};
