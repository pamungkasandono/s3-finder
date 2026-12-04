import { Spinner } from './Spinner';

interface UploadProgressProps {
    uploading: boolean;
    progress: number;
    fileLabel?: string;
    detailText?: string;
    failedCount?: number;
    cancelling?: boolean;
    onCancel?: () => void;
}

export function UploadProgress({
    uploading,
    progress,
    fileLabel,
    detailText,
    failedCount = 0,
    cancelling = false,
    onCancel,
}: UploadProgressProps) {
    if (!uploading) return null;

    return (
        <div
            className="px-4 py-2.5 border-b border-border bg-background-secondary animate-fadeInDown"
            role="status"
            aria-live="polite"
            aria-label={`Uploading ${fileLabel || 'files'}: ${progress}% complete`}
        >
            <div className="flex items-center gap-3">
                <Spinner className="w-4 h-4 text-accent-pink flex-shrink-0" label="Uploading" />

                <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="text-xs font-medium truncate">
                                {fileLabel ? `Uploading ${fileLabel}…` : 'Uploading…'}
                            </span>
                            {detailText && (
                                <span className="text-[11px] text-foreground-muted truncate hidden sm:inline">
                                    {detailText}
                                </span>
                            )}
                            {failedCount > 0 && (
                                <span className="text-[11px] text-accent-red flex-shrink-0 tabular-nums">
                                    · {failedCount.toLocaleString()} failed
                                </span>
                            )}
                        </div>
                        <span className="text-xs text-foreground-muted tabular-nums flex-shrink-0">{progress}%</span>
                    </div>

                    <div
                        className="progress-bar"
                        role="progressbar"
                        aria-valuenow={progress}
                        aria-valuemin={0}
                        aria-valuemax={100}
                    >
                        <div
                            className="progress-fill"
                            style={{ width: `${progress}%` }}
                        />
                    </div>
                </div>

                {onCancel && (
                    <button
                        type="button"
                        onClick={onCancel}
                        disabled={cancelling}
                        className="btn btn-ghost text-xs px-2 py-1 text-accent-red hover:bg-accent-red/10 disabled:opacity-50 flex-shrink-0"
                    >
                        {cancelling ? 'Cancelling…' : 'Cancel'}
                    </button>
                )}
            </div>
        </div>
    );
}
