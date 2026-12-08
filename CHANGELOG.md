# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Attribution:** This personal desktop project is forked from [subratomandal/s3explorer](https://github.com/subratomandal/s3explorer) (MIT License, Copyright (c) 2026 Subrato Mandal).

## [Unreleased]

## [0.2.8] - 2026-12-08

### Added
- **Windows Portable `.zip` Build & Portable Updater Mode**: Added a `zip` distribution target (`S3-Finder-Portable-${version}-win-${arch}.zip`) alongside the existing Windows NSIS installer (`S3-Finder-Setup-${version}.exe`) in `apps/desktop/package.json`, keeping `latest.yml` exclusively for NSIS auto-updates. Added runtime Windows portable detection (`isWindowsPortableInstall`), dedicated `pickWindowsPortableZipAsset` matching, tightened `pickMacZipAsset` filtering to exclude Windows/portable zips, disabled NSIS auto-install hooks in portable mode, and updated `UpdateModal` with a `Portable` badge and `Download Portable .zip` action while preserving `%APPDATA%\S3 Finder\data`.

## [0.2.7] - 2026-12-04

### Added
- **Encrypted Connection Export & Import (`.s3finder`)**: Added encrypted connection backup/sharing (`scrypt` `N=32768, r=8, p=1` + `AES-256-GCM` with `s3finder-connections:v1` AAD) in `ConnectionManager` and `POST /api/connections/export` & `POST /api/connections/import`. Exporting requires re-verifying the master password (`verifyMasterPassword`, rate-limited, returns `403` without logging out) plus setting a strong file password (8+ chars with lowercase, uppercase, digit, and special character). Importing decrypts `.s3finder` files with the file password, validates fields/URLs, re-encrypts credentials under the recipient's vault DEK atomically inside a SQLite `BEGIN IMMEDIATE` transaction (`runInTransaction`), and supports `skip`, `rename`, or `overwrite` conflict handling.
- **Resilient Batch Upload with Progress & Cancel**: Added sequential client-side batch chunking (up to 20 files or 25 MB per HTTP batch, upfront 500 MB per-file validation) with `UploadProgress` file/batch counters and a `Cancel` button, backed by a bounded server worker pool (`UPLOAD_FILE_CONCURRENCY = 5`, automatically dropping to `1` for large files/batches), `AbortSignal` disconnect propagation with multipart orphan cleanup, per-file partial failure isolation, clean Multer `413`/`400` responses, and `O(N)` duplicate filename conflict resolution (`uniqueName.ts`).
- **Transfer Mutual-Exclusion & Upload-Target Guards**: Added Electron `will-download` IPC tracking (`window.s3FinderDesktop.downloads`) with an active download progress/cancel banner, mutual exclusion between uploads and single-file/ZIP downloads, connection switching/deletion locks during active transfers (`Sidebar`, `ConnectionManager`, `CommandPalette`), and rename/delete protection (`transferGuards.ts`) for the active upload target bucket, target folder, and ancestor folders.

## [0.2.6] - 2026-12-04

### Changed
- **3-Character Minimum Search**: Raised the recursive S3 search minimum query length from 2 to 3 characters across both client (`apps/client/src/App.tsx`) and server (`/search` & `/search/stream` in `apps/server/src/routes/objects.ts`), with an inline `Enter at least 3 characters` hint.
- **Sidebar Resume Update Indicator**: Added `Resume Update (XX%)` label and accent indicator in both expanded and collapsed sidebar views (plus live `Updating… XX%` collapsed tooltip) in `apps/client/src/components/Sidebar.tsx`.

### Fixed
- **Search Input & Button Border Overlap**: Separated the search input and `Search` button with `gap-2` and independent `rounded-md` borders so the button no longer clips or overlaps the focused input border.

## [0.2.5] - 2026-12-03

