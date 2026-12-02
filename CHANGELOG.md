# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Attribution:** This personal desktop project is forked from [subratomandal/s3explorer](https://github.com/subratomandal/s3explorer) (MIT License, Copyright (c) 2026 Subrato Mandal).

## [Unreleased]

## [0.2.0] - 2026-12-02

### Added
- **Collapsible Object Inspector Panel (`InspectorPanel`)**: Single-clicking any file or folder opens a right-side inspector with S3 URI/Key copy, metadata, Content-Type, custom headers, and 1-click actions (Preview/Open, Download, Rename, Delete).
- **Quick Connection Switcher & Breadcrumb S3 Path Copy**: Added a 1-click connection switcher dropdown at the top of the sidebar and a copy `s3://` path button next to full-width header breadcrumbs.
- **Dedicated Object Search Toolbar & Status Bar**: Separated object search (with inline folder/bucket scope toggle) from the sidebar bucket filter, and added a bottom workspace status bar with active connection, item counts, and shortcut hints.
- **Table Keyboard Navigation**: Added `ArrowUp`/`ArrowDown` row navigation, `Enter` open/preview, `Backspace` parent folder, `F2` rename, `Delete`, `Escape`, and `Ctrl/Cmd+A` select all.

### Changed
- **Rebrand to S3 Finder**: Renamed UI labels, Electron desktop metadata (`productName: "S3 Finder"`, `appId: "com.s3finder.desktop"`), installer artifact patterns (`S3-Finder-*`), preload bridge (`s3FinderDesktop`), localStorage keys, SQLite database (`s3finder.db`), Docker container names, and icon source (`icon/s3Finder.png`) to **S3 Finder** (fresh local database without legacy migration).
- **Monozukuri Visual & Ergonomic Refinement**: Aligned sidebar and header heights (`48px`), switched to a neutral slate/indigo developer palette, restored thin scrollbars, unified vector icons and `rounded-md` controls, right-aligned numeric table columns, and removed hover spin/glow gimmicks.
- **Click-to-Inspect & Double-Click-to-Preview**: Suppressed browser right-click context menus globally (outside text inputs) in favor of single-click inspection, double-click open/preview, and the row `...` action menu.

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
