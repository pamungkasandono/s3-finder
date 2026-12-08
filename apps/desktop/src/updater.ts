import { app, ipcMain, shell, type BrowserWindow } from 'electron';
import updaterPkg from 'electron-updater';
import { execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import {
  compareSemver,
  extractChangelogRange,
  isWindowsPortableInstall,
  parseMacManifest,
  parseSemver,
  pickMacDownloadUrl,
  pickMacManifestAsset,
  pickMacZipAsset,
  pickWindowsPortableZipAsset,
  resolveMacAppBundlePath,
  type ChangelogEntry,
  type ReleaseAsset,
  type UpdateState,
} from './updaterUtils.js';
import {
  DownloadCancelledError,
  downloadFileWithResume,
} from './resilientDownload.js';

const execFileAsync = promisify(execFile);
const { autoUpdater, CancellationToken } = updaterPkg;

const GITHUB_REPO = 'pamungkasandono/s3-finder';
const GITHUB_API_LATEST = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const GITHUB_WEB_LATEST = `https://github.com/${GITHUB_REPO}/releases/latest`;
const USER_AGENT = 's3-finder-desktop-updater';

interface GitHubReleasePayload {
  tag_name?: string;
  body?: string;
  html_url?: string;
  assets?: ReleaseAsset[];
}

interface CachedMacRelease {
  version: string;
  tagName: string;
  zipName: string;
  zipUrl: string;
  manifestUrl: string;
}

interface StagedMacUpdate {
  version: string;
  targetAppPath: string;
  extractedAppPath: string;
  extractDir: string;
}

let getWindowFn: () => BrowserWindow | null = () => null;
let initialized = false;
let checkPromise: Promise<UpdateState> | null = null;
let downloadPromise: Promise<UpdateState> | null = null;
let downloadEpoch = 0;
let activeWinEpoch = -1;
let activeMacAbortController: AbortController | null = null;
let activeWinCancelToken: InstanceType<typeof CancellationToken> | null = null;
let cachedMacRelease: CachedMacRelease | null = null;
let stagedMacUpdate: StagedMacUpdate | null = null;
let installing = false;
let cachedPortableMode: boolean | null = null;

function isPortableMode(): boolean {
  if (cachedPortableMode !== null) {
    return cachedPortableMode;
  }
  if (process.platform !== 'win32' || !app.isPackaged) {
    cachedPortableMode = false;
    return false;
  }
  const execDir = path.dirname(process.execPath);
  let dirEntries: string[];
  try {
    dirEntries = fs.readdirSync(execDir);
  } catch {
    const hasDefaultUninstaller = fs.existsSync(path.join(execDir, 'Uninstall S3 Finder.exe'));
    dirEntries = hasDefaultUninstaller ? ['Uninstall S3 Finder.exe'] : [];
  }
  cachedPortableMode = isWindowsPortableInstall({
    platform: process.platform,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    env: process.env,
    dirEntries,
  });
  return cachedPortableMode;
}

function getPendingUpdateDir(): string {
  return path.join(app.getPath('userData'), 'pending-update');
}

function getMacZipPaths(version: string): { zipPath: string; partPath: string } {
  const safeVer = version.replace(/[^a-zA-Z0-9._-]/g, '_');
  const dir = getPendingUpdateDir();
  const zipPath = path.join(dir, `S3-Finder-${safeVer}.zip`);
  return { zipPath, partPath: `${zipPath}.part` };
}

function getWritableMacBundlePath(): string | null {
  if (process.platform !== 'darwin' || !app.isPackaged) {
    return null;
  }
  const bundlePath = resolveMacAppBundlePath(process.execPath);
  if (!bundlePath) {
    return null;
  }
  try {
    fs.accessSync(path.dirname(bundlePath), fs.constants.W_OK | fs.constants.X_OK);
    fs.accessSync(bundlePath, fs.constants.W_OK);
    return bundlePath;
  } catch {
    return null;
  }
}

const canAutoInstall = (): boolean => {
  if (!app.isPackaged || isPortableMode()) return false;
  if (process.platform !== 'darwin') return true;
  if (!getWritableMacBundlePath()) return false;
  if (cachedMacRelease) {
    return Boolean(cachedMacRelease.zipUrl && cachedMacRelease.manifestUrl);
  }
  return true;
};

let state: UpdateState = {
  status: 'idle',
  currentVersion: app.getVersion(),
  changelog: [],
  canAutoInstall: canAutoInstall(),
  isPortable: isPortableMode(),
};

function setState(patch: Partial<UpdateState>): UpdateState {
  state = {
    ...state,
    ...patch,
    currentVersion: app.getVersion(),
    canAutoInstall: canAutoInstall(),
    isPortable: isPortableMode(),
  };
  const win = getWindowFn();
  if (win && !win.isDestroyed()) {
    win.webContents.send('updater:state-changed', state);
  }
  return state;
}

function cleanupPendingUpdateDir(opts: { keepPartForVersion?: string } = {}): void {
  const dir = getPendingUpdateDir();
  if (!fs.existsSync(dir)) return;
  const keepPartName = opts.keepPartForVersion
    ? path.basename(getMacZipPaths(opts.keepPartForVersion).partPath)
    : null;

  try {
    for (const entry of fs.readdirSync(dir)) {
      if (keepPartName && entry === keepPartName) {
        continue;
      }
      fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup
  }
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 15000): Promise<GitHubReleasePayload> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`GitHub API returned ${res.status}`);
    }
    return (await res.json()) as GitHubReleasePayload;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(
  url: string,
  timeoutMs = 12000,
  signal?: AbortSignal
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();

  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      throw new DownloadCancelledError();
    }
    signal.addEventListener('abort', onParentAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
  } catch (err) {
    if (signal?.aborted) {
      throw new DownloadCancelledError();
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

async function fetchLatestRelease(): Promise<{
  tagName: string;
  body: string;
  htmlUrl: string;
  assets: ReleaseAsset[];
}> {
  try {
    const payload = await fetchJsonWithTimeout(GITHUB_API_LATEST);
    const tagName = payload.tag_name?.trim();
    if (!tagName) {
      throw new Error('Release tag_name is empty');
    }
    return {
      tagName,
      body: payload.body ?? '',
      htmlUrl: payload.html_url || `${GITHUB_WEB_LATEST}`,
      assets: Array.isArray(payload.assets) ? payload.assets : [],
    };
  } catch (apiErr) {
    // Fallback to GitHub web redirect if API is rate-limited
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(GITHUB_WEB_LATEST, {
        headers: { 'User-Agent': USER_AGENT },
        redirect: 'follow',
        signal: controller.signal,
      });
      const marker = '/releases/tag/';
      const idx = res.url.indexOf(marker);
      if (idx === -1) {
        throw apiErr;
      }
      const tagName = decodeURIComponent(res.url.slice(idx + marker.length)).trim();
      if (!tagName) throw apiErr;
      return {
        tagName,
        body: '',
        htmlUrl: res.url,
        assets: [],
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

async function resolveChangelog(
  tagName: string,
  currentVersion: string,
  latestVersion: string,
  fallbackBody: string,
): Promise<ChangelogEntry[]> {
  try {
    const rawUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/${encodeURIComponent(tagName)}/CHANGELOG.md`;
    const md = await fetchTextWithTimeout(rawUrl);
    const entries = extractChangelogRange(md, currentVersion, latestVersion);
    if (entries.length > 0) return entries;
  } catch {
    // Fall back to GitHub Release body below
  }

  const trimmed = fallbackBody.trim();
  if (trimmed) {
    return [{ version: latestVersion, body: trimmed }];
  }
  return [];
}

export async function checkForUpdates(silent = false): Promise<UpdateState> {
  if (state.status === 'downloading') {
    return state;
  }
  if (silent && state.status === 'downloaded') {
    return state;
  }
  if (checkPromise) return checkPromise;

  checkPromise = (async () => {
    setState({
      status: 'checking',
      error: undefined,
      statusDetail: undefined,
    });
    try {
      const release = await fetchLatestRelease();
      const currentVerStr = app.getVersion();
      const currentParsed = parseSemver(currentVerStr);
      const latestParsed = parseSemver(release.tagName);

      if (!currentParsed || !latestParsed) {
        throw new Error(`Invalid version comparison (${currentVerStr} vs ${release.tagName})`);
      }

      const latestVersion = release.tagName.replace(/^v/, '');
      const cmp = compareSemver(latestParsed, currentParsed);
      const checkedAt = new Date().toISOString();

      if (cmp <= 0) {
        cachedMacRelease = null;
        stagedMacUpdate = null;
        cleanupPendingUpdateDir();
        return setState({
          status: 'up-to-date',
          latestVersion,
          releaseUrl: release.htmlUrl,
          downloadUrl: undefined,
          changelog: [],
          progress: undefined,
          canResume: false,
          statusDetail: undefined,
          checkedAt,
        });
      }

      const changelog = await resolveChangelog(release.tagName, currentVerStr, latestVersion, release.body);
      let downloadUrl = release.htmlUrl;

      if (process.platform === 'darwin') {
        const zipAsset = pickMacZipAsset(release.assets, process.arch);
        const manifestAsset = pickMacManifestAsset(release.assets);
        cachedMacRelease =
          zipAsset && manifestAsset
            ? {
                version: latestVersion,
                tagName: release.tagName,
                zipName: zipAsset.name,
                zipUrl: zipAsset.browser_download_url,
                manifestUrl: manifestAsset.browser_download_url,
              }
            : {
                version: latestVersion,
                tagName: release.tagName,
                zipName: '',
                zipUrl: '',
                manifestUrl: '',
              };
        downloadUrl = pickMacDownloadUrl(release.assets) || release.htmlUrl;
        cleanupPendingUpdateDir({ keepPartForVersion: latestVersion });
      } else if (isPortableMode()) {
        downloadUrl = pickWindowsPortableZipAsset(release.assets, process.arch)?.browser_download_url || release.htmlUrl;
      }

      if (canAutoInstall() && process.platform !== 'darwin') {
        // Prime electron-updater metadata in background so downloadUpdate() is ready immediately
        autoUpdater.checkForUpdates().catch(() => {});
      }

      const { partPath } = getMacZipPaths(latestVersion);
      const hasPart =
        process.platform === 'darwin' &&
        fs.existsSync(partPath) &&
        fs.statSync(partPath).size > 0;

      return setState({
        status: 'available',
        latestVersion,
        releaseUrl: release.htmlUrl,
        downloadUrl,
        changelog,
        progress: undefined,
        canResume: hasPart,
        statusDetail: undefined,
        checkedAt,
      });
    } catch (err) {
      if (silent) {
        return setState({ status: 'idle', error: undefined, statusDetail: undefined });
      }
      return setState({
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
        statusDetail: undefined,
        checkedAt: new Date().toISOString(),
      });
    } finally {
      checkPromise = null;
    }
  })();

  return checkPromise;
}

function findExtractedAppBundle(extractDir: string): string | null {
  if (!fs.existsSync(extractDir)) return null;
  const entries = fs.readdirSync(extractDir, { withFileTypes: true });
  const appDirs = entries
    .filter((e) => e.isDirectory() && e.name.endsWith('.app'))
    .map((e) => path.join(extractDir, e.name));

  if (appDirs.length === 0) return null;
  const preferred = appDirs.find((p) => path.basename(p) === 'S3 Finder.app') ?? appDirs[0];
  if (!fs.existsSync(path.join(preferred, 'Contents', 'Info.plist'))) {
    return null;
  }
  return preferred;
}

async function runMacDownload(myEpoch: number): Promise<UpdateState> {
  if (!cachedMacRelease?.zipUrl || !cachedMacRelease?.manifestUrl) {
    await checkForUpdates(false);
  }
  if (myEpoch !== downloadEpoch) {
    return state;
  }

  const targetRelease = cachedMacRelease;
  const targetAppPath = getWritableMacBundlePath();
  if (!targetRelease?.zipUrl || !targetRelease?.manifestUrl || !targetAppPath) {
    const fallbackUrl = state.downloadUrl || state.releaseUrl || GITHUB_WEB_LATEST;
    await shell.openExternal(fallbackUrl);
    return state;
  }

  const controller = new AbortController();
  activeMacAbortController = controller;

  const { zipPath, partPath } = getMacZipPaths(targetRelease.version);
  const existingPartBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;

  setState({
    status: 'downloading',
    error: undefined,
    canResume: existingPartBytes > 0,
    statusDetail: 'Fetching update checksum manifest…',
    progress: {
      percent: 0,
      transferred: existingPartBytes,
      total: 0,
      bytesPerSecond: 0,
    },
  });

  const extractDir = path.join(getPendingUpdateDir(), `extract-${targetRelease.version}-${Date.now()}`);

  try {
    const manifestYaml = await fetchTextWithTimeout(targetRelease.manifestUrl, 15000, controller.signal);
    if (myEpoch !== downloadEpoch) return state;

    const manifestEntry = parseMacManifest(manifestYaml, targetRelease.zipName);
    if (!manifestEntry) {
      throw new Error(`Could not find SHA-512 checksum for ${targetRelease.zipName} in latest-mac.yml`);
    }

    if (existingPartBytes > 0 && manifestEntry.size) {
      setState({
        progress: {
          percent: Math.min(99, Math.round((existingPartBytes / manifestEntry.size) * 100)),
          transferred: existingPartBytes,
          total: manifestEntry.size,
          bytesPerSecond: 0,
        },
      });
    }

    await downloadFileWithResume({
      url: targetRelease.zipUrl,
      destPath: zipPath,
      partPath,
      expectedSha512Base64: manifestEntry.sha512,
      expectedSize: manifestEntry.size,
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal,
      onProgress: (progress) => {
        if (myEpoch !== downloadEpoch) return;
        setState({ status: 'downloading', progress });
      },
      onStatusDetail: (detail) => {
        if (myEpoch !== downloadEpoch) return;
        setState({ statusDetail: detail });
      },
    });

    if (myEpoch !== downloadEpoch || controller.signal.aborted) {
      return state;
    }

    setState({ statusDetail: 'Extracting application bundle…' });
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });

    await execFileAsync('ditto', ['-xk', zipPath, extractDir], {
      signal: controller.signal,
    });

    if (myEpoch !== downloadEpoch || controller.signal.aborted) {
      fs.rmSync(extractDir, { recursive: true, force: true });
      return state;
    }

    const extractedAppPath = findExtractedAppBundle(extractDir);
    if (!extractedAppPath) {
      throw new Error('Extracted update archive did not contain a valid macOS .app bundle');
    }

    await execFileAsync('xattr', ['-dr', 'com.apple.quarantine', extractedAppPath]).catch(() => {});

    if (myEpoch !== downloadEpoch || controller.signal.aborted) {
      fs.rmSync(extractDir, { recursive: true, force: true });
      return state;
    }

    fs.rmSync(zipPath, { force: true });
    stagedMacUpdate = {
      version: targetRelease.version,
      targetAppPath,
      extractedAppPath,
      extractDir,
    };

    const totalSize = manifestEntry.size || state.progress?.total || 0;
    return setState({
      status: 'downloaded',
      canResume: false,
      statusDetail: undefined,
      error: undefined,
      progress: {
        percent: 100,
        transferred: totalSize,
        total: totalSize,
        bytesPerSecond: 0,
      },
    });
  } catch (err) {
    fs.rmSync(extractDir, { recursive: true, force: true });

    if (myEpoch !== downloadEpoch || err instanceof DownloadCancelledError) {
      return state;
    }

    const hasPart = fs.existsSync(partPath) && fs.statSync(partPath).size > 0;
    return setState({
      status: 'error',
      canResume: hasPart,
      statusDetail: undefined,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    if (activeMacAbortController === controller) {
      activeMacAbortController = null;
    }
  }
}

async function runDesktopUpdaterDownload(myEpoch: number): Promise<UpdateState> {
  const token = new CancellationToken();
  activeWinCancelToken = token;
  activeWinEpoch = myEpoch;

  setState({
    status: 'downloading',
    error: undefined,
    canResume: false,
    statusDetail: undefined,
    progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
  });

  try {
    await autoUpdater.checkForUpdates();
    if (myEpoch !== downloadEpoch || token.cancelled) {
      return state;
    }
    await autoUpdater.downloadUpdate(token);
    return state;
  } catch (err) {
    if (myEpoch !== downloadEpoch || token.cancelled) {
      return state;
    }
    return setState({
      status: 'error',
      statusDetail: undefined,
      canResume: false,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    if (activeWinCancelToken === token) {
      activeWinCancelToken = null;
    }
  }
}

export async function downloadUpdate(): Promise<UpdateState> {
  if (!canAutoInstall()) {
    const target = state.downloadUrl || state.releaseUrl || GITHUB_WEB_LATEST;
    await shell.openExternal(target);
    return state;
  }

  if (downloadPromise) {
    return downloadPromise;
  }

  if (state.status === 'downloaded') {
    return state;
  }

  const myEpoch = ++downloadEpoch;
  stagedMacUpdate = null;

  const runner =
    process.platform === 'darwin'
      ? runMacDownload(myEpoch)
      : runDesktopUpdaterDownload(myEpoch);

  downloadPromise = runner.finally(() => {
    if (myEpoch === downloadEpoch) {
      downloadPromise = null;
    } else if (downloadPromise) {
      // Only clear if another download isn't holding downloadPromise;
      // cancelDownload clears downloadPromise synchronously.
    }
  });

  return downloadPromise;
}

export function cancelDownload(): UpdateState {
  downloadEpoch += 1;
  activeWinEpoch = -1;
  downloadPromise = null;
  stagedMacUpdate = null;

  if (activeMacAbortController) {
    activeMacAbortController.abort();
    activeMacAbortController = null;
  }

  if (activeWinCancelToken) {
    activeWinCancelToken.cancel();
    activeWinCancelToken = null;
  }

  if (process.platform === 'darwin') {
    cleanupPendingUpdateDir();
  }

  return setState({
    status: state.latestVersion ? 'available' : 'idle',
    progress: undefined,
    error: undefined,
    statusDetail: undefined,
    canResume: false,
  });
}

function runMacInstallScript(staged: StagedMacUpdate): void {
  const pendingDir = getPendingUpdateDir();
  fs.mkdirSync(pendingDir, { recursive: true });
  const scriptPath = path.join(pendingDir, 'apply-update.sh');
  const backupAppPath = `${staged.targetAppPath}.backup-${Date.now()}`;

  const script = `#!/bin/sh
set -u
OLD_PID="$1"
TARGET_APP="$2"
NEW_APP="$3"
BACKUP_APP="$4"
CLEANUP_DIR="$5"

WAIT=0
while kill -0 "$OLD_PID" 2>/dev/null; do
  if [ "$WAIT" -ge 150 ]; then
    exit 1
  fi
  sleep 0.1
  WAIT=$((WAIT + 1))
done

rm -rf "$BACKUP_APP"
if ! mv "$TARGET_APP" "$BACKUP_APP"; then
  exit 1
fi

if ! mv "$NEW_APP" "$TARGET_APP"; then
  mv "$BACKUP_APP" "$TARGET_APP" 2>/dev/null || true
  exit 1
fi

rm -rf "$BACKUP_APP" "$CLEANUP_DIR"
xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
open -n "$TARGET_APP"
`;

  fs.writeFileSync(scriptPath, script, { mode: 0o700 });
  const child = spawn(
    '/bin/sh',
    [
      scriptPath,
      String(process.pid),
      staged.targetAppPath,
      staged.extractedAppPath,
      backupAppPath,
      staged.extractDir,
    ],
    {
      detached: true,
      stdio: 'ignore',
    }
  );
  child.unref();
}

export function installUpdate(): void {
  if (!canAutoInstall() || state.status !== 'downloaded' || installing) {
    return;
  }

  if (process.platform !== 'darwin') {
    installing = true;
    autoUpdater.quitAndInstall(true, true);
    return;
  }

  if (!stagedMacUpdate || !fs.existsSync(stagedMacUpdate.extractedAppPath) || !getWritableMacBundlePath()) {
    setState({
      status: 'error',
      error: 'Staged update is missing or the app folder is read-only. Please download from GitHub.',
    });
    return;
  }

  installing = true;
  runMacInstallScript(stagedMacUpdate);
  app.quit();
}

export function initUpdater(getWindow: () => BrowserWindow | null): void {
  getWindowFn = getWindow;
  if (initialized) return;
  initialized = true;

  // Clean up any leftover zip/extract/scripts from prior updates, preserving valid .part files
  try {
    const dir = getPendingUpdateDir();
    if (fs.existsSync(dir)) {
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.endsWith('.part')) {
          fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
        }
      }
    }
  } catch {
    // Ignore startup cleanup failure
  }

  app.on('before-quit', () => {
    // Abort any active download cleanly while preserving .part on disk for resume
    downloadEpoch += 1;
    activeWinEpoch = -1;
    downloadPromise = null;
    if (activeMacAbortController) {
      activeMacAbortController.abort();
      activeMacAbortController = null;
    }
    if (activeWinCancelToken) {
      activeWinCancelToken.cancel();
      activeWinCancelToken = null;
    }
  });

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = !isPortableMode();

  autoUpdater.on('download-progress', (progress) => {
    if (activeWinEpoch !== downloadEpoch || state.status !== 'downloading') return;
    setState({
      status: 'downloading',
      progress: {
        percent: Math.round(progress.percent),
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
      },
    });
  });

  autoUpdater.on('update-downloaded', () => {
    if (activeWinEpoch !== downloadEpoch) return;
    setState({
      status: 'downloaded',
      statusDetail: undefined,
      canResume: false,
      progress: state.progress ? { ...state.progress, percent: 100 } : undefined,
    });
  });

  autoUpdater.on('update-cancelled', () => {
    if (activeWinEpoch !== downloadEpoch) return;
    setState({
      status: state.latestVersion ? 'available' : 'idle',
      progress: undefined,
      error: undefined,
      statusDetail: undefined,
      canResume: false,
    });
  });

  autoUpdater.on('error', (err) => {
    if (activeWinEpoch !== downloadEpoch || state.status !== 'downloading') return;
    setState({
      status: 'error',
      statusDetail: undefined,
      canResume: false,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  ipcMain.handle('updater:get-state', () => state);
  ipcMain.handle('updater:check', () => checkForUpdates(false));
  ipcMain.handle('updater:download', () => downloadUpdate());
  ipcMain.handle('updater:cancel', () => cancelDownload());
  ipcMain.handle('updater:install', () => installUpdate());
  ipcMain.handle('updater:open-release', () => {
    const target = state.releaseUrl || GITHUB_WEB_LATEST;
    return shell.openExternal(target);
  });
}

export function scheduleStartupUpdateCheck(delayMs = 5000): void {
  setTimeout(() => {
    checkForUpdates(true).catch(() => {});
  }, delayMs);
}