### Added
- **macOS In-App Auto-Updater (Unsigned Bundle Swap)**: Added resilient in-app download and installation for macOS (`S3-Finder-*-arm64.zip` + `latest-mac.yml` SHA-512 verification) with HTTP `Range` (`206`) resume via `.part` files, 30s stall timeout, 3x exponential-backoff auto-retry, `ditto` extraction, and atomic `.app` bundle swap with rollback and relaunch (falling back cleanly to `.dmg` on read-only mounts).
- **Update Cancel, Resume, & Speed Controls**: Added a `Cancel` download control (`updater:cancel`, using `AbortController` on macOS and `CancellationToken` on Windows/Linux), `Resume Download` / `Retry Download` actions on interrupted transfers, transfer speed (`KB/s` / `MB/s`), and retry/verification status details in `UpdateModal`.

### Changed
- **Silent One-Click Restart on Windows & Linux**: Switched `autoUpdater.quitAndInstall(true, true)` in `apps/desktop/src/updater.ts` so Windows/Linux updates install silently without reopening the NSIS wizard and automatically relaunch the updated app.

### Fixed
- **Updater Concurrency Guards**: Added monotonic `downloadEpoch`, single-flight download locking, and `checkForUpdates()` guards so cancelled downloads, double-clicks, or background update checks cannot race with or overwrite active download state.

## [0.2.4] - 2026-12-03

### Added
- **Desktop Forgot Password Vault Reset**: Added a desktop-only `POST /api/auth/reset-vault` endpoint and `RESET` confirmation flow inside the `LoginPage` Forgot Password card that permanently wipes all local SQLite data (`connections`, `sessions`, `preferences`, `rate_limits`), compacts/truncates the DB, clears any legacy `encryption.key`, and returns the UI directly to initial password setup (`SetupPage`).

## [0.2.3] - 2026-12-03

### Security
- **Master-Password Vault Mode (No Plaintext `encryption.key`)**: Wrapped the 32-byte AES-256-GCM database encryption key (DEK) with a `scrypt`-derived key (`N=32768`, `r=8`, `p=1`) from the login password so the DEK only resides in RAM while unlocked, encrypted connection `endpoint` and `bucket` fields (`enc:v1:`), and automatically migrated and securely wiped legacy `encryption.key` files on first login.
- **Auto-Lock on Sleep, Window Close, Logout, & Quit**: Immediately zeroized the in-memory DEK and cleared SQLite sessions on system sleep (`powerMonitor.on('suspend')`), macOS window close (`window-all-closed`), logout, and app quit, with automatic client state clearing and a sleep-lock notice on the login screen.
- **SQLite & Ephemeral Session Hardening**: Enabled `PRAGMA secure_delete = ON`, tightened `DATA_DIR` (`0o700`) and SQLite file (`0o600`) permissions, switched desktop sessions to an ephemeral per-launch in-memory `session_secret`, and truncated WAL on desktop shutdown.

### Fixed
- **Desktop Startup `ERR_ABORTED (-3)` Race Condition**: Waited for the initial inline splash screen (`data:text/html`) to settle before navigating to the embedded local server URL in `apps/desktop/src/main.ts`, handled splash load rejections safely, and added an automatic retry guard for transient `ERR_ABORTED` (`-3`) navigation aborts.
- **Vault Unlock Concurrency & `VAULT_LOCKED` Propagation**: Added `vaultEpoch` cancellation and serialized `unlockVault()` queueing in `apps/server/src/services/crypto.ts` so locking during an in-flight `scrypt` unlock immediately discards the key, and returned `401 VAULT_LOCKED` across connection and auth routes.

## [0.2.2] - 2026-12-02

### Fixed
- **Unified S3 Finder UI & App Logos**: Replaced legacy `/logo.svg` and `/s3e.png` favicon and UI logos across the sidebar (expanded and collapsed), login page, setup page, and welcome card with `s3Finder.png`, removed `.logo-themed` dark-mode color inversion, and synced desktop app icons (`icon/s3Finder.png`).

