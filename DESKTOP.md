# S3 Explorer Desktop

A local-only desktop distribution of **S3 Explorer** powered by Electron, targeting **macOS** and **Windows**. It runs the Express backend and React UI completely locally on `127.0.0.1`, storing your encrypted S3 credentials and SQLite database directly on your machine.

---

## Architecture & Key Improvements

To make S3 Explorer easy to build cross-platform without C++ toolchains or native rebuild headaches, the desktop integration includes the following architectural improvements:

1. **Zero C++ Native Addons**
   - **SQLite (`node:sqlite`):** Replaced `better-sqlite3` with Node.js / Electron built-in `DatabaseSync` (`node:sqlite`), using explicit `BEGIN` / `COMMIT` / `ROLLBACK` transactions and WAL mode (`PRAGMA journal_mode = WAL`).
   - **Password Hashing (`crypto.scrypt`):** Replaced `argon2` with Node.js built-in `crypto.scrypt` (`N=16384`, `r=8`, `p=1`, 64-byte derived key, 16-byte random salt, verified with `crypto.timingSafeEqual`).
   - **Legacy Hash Note:** Databases created by older versions using `$argon2id$...` password hashes cannot be verified by `scrypt`. For existing server databases, re-run initial setup or reset the password when migrating.
   - **Docker Simplification:** Updated `Dockerfile` to `node:22-alpine` and removed `python3`, `make`, `g++`, and `npm rebuild better-sqlite3`.

2. **Desktop-Friendly First-Run Setup**
   - When `DESKTOP_MODE=true`, the embedded server automatically generates and persists a 256-bit `session_secret` in SQLite on first launch.
   - `GET /api/setup/status` returns `autoSessionSecret: true`, so the Setup Wizard only prompts you to create your admin password.

3. **Loopback-Only Embedded Server (`127.0.0.1`)**
   - `apps/server/src/index.ts` exports `startServer()` and skips loading `.env` when `DESKTOP_MODE=true` (`apps/server/src/env.ts`).
   - Electron starts the server bound strictly to `127.0.0.1` on preferred port `41337` (with automatic fallback to an ephemeral port `0` if `41337` is already in use). Using a consistent local origin preserves `localStorage` preferences (such as theme and sidebar state) across app restarts.

4. **Reliable ASAR Dependency Packaging (Two-`package.json` Layout)**
   - `apps/desktop` separates build-time tools (`apps/desktop/package.json`) from runtime server dependencies (`apps/desktop/app/package.json`).
   - `electron-builder` is configured with an explicit `FileSet` for `node_modules` so transitive pure-JS dependencies (such as `archiver-utils` and `side-channel-*`) are never stripped from `app.asar`.

---

## Prerequisites

- **Node.js `>= 22.5.0`** (Node 22 LTS recommended, required for built-in `node:sqlite`)
- **macOS** is required to:
  - Generate `.icns` icons (`sips` and `iconutil` are macOS built-ins)
  - Build the macOS `.dmg` installer
- **Windows** `.exe` (NSIS) installers can be built directly from **macOS** (with `signAndEditExecutable: false`) or natively on **Windows**.

---

## Setup & Local Development

1. **Install all dependencies** from the repository root:

   ```bash
   npm run install:all
   cd apps/desktop/app && npm install --omit=dev
   ```

2. **Run the desktop app in development mode**:

   ```bash
   npm run dev:desktop
   ```

   > **Note:** `apps/desktop/scripts/dev.mjs` builds the client, server, and desktop TypeScript sources, stages them into `apps/desktop/app/dist`, and clears `ELECTRON_RUN_AS_NODE` from the environment before launching Electron (useful when running from IDE terminals that set `ELECTRON_RUN_AS_NODE=1`).

---

## App Icons

