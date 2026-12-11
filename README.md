# Mineflayer AFK Client

A small **local-only web dashboard** for a Mineflayer Minecraft Java client.

## Requirements

- Node.js 18.17 or newer
- A Minecraft Java Edition account
- Permission to use automated clients on the server you connect to

## Install and run

```bash
npm install
cp .env.example .env
npm start
```

Open **http://127.0.0.1:3000** in your browser. Enter the server address, port, and the Microsoft account email, then click **Connect**.

Keep the terminal open. On first sign-in, `prismarine-auth` / Mineflayer may print a Microsoft device-code sign-in URL and code in the terminal. Complete that sign-in with the Microsoft account that owns Minecraft Java Edition.

## Authentication and token handling

- **Microsoft sign-in:** `auth: 'microsoft'` uses the Microsoft/Xbox/Minecraft authentication flow supported by Mineflayer and `prismarine-auth`.
- **Adding an account:** use *Add Microsoft account* in the dashboard. A sign-in code appears at the top of the page; click **Open microsoft.com/link**, enter the code and sign in with that Microsoft account. The login is cached afterwards. On Railway, attach a volume to `data/profiles` or you will need a new code after each redeploy.
- **Reuse of existing tokens:** the `data/profiles/` directory is the authentication cache. On later launches, the library can reuse and refresh cached credentials instead of asking you to sign in again.
- **Raw access-token paste/import is intentionally not implemented.** Minecraft access tokens are short-lived and tied to a larger authentication flow; accepting pasted tokens in a web form is unsafe and is not a reliable supported login method. Do not share tokens, refresh tokens, device codes, or profile-cache files.
- Keep `data/profiles/` private. It contains sensitive authentication data. It is excluded from Git by `.gitignore`.

## Configuration

Edit `.env`:

```env
HOST=127.0.0.1
PORT=3000
MC_VERSION=
AUTO_RECONNECT=true
RECONNECT_DELAY_MS=8000
CONNECT_GAP_MS=5000
CONNECT_TIMEOUT_MS=60000
CLICK_GAP_MS=150
PHYSICS=true
KNOCKBACK=true
AUTO_RESPAWN=false
AUTO_RESPAWN_DELAY_MS=1500
ACCOUNTS_KEY=
AUTO_START_SAVED=false
```

Respawning is **on demand**: a dead bot stays on the death screen until you tell it to respawn (see *Respawning* below). Set `AUTO_RESPAWN=true` to make every bot respawn by itself after `AUTO_RESPAWN_DELAY_MS`.

`PHYSICS` runs Mineflayer's player physics (gravity, collisions, velocity decay). `KNOCKBACK` applies server-sent velocity (hits, damage, pushes) to the bot so it gets knocked back like a normal player. Set either to `false` to turn it off.

Leave `MC_VERSION` empty for protocol auto-detection. If auto-detection fails for a particular server, set it to a compatible version such as `1.21.4`.

The dashboard intentionally binds to `127.0.0.1`. Do not expose it to the public internet: this starter project has no web login or TLS layer.

## What it does

- Connects to a Minecraft Java server
- Displays connection state, username, detected protocol version and uptime
- Shows chat and connection events in the activity log
- Reconnects after unexpected disconnects when enabled
- Disconnects on demand
- **Token accounts:** drop a `.txt` of tokens to add them as idle bots, then press **Start** on each one (or **Start all**)
- **Connection queue:** accounts connect one at a time. Every bot (including auto-reconnects) asks for permission first and waits until the bot ahead of it is logged in, plus `CONNECT_GAP_MS`. If one hasn't logged in after `CONNECT_TIMEOUT_MS`, the next may go ahead
- **Per-bot controls:** *Start*, *Interrupt* (cancel a queued/connecting/retrying bot), *Disconnect* (keeps the token), *Respawn* (when dead), *Remove* (disconnects and deletes the saved account)
- **Bot control, dot commands, respawning and saved accounts:** see the sections below

