import { app, ipcMain, shell, type BrowserWindow } from 'electron';
import updaterPkg from 'electron-updater';
import {
  compareSemver,
  extractChangelogRange,
  parseSemver,
  pickMacDownloadUrl,
  type ChangelogEntry,
  type ReleaseAsset,
  type UpdateState,
} from './updaterUtils.js';

const { autoUpdater } = updaterPkg;

const GITHUB_REPO = 'pamungkasandono/s3explorer';
const GITHUB_API_LATEST = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const GITHUB_WEB_LATEST = `https://github.com/${GITHUB_REPO}/releases/latest`;
const USER_AGENT = 's3-explorer-desktop-updater';

interface GitHubReleasePayload {
  tag_name?: string;
  body?: string;
  html_url?: string;
  assets?: ReleaseAsset[];
}

let getWindowFn: () => BrowserWindow | null = () => null;
let initialized = false;
let checkPromise: Promise<UpdateState> | null = null;

const canAutoInstall = (): boolean => app.isPackaged && process.platform !== 'darwin';

let state: UpdateState = {
  status: 'idle',
  currentVersion: app.getVersion(),
  changelog: [],
  canAutoInstall: canAutoInstall(),
};

function setState(patch: Partial<UpdateState>): UpdateState {
  state = {
    ...state,
    ...patch,
    currentVersion: app.getVersion(),
    canAutoInstall: canAutoInstall(),
  };
  const win = getWindowFn();
  if (win && !win.isDestroyed()) {
    win.webContents.send('updater:state-changed', state);
  }
  return state;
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

async function fetchTextWithTimeout(url: string, timeoutMs = 12000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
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
  if (checkPromise) return checkPromise;

  checkPromise = (async () => {
    setState({ status: 'checking', error: undefined });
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
        return setState({
          status: 'up-to-date',
          latestVersion,
          releaseUrl: release.htmlUrl,
          downloadUrl: undefined,
          changelog: [],
          progress: undefined,
          checkedAt,
        });
      }

      const changelog = await resolveChangelog(release.tagName, currentVerStr, latestVersion, release.body);
      const downloadUrl =
        process.platform === 'darwin'
          ? pickMacDownloadUrl(release.assets) || release.htmlUrl
          : release.htmlUrl;

      if (canAutoInstall()) {
        // Prime electron-updater metadata in background so downloadUpdate() is ready immediately
        autoUpdater.checkForUpdates().catch(() => {});
      }

      return setState({
        status: 'available',
        latestVersion,
        releaseUrl: release.htmlUrl,
        downloadUrl,
        changelog,
        progress: undefined,
        checkedAt,
      });
    } catch (err) {
      if (silent) {
        return setState({ status: 'idle', error: undefined });
      }
      return setState({
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString(),
      });
    } finally {
      checkPromise = null;
    }
  })();

  return checkPromise;
}

export async function downloadUpdate(): Promise<UpdateState> {
  if (!canAutoInstall()) {
    const target = state.downloadUrl || state.releaseUrl || GITHUB_WEB_LATEST;
    await shell.openExternal(target);
    return state;
  }

  if (state.status === 'downloading' || state.status === 'downloaded') {
    return state;
  }

  setState({
    status: 'downloading',
    error: undefined,
    progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
  });

  try {
    await autoUpdater.checkForUpdates();
    await autoUpdater.downloadUpdate();
    return state;
  } catch (err) {
    return setState({
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export function installUpdate(): void {
  if (!canAutoInstall() || state.status !== 'downloaded') return;
  autoUpdater.quitAndInstall();
}

export function initUpdater(getWindow: () => BrowserWindow | null): void {
  getWindowFn = getWindow;
  if (initialized) return;
  initialized = true;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('download-progress', (progress) => {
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
    setState({
      status: 'downloaded',
      progress: state.progress ? { ...state.progress, percent: 100 } : undefined,
    });
  });

  autoUpdater.on('error', (err) => {
    if (state.status === 'downloading') {
      setState({
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  ipcMain.handle('updater:get-state', () => state);
  ipcMain.handle('updater:check', () => checkForUpdates(false));
  ipcMain.handle('updater:download', () => downloadUpdate());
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
