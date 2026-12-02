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