- **Activity log categories:** *All bots* (default) merges identical lines that several bots log within 4 seconds into one line with a **×N** badge (click it to see which bots); *Per bot* shows everything a single bot logged; *Raw* shows every line unmerged
- **Game GUI control:** the *Game GUI* panel mirrors the chest / server menu a bot has open. Left-click, right-click or Shift+click a slot to click it in-game, and use *Close window* to close it. Set the scope to **All bots** to click the same slot on every bot that has the *same* GUI open (same title and size). Bots with a different or no GUI are skipped, so a click can't land in the wrong menu. Open a menu by typing its command in the Console (e.g. `/menu`). Clicks on all bots are spaced by `CLICK_GAP_MS`
- **Inventory view:** the Game GUI panel also shows the bot's own inventory (27 slots + hotbar), with or without a GUI open. **Drag & drop** items between the container and the inventory (either direction, or within either one); clicking an inventory item quick-moves (Shift+click) it into the open container. With scope **All bots**, drags and clicks apply to every bot showing the same GUI (or no GUI), and are spaced by `CLICK_GAP_MS`. A stack is never left stuck on the cursor
- **Physics & knockback:** bots simulate player physics and take knockback from hits and other server-sent velocity (see `PHYSICS` / `KNOCKBACK`)
- **Pop-ups and sounds:** toast notifications and confirm dialogs for button actions, plus short synthesised sound effects (no audio files). Use the speaker button in the header to mute; the choice is remembered in the browser

It does **not** bypass server AFK rules or evade anti-cheat systems. Movement happens only when you press a control or run a command. Check the server's rules before using a bot.

## Controlling a bot

The **Bot control** panel drives the selected bot (or every online bot at once):

- **W A S D** buttons walk/strafe while held; **Jump** while held; **Sneak** and **Sprint** toggle.
- **↶ ↷** turn 30°, **▲ Up / ▼ Down** tilt the view 20°.
- **Stop** releases every key and cancels pathfinding.
- Tick **Keyboard control** to use the keyboard: `W A S D` walk, `Space` jump, `Shift` sneak, `Ctrl` sprint, arrow keys look.
- Safety net: held movement keys auto-release after 30 s if the release never arrives (closed tab, dropped connection), and everything is released when a bot dies or disconnects.

## Dot commands

Type these in the **Console**. They're handled by the dashboard and never sent to the server as chat. They run on the bot chosen in *Send as* (or all online bots). Type `.help` for the live list.

| Command | What it does |
| --- | --- |
| `.help [cmd]` | List commands / show one |
| `.respawn` | Respawn a dead bot |
| `.autorespawn [on\|off] [secs]` | Turn auto-respawn on/off (with optional delay) |
| `.walk <forward\|back\|left\|right> [secs]` | Walk (default 1 s, `0` = until `.stop`). Also `.forward`, `.back`, `.left`, `.right` |
| `.stop` | Stop moving and cancel `.goto` / `.follow` |
| `.jump [on\|off]` · `.sneak [on\|off]` · `.sprint [on\|off]` | Jump once / toggle sneak or sprint |
| `.look <n\|e\|s\|w\|heading\|up\|down\|level> [pitch]` | Face a direction (0° = N, 90° = E, 180° = S, 270° = W) |
| `.turn <deg> [pitchΔ]` | Turn right (+) / left (−) |
| `.lookat <x y z \| player>` | Look at a position or player |
| `.goto <x y z>` · `.follow <player>` | Pathfind (needs `mineflayer-pathfinder`, installed automatically as an optional dependency) |
| `.hotbar <1-9>` · `.use` · `.swing` · `.attack [player]` · `.drop [all]` | Items and interaction |
| `.pos` · `.info` · `.players` | Position/facing, health/food/state, visible players |
| `.say <text>` | Send chat verbatim (`..text` also sends `.text`) |
| `.start` · `.disconnect` · `.reconnect` | Connection control |

Anything starting with `/` is still sent to the server as a command, and plain text as chat.

## Auto-click (repeat a slot click on a timer)