## [0.2.1] - 2026-12-02

### Added
- **SSE Progressive Streaming Search (`Prefix Fast-Path` + `Stop` + `Scan more`)**: Replaced blocking search with real-time Server-Sent Events (`/search/stream`) via an attached Search input+button bar scoped to the active breadcrumb path, streaming prefix matches first and recursive S3 pages live into the table with `Stop` and `Scan more`.
- **Loading & Partial-Data Clarity**: Added an indeterminate top activity bar during loads/searches/pagination, table-aligned skeleton rows, dimmed refresh overlay (`Loading…`), and clear `Partial · N+ loaded` indicators so incomplete lists are never mistaken for complete results.
- **Footer Connection Switcher**: Replaced the sidebar footer connection item with an upward-opening connection switcher dropdown.

### Changed
- **Unified Click-to-Inspect & Minimal Bottom Bar**: Standardized item details and actions on single-click `InspectorPanel` and double-click open/preview (removing redundant row `...` overflow menus and modal `FileDetailsModal`), and simplified the bottom bar to show only folder item counts.

## [0.2.0] - 2026-12-02

### Added
- **Collapsible Object Inspector Panel (`InspectorPanel`)**: Single-clicking any file or folder opens a right-side inspector with S3 URI/Key copy, metadata, Content-Type, custom headers, and 1-click actions (Preview/Open, Download, Rename, Delete).
- **Quick Connection Switcher & Breadcrumb S3 Path Copy**: Replaced the single-action sidebar connection button with an upward-opening connection switcher dropdown (including a "Manage connections…" link) and added a copy `s3://` path button next to full-width header breadcrumbs.
- **SSE Progressive Streaming Search (`Prefix Fast-Path` + `Stop` + `Scan more`)**: Replaced blocking search with real-time Server-Sent Events (`/search/stream`) via an attached Search input+button bar scoped to the active breadcrumb path, streaming prefix matches first and recursive S3 pages live into the table with `Stop` and `Scan more`.
- **Table Keyboard Navigation**: Added `ArrowUp`/`ArrowDown` row navigation, `Enter` open/preview, `Backspace` parent folder, `F2` rename, `Delete`, `Escape`, and `Ctrl/Cmd+A` select all.

- **Loading & Partial-Data Clarity**: Added an indeterminate top activity bar during loads/searches/pagination, table-aligned skeleton rows, dimmed refresh overlay (`Loading…`), animated S3 search state with Cancel button, and clear `Partial · N+ loaded` indicators so incomplete lists are never mistaken for complete results.

### Changed
- **Rebrand to S3 Finder**: Renamed UI labels, Electron desktop metadata (`productName: "S3 Finder"`, `appId: "com.s3finder.desktop"`), installer artifact patterns (`S3-Finder-*`), preload bridge (`s3FinderDesktop`), localStorage keys, SQLite database (`s3finder.db`), Docker container names, and icon source (`icon/s3Finder.png`) to **S3 Finder** (fresh local database without legacy migration).
- **Monozukuri Visual & Ergonomic Refinement**: Aligned sidebar and header heights (`48px`), switched to a neutral slate/indigo developer palette, restored thin scrollbars, unified vector icons and `rounded-md` controls, right-aligned numeric table columns, and removed hover spin/glow gimmicks.
- **Click-to-Inspect & Double-Click-to-Preview**: Unified item actions into single-click `InspectorPanel` and double-click open/preview, removing redundant row `...` overflow menus, modal `FileDetailsModal`, and browser right-click context menus.
- **Minimal Bottom Count Bar**: Removed duplicated connection/region text and noisy shortcut hints from the bottom bar, keeping only folder item count and `Partial` status.

