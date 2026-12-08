export interface Bucket {
  name: string;
  creationDate?: string;
}

export interface S3Object {
  key: string;
  size: number;
  lastModified?: string;
  isFolder: boolean;
}

export interface ToastState {
  message: string;
  type: 'success' | 'error';
}

export interface ContextMenuState {
  x: number;
  y: number;
  object: S3Object;
}

export interface CommandAction {
  id: string;
  label: string;
  shortcut?: string;
  category: 'navigation' | 'actions' | 'buckets' | 'connections';
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
}

export type SortField = 'name' | 'size' | 'lastModified';
export type SortDirection = 'asc' | 'desc';

export interface DesktopChangelogEntry {
  version: string;
  date?: string;
  body: string;
}

export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface DesktopUpdateProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  downloadUrl?: string;
  changelog: DesktopChangelogEntry[];
  canAutoInstall: boolean;
  isPortable?: boolean;
  canResume?: boolean;
  statusDetail?: string;
  progress?: DesktopUpdateProgress;
  error?: string;
  checkedAt?: string;
}

export interface DesktopUpdaterAPI {
  getState: () => Promise<DesktopUpdateState>;
  checkForUpdates: () => Promise<DesktopUpdateState>;
  downloadUpdate: () => Promise<DesktopUpdateState>;
  cancelDownload?: () => Promise<DesktopUpdateState>;
  installUpdate: () => Promise<void>;
  openReleasePage: () => Promise<void>;
  onStateChange: (callback: (state: DesktopUpdateState) => void) => () => void;
}

export interface DesktopVaultAPI {
  onLocked: (callback: (payload: { reason: 'sleep' | string }) => void) => () => void;
}

export interface DesktopDownloadItem {
  id: string;
  filename: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'interrupted';
}

export interface DesktopDownloadState {
  activeCount: number;
  items: DesktopDownloadItem[];
}

export interface DesktopDownloadsAPI {
  getState: () => Promise<DesktopDownloadState>;
  cancelAll: () => Promise<DesktopDownloadState>;
  onStateChange: (callback: (state: DesktopDownloadState) => void) => () => void;
}

declare global {
  interface Window {
    s3FinderDesktop?: {
      isDesktop: boolean;
      platform: string;
      updater?: DesktopUpdaterAPI;
      vault?: DesktopVaultAPI;
      downloads?: DesktopDownloadsAPI;
    };
  }
}