In the **Game GUI** panel, use the **Auto-click** row: enter a slot number, an interval and a click type, then press **Start**. Hover a slot to see its number. With **All bots** selected it starts on every bot showing the same GUI.

From the console: `.autoclick <slot> <every> [right|shift]`, `.autoclick list`, `.autoclick stop [slot|all]`. Intervals take `ms`, `s`, `m` or `h` (a plain number means seconds), minimum 250 ms. Examples: `.autoclick 13 30s`, `.autoclick 22 1m right`.

Auto-clicks pause while a bot is offline and resume when it reconnects, but they stop when you press Stop/disconnect on the bot or restart the app. Slot numbers refer to whatever window is open at click time, so after a reconnect make sure the same GUI is open again.

## Respawning

A bot only respawns when it's told to. Ways to do that:

- the **`.respawn`** command,
- the **Respawn** button in the Bot control panel, or in a dead bot's row in the Bots table,
- **auto-respawn**: the `.autorespawn on` command, the *Auto-respawn* checkbox (per bot, saved with the account), or `AUTO_RESPAWN=true` as the default for every bot.

Any other respawn request, such as the library's own automatic one, is blocked, so an idle dead bot stays on the death screen. The setting is remembered per account.

## Saved accounts

Every bot you add is saved to `data/accounts.json` (written atomically, file mode `0600`, git-ignored) and comes back after a restart as an idle bot: token accounts, Microsoft accounts, the server address, and per-bot settings like auto-respawn. Set `AUTO_START_SAVED=true` to connect them automatically on startup.

- **Microsoft accounts** are fully persistent: the refresh token lives in `data/profiles/`, so they reconnect without a new sign-in code.
- **Raw access tokens expire** (Minecraft tokens last roughly 24 hours) and can't be refreshed. A saved token is remembered, but once it expires the bot shows *"Token rejected by Mojang"* and you'll need to add a fresh one. Prefer Microsoft accounts for long-term use.
- Set **`ACCOUNTS_KEY`** to encrypt the saved tokens at rest (AES-256-GCM). Keep that passphrase safe: if it's lost or wrong the file is left untouched (never overwritten) and saving is disabled until you fix it.
- **Remove** deletes the account from the saved file too.
- On Railway, attach a volume to `data/` (not just `data/profiles`) so the list survives redeploys.

## Troubleshooting

- **Device sign-in does not appear:** check the terminal, not just the browser.
- **Invalid credentials / account has no profile:** make sure the Microsoft account owns Minecraft Java Edition and finish the full device sign-in.
- **Version/protocol errors:** set `MC_VERSION` in `.env` to the server's supported Java version.
- **Connection refused / timeout:** verify the hostname, port, server status, and network access.
- **Sign-in cache problems:** stop the app and, if needed, remove the contents of `data/profiles/` to sign in again. This logs the account out locally.

## Project layout

```text
mineflayer-afk-client/
├── public/          # Web dashboard
├── src/
│   ├── bot-manager.js
│   ├── commands.js  # dot commands
│   ├── config.js
│   ├── store.js     # saved accounts (optionally encrypted)
│   └── index.js
├── data/profiles/   # Local auth cache (do not share)
├── data/accounts.json  # Saved accounts + tokens (do not share)
├── .env.example
└── package.json
```


## Live 3D view and manual control

The **Live 3D view** panel uses `prismarine-viewer` to render the nearby Minecraft world for each spawned Mineflayer bot. Choose an online bot to open its first-person world view. Select **Take control** to route the dashboard's WASD / Space / Shift / Ctrl controls to that bot and drag over the viewer to look around. Select **Release** to return to read-only viewing.

The viewer uses a separate local HTTP port per bot, starting at `3100` (change the starting port with `VIEWER_PORT_START`). Keep the dashboard and viewer ports on a trusted local machine/network; do not expose the viewer ports directly to the public internet. This is a world renderer for Mineflayer, not a full Minecraft desktop client, so it does not reproduce the game's exact HUD or every client interaction.
