export interface ChangelogEntry {
  version: string;
  date?: string;
  body: string;
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface UpdateProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  downloadUrl?: string;
  changelog: ChangelogEntry[];
  canAutoInstall: boolean;
  isPortable?: boolean;
  canResume?: boolean;
  statusDetail?: string;
  progress?: UpdateProgress;
  error?: string;
  checkedAt?: string;
}

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

const VERSION_HEADER_RE = /^##\s+\[([^\]]+)\](?:\s+-\s+(\d{4}-\d{2}-\d{2}))?/;

export function parseSemver(raw: string): [number, number, number] | null {
  let cleaned = raw.trim().replace(/^v/, '');
  const dashIdx = cleaned.indexOf('-');
  if (dashIdx !== -1) cleaned = cleaned.slice(0, dashIdx);
  const plusIdx = cleaned.indexOf('+');
  if (plusIdx !== -1) cleaned = cleaned.slice(0, plusIdx);
  if (!cleaned) return null;

  const parts = cleaned.split('.');
  if (parts.length === 0 || parts.length > 3) return null;

  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < parts.length; i++) {
    if (!/^\d+$/.test(parts[i])) return null;
    out[i] = Number(parts[i]);
  }
  return out;
}

export function compareSemver(a: [number, number, number], b: [number, number, number]): -1 | 0 | 1 {
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

/**
 * Extract all changelog entries where currentVersion < version <= latestVersion,
 * ordered newest first so users skipping multiple versions see every change.
 */
export function extractChangelogRange(
  markdown: string,
  currentVersion: string,
  latestVersion: string,
): ChangelogEntry[] {
  const cur = parseSemver(currentVersion);
  const latest = parseSemver(latestVersion);
  if (!cur || !latest) return [];

  const lines = markdown.split(/\r?\n/);
  const entries: Array<ChangelogEntry & { parsed: [number, number, number] }> = [];
  let active: { version: string; date?: string; parsed: [number, number, number]; lines: string[] } | null = null;

  const flush = () => {
    if (!active) return;
    const body = active.lines.join('\n').trim();
    if (body) {
      entries.push({
        version: active.version,
        date: active.date,
        body,
        parsed: active.parsed,
      });
    }
    active = null;
  };

  for (const line of lines) {
    const match = line.match(VERSION_HEADER_RE);
    if (match) {
      flush();
      const rawVer = match[1].trim();
      const parsed = parseSemver(rawVer);
      if (parsed && compareSemver(parsed, cur) > 0 && compareSemver(parsed, latest) <= 0) {
        active = {
          version: rawVer.replace(/^v/, ''),
          date: match[2]?.trim(),
          parsed,
          lines: [],
        };
      }
      continue;
    }
    if (active) {
      active.lines.push(line);
    }
  }
  flush();

  entries.sort((a, b) => compareSemver(b.parsed, a.parsed));
  return entries.map(({ version, date, body }) => ({ version, date, body }));
}

export function pickMacDownloadUrl(assets: ReleaseAsset[]): string | undefined {
  const dmgs = assets.filter((a) => a.name.toLowerCase().endsWith('.dmg'));
  const armDmg = dmgs.find((a) => a.name.toLowerCase().includes('arm64'));
  if (armDmg) return armDmg.browser_download_url;
  if (dmgs[0]) return dmgs[0].browser_download_url;
  const zip = assets.find((a) => a.name.toLowerCase().endsWith('.zip') && a.name.toLowerCase().includes('mac'));
  return zip?.browser_download_url;
}

export function pickMacZipAsset(assets: ReleaseAsset[], arch: string = process.arch): ReleaseAsset | undefined {
  const zips = assets.filter((a) => {
    const lower = a.name.toLowerCase();
    return (
      lower.endsWith('.zip') &&
      !lower.endsWith('.blockmap') &&
      !lower.includes('win') &&
      !lower.includes('portable') &&
      !lower.includes('linux')
    );
  });
  if (zips.length === 0) return undefined;

  const archToken = arch.toLowerCase();
  const exactArch = zips.find((a) => a.name.toLowerCase().includes(archToken));
  if (exactArch) return exactArch;

  const macZip = zips.find((a) => a.name.toLowerCase().includes('mac') || a.name.toLowerCase().includes('darwin'));
  return macZip ?? zips[0];
}

export function pickWindowsPortableZipAsset(assets: ReleaseAsset[], arch: string = process.arch): ReleaseAsset | undefined {
  const zips = assets.filter((a) => {
    const lower = a.name.toLowerCase();
    return (
      lower.endsWith('.zip') &&
      !lower.endsWith('.blockmap') &&
      (lower.includes('win') || lower.includes('portable')) &&
      !lower.includes('mac') &&
      !lower.includes('darwin')
    );
  });
  if (zips.length === 0) return undefined;

  const archToken = arch.toLowerCase();
  const exactArch = zips.find((a) => a.name.toLowerCase().includes(archToken));
  return exactArch ?? zips[0];
}

export function isWindowsPortableInstall(opts: {
  platform: string;
  isPackaged: boolean;
  execPath: string;
  env?: Record<string, string | undefined>;
  dirEntries?: readonly string[];
}): boolean {
  if (opts.platform !== 'win32' || !opts.isPackaged) {
    return false;
  }
  if (opts.env?.PORTABLE_EXECUTABLE_DIR) {
    return true;
  }
  if (!opts.dirEntries) {
    return false;
  }
  return !opts.dirEntries.some((entry) => /^uninstall.*\.exe$/i.test(entry));
}

export function pickMacManifestAsset(assets: ReleaseAsset[]): ReleaseAsset | undefined {
  return assets.find((a) => a.name.toLowerCase() === 'latest-mac.yml');
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export interface MacManifestEntry {
  url: string;
  sha512: string;
  size?: number;
}

export function parseMacManifest(yamlText: string, targetFileName?: string): MacManifestEntry | null {
  const lines = yamlText.split(/\r?\n/);
  const entries: Array<Partial<MacManifestEntry>> = [];
  let inFiles = false;
  let current: Partial<MacManifestEntry> | null = null;
  let topPath = '';
  let topSha512 = '';

  const flushCurrent = () => {
    if (current && (current.url || current.sha512 || current.size !== undefined)) {
      entries.push(current);
    }
    current = null;
  };

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const trimmed = rawLine.trim();

    if (indent === 0) {
      flushCurrent();
      inFiles = trimmed === 'files:';
      if (!inFiles) {
        const kv = trimmed.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
        if (kv) {
          const [, key, val] = kv;
          if (key === 'path') topPath = unquoteYamlScalar(val);
          if (key === 'sha512') topSha512 = unquoteYamlScalar(val);
        }
      }
      continue;
    }

    if (inFiles) {
      if (trimmed.startsWith('- ')) {
        flushCurrent();
        current = {};
        const rest = trimmed.slice(2).trim();
        const kv = rest.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
        if (kv) {
          const [, key, val] = kv;
          if (key === 'url') current.url = unquoteYamlScalar(val);
          else if (key === 'sha512') current.sha512 = unquoteYamlScalar(val);
          else if (key === 'size') {
            const num = Number(unquoteYamlScalar(val));
            if (Number.isFinite(num) && num > 0) current.size = num;
          }
        }
      } else if (current) {
        const kv = trimmed.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
        if (kv) {
          const [, key, val] = kv;
          if (key === 'url') current.url = unquoteYamlScalar(val);
          else if (key === 'sha512') current.sha512 = unquoteYamlScalar(val);
          else if (key === 'size') {
            const num = Number(unquoteYamlScalar(val));
            if (Number.isFinite(num) && num > 0) current.size = num;
          }
        }
      }
    }
  }
  flushCurrent();

  const complete = entries.filter(
    (e): e is MacManifestEntry => typeof e.url === 'string' && e.url.length > 0 && typeof e.sha512 === 'string' && e.sha512.length > 0
  );

  if (targetFileName) {
    const lowerTarget = targetFileName.toLowerCase();
    const matched = complete.find((e) => e.url.toLowerCase() === lowerTarget || e.url.toLowerCase().endsWith(`/${lowerTarget}`));
    if (matched) return matched;
    if (topPath.toLowerCase() === lowerTarget && topSha512) {
      return { url: topPath, sha512: topSha512 };
    }
    return null;
  }

  const zipEntry = complete.find((e) => e.url.toLowerCase().endsWith('.zip'));
  if (zipEntry) return zipEntry;
  if (topPath.toLowerCase().endsWith('.zip') && topSha512) {
    return { url: topPath, sha512: topSha512 };
  }
  return complete[0] ?? null;
}

export function resolveMacAppBundlePath(execPath: string): string | null {
  if (!execPath) return null;
  const normalized = execPath.replace(/\\/g, '/');
  if (normalized.startsWith('/Volumes/') || normalized.includes('/AppTranslocation/')) {
    return null;
  }
  const marker = '.app/Contents/';
  const idx = normalized.indexOf(marker);
  if (idx === -1) return null;
  return normalized.slice(0, idx + 4);
}

export function parseContentRangeStart(headerValue: string | null): { start: number; total?: number } | null {
  if (!headerValue) return null;
  const match = headerValue.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
    return null;
  }
  if (match[3] === '*') {
    return { start };
  }
  const total = Number(match[3]);
  if (!Number.isSafeInteger(total) || total <= end) {
    return null;
  }
  return { start, total };
}
