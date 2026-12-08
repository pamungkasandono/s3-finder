import { Download, ExternalLink, RefreshCw, RotateCcw, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { Modal } from '../Modal';
import type { DesktopUpdateState } from '../../types';

interface UpdateModalProps {
  isOpen: boolean;
  updateState: DesktopUpdateState | null;
  onClose: () => void;
  onCheckForUpdates: () => void;
  onDownloadUpdate: () => void;
  onCancelDownload?: () => void;
  onInstallUpdate: () => void;
  onOpenReleasePage: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeed(bytesPerSecond: number): string | null {
  if (!bytesPerSecond || bytesPerSecond <= 0) return null;
  if (bytesPerSecond >= 1024 * 1024) {
    return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.round(bytesPerSecond / 1024)} KB/s`;
}

function renderChangelogLine(line: string, index: number) {
  const trimmed = line.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('### ')) {
    return (
      <h4 key={index} className="text-xs font-semibold text-foreground uppercase tracking-wider mt-3 first:mt-0 mb-1">
        {trimmed.slice(4)}
      </h4>
    );
  }

  if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
    const content = trimmed.slice(2);
    const boldMatch = content.match(/^\*\*(.+?)\*\*:\s*(.*)$/);
    return (
      <div key={index} className="flex items-start gap-2 text-xs text-foreground-secondary leading-relaxed pl-1">
        <span className="text-foreground-muted mt-0.5">•</span>
        <span>
          {boldMatch ? (
            <>
              <strong className="text-foreground font-medium">{boldMatch[1]}:</strong> {boldMatch[2]}
            </>
          ) : (
            content
          )}
        </span>
      </div>
    );
  }

  return (
    <p key={index} className="text-xs text-foreground-secondary leading-relaxed">
      {trimmed}
    </p>
  );
}

export function UpdateModal({
  isOpen,
  updateState,
  onClose,
  onCheckForUpdates,
  onDownloadUpdate,
  onCancelDownload,
  onInstallUpdate,
  onOpenReleasePage,
}: UpdateModalProps) {
  const status = updateState?.status ?? 'idle';
  const currentVersion = updateState?.currentVersion ?? '0.1.0';
  const latestVersion = updateState?.latestVersion;
  const changelog = updateState?.changelog ?? [];
  const canAutoInstall = updateState?.canAutoInstall ?? false;
  const isPortable = Boolean(updateState?.isPortable);
  const canResume = Boolean(updateState?.canResume);
  const statusDetail = updateState?.statusDetail;
  const progress = updateState?.progress;
  const speedText = progress ? formatSpeed(progress.bytesPerSecond) : null;
  const canRetryDownload = status === 'error' && canAutoInstall && Boolean(latestVersion);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Software Update" size="lg">
      <div className="space-y-4">
        {/* Status & Immediate Action Bar */}
        <div className="p-3.5 rounded-lg border border-border bg-background space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-xs text-foreground-muted whitespace-nowrap">Current version</span>
              <span className="text-xs font-mono font-medium text-foreground px-1.5 py-0.5 rounded bg-background-tertiary whitespace-nowrap">
                v{currentVersion}
              </span>
              {isPortable && (
                <span className="text-[11px] font-medium text-foreground-secondary px-1.5 py-0.5 rounded border border-border bg-background-secondary whitespace-nowrap">
                  Portable
                </span>
              )}
              {(status === 'available' || status === 'downloading' || (status === 'error' && latestVersion)) && latestVersion && (
                <>
                  <span className="text-xs text-foreground-muted" aria-hidden="true">→</span>
                  <span className="text-xs font-mono font-medium text-accent-pink px-2 py-0.5 rounded bg-accent-pink/10 whitespace-nowrap">
                    v{latestVersion} available
                  </span>
                </>
              )}
              {status === 'up-to-date' && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-accent-green whitespace-nowrap">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Up to date
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
              {(status === 'idle' || status === 'up-to-date' || (status === 'error' && !canRetryDownload)) && (
                <button onClick={onCheckForUpdates} className="btn btn-primary text-xs h-8 px-3 whitespace-nowrap">
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Check for Updates</span>
                </button>
              )}
              {canRetryDownload && (
                <>
                  {canResume && onCancelDownload && (
                    <button onClick={onCancelDownload} className="btn btn-secondary text-xs h-8 px-2.5 whitespace-nowrap">
                      <X className="w-3.5 h-3.5" />
                      <span>Cancel</span>
                    </button>
                  )}
                  <button onClick={onOpenReleasePage} className="btn btn-secondary text-xs h-8 px-2.5 whitespace-nowrap" title="Open on GitHub">
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>GitHub</span>
                  </button>
                  <button onClick={onDownloadUpdate} className="btn btn-primary text-xs h-8 px-3 whitespace-nowrap">
                    <Download className="w-3.5 h-3.5" />
                    <span>{canResume ? 'Resume Download' : 'Retry Download'}</span>
                  </button>
                </>
              )}
              {status === 'checking' && (
                <button disabled className="btn btn-secondary text-xs h-8 px-3 opacity-60 cursor-not-allowed whitespace-nowrap">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Checking…</span>
                </button>
              )}
              {status === 'available' && (
                <>
                  <button onClick={onOpenReleasePage} className="btn btn-secondary text-xs h-8 px-2.5 whitespace-nowrap" title="Open on GitHub">
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>GitHub</span>
                  </button>
                  <button onClick={onDownloadUpdate} className="btn btn-primary text-xs h-8 px-3 whitespace-nowrap">
                    <Download className="w-3.5 h-3.5" />
                    <span>{canAutoInstall ? (canResume ? 'Resume Update' : 'Update Now') : isPortable ? 'Download Portable .zip' : 'Download Installer'}</span>
                  </button>
                </>
              )}
              {status === 'downloading' && onCancelDownload && (
                <button onClick={onCancelDownload} className="btn btn-secondary text-xs h-8 px-3 whitespace-nowrap">
                  <X className="w-3.5 h-3.5" />
                  <span>Cancel</span>
                </button>
              )}
              {status === 'downloaded' && (
                <button onClick={onInstallUpdate} className="btn btn-primary text-xs h-8 px-3 whitespace-nowrap">
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restart & Install</span>
                </button>
              )}
            </div>
          </div>

          {status === 'checking' && (
            <p className="text-xs text-foreground-muted">Checking GitHub Releases for updates…</p>
          )}
          {status === 'available' && (
            <p className="text-xs text-foreground-secondary">
              {canAutoInstall
                ? canResume
                  ? 'A partial update download was saved. Resume when ready or review release notes below.'
                  : 'Update now or review the release notes below before installing.'
                : isPortable
                  ? 'Download the latest portable .zip and extract it to update. Your saved connections and vault data are preserved automatically.'
                  : 'Download the latest installer or review the release notes below.'}
            </p>
          )}
          {status === 'downloading' && (
            <div className="space-y-1">
              <p className="text-xs text-foreground-secondary tabular-nums">
                Downloading update… {progress ? `${progress.percent}% (${formatBytes(progress.transferred)}${progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ''}${speedText ? ` · ${speedText}` : ''})` : ''}
              </p>
              {statusDetail && (
                <p className="text-xs text-foreground-muted">{statusDetail}</p>
              )}
            </div>
          )}
          {status === 'downloaded' && (
            <p className="text-xs text-accent-green">
              Update v{latestVersion} is ready. Restart the app to finish installing.
            </p>
          )}
          {status === 'error' && (
            <div className="space-y-1">
              <p className="inline-flex items-center gap-1.5 text-xs text-accent-red">
                <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{updateState?.error || 'Failed to check for updates.'}</span>
              </p>
              {canResume && progress && (
                <p className="text-xs text-foreground-muted tabular-nums">
                  Saved {formatBytes(progress.transferred)}{progress.total > 0 ? ` of ${formatBytes(progress.total)}` : ''} ({progress.percent}%). Click Resume Download to continue.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Download Progress Bar */}
        {(status === 'downloading' || (status === 'error' && canResume && progress)) && (
          <div className="w-full h-2 rounded-full bg-background-tertiary overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${status === 'error' ? 'bg-accent-purple/70' : 'bg-accent-pink'}`}
              style={{ width: `${Math.min(100, Math.max(0, progress?.percent ?? 0))}%` }}
            />
          </div>
        )}

        {/* Multi-version Changelog Viewer */}
        {changelog.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-foreground uppercase tracking-wider">
                What&apos;s New
              </h3>
              {changelog.length > 1 && (
                <span className="text-xs text-foreground-muted">
                  Showing changes across {changelog.length} versions
                </span>
              )}
            </div>
            <div className="max-h-72 overflow-y-auto space-y-3 pr-1">
              {changelog.map((entry) => (
                <div key={entry.version} className="p-3 rounded-lg border border-border bg-background space-y-1.5">
                  <div className="flex items-center justify-between pb-1.5 border-b border-border">
                    <span className="text-xs font-semibold font-mono text-foreground">v{entry.version}</span>
                    {entry.date && <span className="text-xs text-foreground-muted">{entry.date}</span>}
                  </div>
                  <div className="space-y-1">
                    {entry.body.split(/\r?\n/).map((line, idx) => renderChangelogLine(line, idx))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {status === 'up-to-date' && changelog.length === 0 && (
          <div className="text-center py-6 text-xs text-foreground-muted">
            You are running the latest version of S3 Finder.
          </div>
        )}
      </div>
    </Modal>
  );
}