### Fixed
- **Auto-Updater Repository Reference**: Updated `electron-builder` publish config and in-app updater (`apps/desktop/src/updater.ts`) to point to `pamungkasandono/s3-finder`.
- **Update Modal Layout**: Fixed awkward version badge wrapping in `UpdateModal` so current/available versions and action buttons align cleanly.
- **Context Menu Viewport Clamping**: Measured actual menu dimensions before positioning and added `Escape` key dismissal.
- **Upload Progress Label**: Displayed the active file name or file count during uploads.

## [0.1.2] - 2026-12-02

### Fixed
- **Auto-Updater Asset Naming**: Set hyphenated, space-free `artifactName` patterns for Windows (`S3-Explorer-Setup-${version}.${ext}`), macOS, and Linux (`S3-Explorer-${version}-${arch}.${ext}`) so GitHub Release asset URLs match `electron-updater` metadata (`latest*.yml`) without 404 errors.

## [0.1.1] - 2026-12-02

### Fixed
- **Windows Startup Flash**: Created the desktop `BrowserWindow` with `show: false` and revealed it on `ready-to-show` so Windows renders the dark loading screen directly without white or black flash frames.

## [0.1.0] - 2026-12-02

### Added
- **Local-Only Electron Desktop App (`apps/desktop`)**: Packaged the React client and Express backend into a standalone Electron desktop application with an embedded loopback server (`127.0.0.1`) and zero native addons.
- **In-App Updater (Full UI)**: Added an update button in the sidebar (between Connections and Logout) with manual update checks, a multi-version skipped changelog viewer, automatic download and install on Windows/Linux (`electron-updater`), and direct `.dmg` download on macOS.
- **Multi-OS GitHub Actions Release Pipeline**: Added `.github/workflows/release.yml` to build and publish macOS (`.dmg`, `.zip`), Windows (`.exe`), and Linux (`.AppImage`) installers with SHA-256 checksums and extracted release notes on tag push.
- **Centralized Release Script (`npm run release`)**: Added `scripts/release.mjs` to validate `CHANGELOG.md`, sync versions across all packages, run builds, commit, and tag releases from a single command.
- **Fork UI & Navigation Enhancements**: Added file details modal with S3 URI copy, folder-scoped search with path context, folder item count (including on-demand count for paginated folders), partial client-side sort indicator with cancellable load-all, copy connection action with server-side credential reuse, and sort direction icons with a type column and full timestamp tooltips.

### Changed
- **Personal Desktop Project Direction**: Reset versioning to `0.1.0` for early-stage desktop development and removed upstream GitHub icon links from the UI.
- **Security Hardening**: Hardened authentication, proxy headers, Content Security Policy (CSP), and dependencies.

### Fixed
- **Virtual Scroll**: Eliminated virtual scroll clipping and blank rows during scrolling.
- **Bucket Validation**: Preserved underscores and dots when creating path-style buckets.
- **PDF Preview**: Fixed blank PDF preview while verifying `%PDF-` magic bytes.
- **S3 Delete Compatibility**: Attached `Content-MD5` header on `DeleteObjectsCommand` for S3-compatible providers.

## [Upstream Base] - subratomandal/s3explorer

Inherited core capabilities from the original [subratomandal/s3explorer](https://github.com/subratomandal/s3explorer) web application:

- **Multi-Provider S3 Support**: Works with AWS S3, Cloudflare R2, Google Cloud Storage, MinIO, DigitalOcean Spaces, Railway Buckets, Garage, Ceph RGW, SeaweedFS, and other S3-compatible APIs.
- **Encrypted Connection Storage**: Stores S3 credentials locally using AES-256-GCM encryption backed by SQLite.
- **Bucket & Object Management**: Create/delete buckets, navigate folders, upload via drag-and-drop with progress tracking, download files or zipped folders, rename/delete objects, and batch operations.
- **File Previews & Productivity**: Built-in preview modal for images, text/code, PDF, audio, and video; command palette; context menus; dark and light themes.
- **Self-Hosted Web & Container Deployment**: Express + React architecture with Docker and Railway deployment support.