- Source image: `icon/s3explorer.png` (recommended: `1024×1024` PNG with ~10% padding for macOS Dock proportions).
- On **macOS**, regenerate `apps/desktop/build/icon.png` (`1024×1024` PNG) and `apps/desktop/build/icon.icns` by running:

  ```bash
  cd apps/desktop && npm run icons
  ```

---

## Building Installers

Run these commands from the repository root:

- **macOS (`.dmg`, Apple Silicon `arm64`):**
  ```bash
  npm run build:desktop:mac
  ```
- **Windows (`.exe` NSIS installer, `x64`):**
  ```bash
  npm run build:desktop:win
  ```
- **Both macOS & Windows:**
  ```bash
  npm run build:desktop:all
  ```

Generated installers are written to `apps/desktop/release/`:
- `S3 Explorer-<version>-arm64.dmg`
- `S3 Explorer Setup <version>.exe`

### Adding Intel Mac (`x64`) Support

In `apps/desktop/package.json`, add `"x64"` under `build.mac.target[0].arch`:

```json
"mac": {
  "target": [
    {
      "target": "dmg",
      "arch": ["arm64", "x64"]
    }
  ]
}
```

### Code Signing & Unsigned Build Notes

The default configuration produces **unsigned** installers so no paid Apple Developer account or Windows code-signing certificate is required:

- **macOS (`identity: null`):** When transferring the `.dmg` to another Mac, macOS Gatekeeper may warn about an unidentified developer. Allow it via **System Settings → Privacy & Security → Open Anyway**, or run:
  ```bash
  xattr -cr "/Applications/S3 Explorer.app"
  ```
- **Windows (`signAndEditExecutable: false`):**
  - Windows Defender SmartScreen may show *"Windows protected your PC"* on first run — click **More info → Run anyway**.
  - Because `signAndEditExecutable` is `false` (allowing cross-builds from macOS without `wine`), the `.exe` keeps the default Electron file icon in Windows Explorer. To embed a custom icon and PE metadata into the `.exe`, set `"signAndEditExecutable": true` in `apps/desktop/package.json` and build on Windows (or on macOS with `wine` installed).

---

## Installation & Local Data Storage

### Installing
- **macOS:** Open `S3 Explorer-<version>-arm64.dmg` and drag **S3 Explorer** to **Applications**.
- **Windows:** Run `S3 Explorer Setup <version>.exe` and follow the installation wizard.

### Where Data Is Stored

All local state is saved inside the OS application data directory (`app.getPath('userData')/data`):

- **macOS:** `~/Library/Application Support/S3 Explorer/data/`
- **Windows:** `%APPDATA%\S3 Explorer\data\`

Contents of `data/`:
- `s3explorer.db` (plus `-wal` / `-shm` while running) — hashed admin password, sessions, `session_secret`, and encrypted S3 connections
- `encryption.key` — AES-256-GCM key used to encrypt/decrypt stored S3 credentials
- `tmp-uploads/` — temporary upload staging directory

### Backup & Password Reset
- **Backup / Migration:** Copy **both** `s3explorer.db` and `encryption.key` together. S3 credentials stored in the database cannot be decrypted without `encryption.key`.
- **Reset Admin Password:** Quit **S3 Explorer** completely and delete the `data/` folder above. On next launch, the app will open the first-run Setup screen.

---

## Security & Public Repository Safety

- **Electron Window Hardening:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, single-instance lock (`app.requestSingleInstanceLock()`), and external links intercepted (`setWindowOpenHandler` / `will-navigate`) to open in the OS browser instead of the app window.
- **Localhost Isolation:** The embedded server only listens on `127.0.0.1` and shuts down cleanly (`server.close()` + `closeDb()`) on app quit.
- **Git Ignore Protection:** `.env`, `.env.local`, `*.db`, `*.db-shm`, `*.db-wal`, `encryption.key`, `apps/server/data/`, `release/`, and `apps/desktop/build/icon.iconset/` are excluded in `.gitignore`. Always verify `git status` before pushing to a public repository so no local databases, keys, or `.env` files are committed.
