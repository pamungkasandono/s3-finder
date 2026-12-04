import { useState, useEffect } from 'react';
import { ChevronLeft, RefreshCw, Menu, Search, FolderPlus, Upload, Copy, Check } from 'lucide-react';

interface HeaderProps {
    selectedBucket: string | null;
    currentPath: string;
    loading: boolean;
    busy?: boolean;
    uploading?: boolean;
    uploadDisabled?: boolean;
    uploadDisabledReason?: string;
    onOpenSidebar: () => void;
    onGoBack: () => void;
    onNavigateToRoot: () => void;
    onNavigateToBreadcrumb: (index: number) => void;
    onRefresh: () => void;
    onNewFolder: () => void;
    onUpload: (files: File[]) => void;
    onOpenCommandPalette?: () => void;
}

export function Header({
    selectedBucket,
    currentPath,
    loading,
    busy,
    uploading = false,
    uploadDisabled = false,
    uploadDisabledReason,
    onOpenSidebar,
    onGoBack,
    onNavigateToRoot,
    onNavigateToBreadcrumb,
    onRefresh,
    onNewFolder,
    onUpload,
    onOpenCommandPalette,
}: HeaderProps) {
    const [isSpinning, setIsSpinning] = useState(false);
    const [isMac, setIsMac] = useState(true);
    const [copiedPath, setCopiedPath] = useState(false);

    // Detect OS for keyboard shortcut display
    useEffect(() => {
        setIsMac(navigator.platform?.toLowerCase().includes('mac') ||
            navigator.userAgent?.toLowerCase().includes('mac'));
    }, []);

    const breadcrumbs = currentPath.split('/').filter(Boolean);

    const handleRefresh = () => {
        setIsSpinning(true);
        onRefresh();
        setTimeout(() => setIsSpinning(false), 500);
    };

    const handleCopyPath = async () => {
        if (!selectedBucket) return;
        const s3Path = currentPath ? `s3://${selectedBucket}/${currentPath}` : `s3://${selectedBucket}/`;
        try {
            await navigator.clipboard.writeText(s3Path);
            setCopiedPath(true);
            setTimeout(() => setCopiedPath(false), 1500);
        } catch { /* ignore */ }
    };

    const isMobile = typeof window !== 'undefined' && window.innerWidth < 640;
    const maxBreadcrumbs = isMobile ? 1 : 4;
    const showEllipsis = breadcrumbs.length > maxBreadcrumbs;
    const hideBucketCrumb = isMobile && breadcrumbs.length > 0;
    const displayBreadcrumbs = showEllipsis
        ? breadcrumbs.slice(-maxBreadcrumbs)
        : breadcrumbs;

    const truncateText = (text: string, maxLen: number = 24) => {
        const limit = isMobile ? Math.min(maxLen, 12) : maxLen;
        if (text.length <= limit) return text;
        return text.slice(0, limit) + '…';
    };

    return (
        <header className="relative h-12 flex items-center justify-between gap-3 px-2.5 sm:px-4 border-b border-border bg-background-secondary flex-shrink-0" role="banner">
            {(busy ?? loading) && (
                <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-border/40 overflow-hidden pointer-events-none" aria-hidden="true">
                    <div className="loading-bar-indeterminate" />
                </div>
            )}
            {/* Left Section - Full-width Breadcrumb Navigation */}
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <button
                    onClick={onOpenSidebar}
                    className="btn btn-ghost btn-icon md:hidden flex-shrink-0 w-8 h-8"
                    aria-label="Open sidebar menu"
                >
                    <Menu className="w-4 h-4" aria-hidden="true" />
                </button>

                {currentPath && (
                    <button
                        onClick={onGoBack}
                        className="btn btn-ghost btn-icon flex-shrink-0 w-8 h-8 rounded-md"
                        aria-label="Go back to parent folder"
                        title="Back (Backspace)"
                    >
                        <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                    </button>
                )}

                <nav className="flex items-center gap-1 text-xs sm:text-sm min-w-0 overflow-hidden" aria-label="Breadcrumb navigation">
                    <button
                        onClick={onNavigateToRoot}
                        className={`flex-shrink-0 truncate max-w-[140px] sm:max-w-[220px] ${hideBucketCrumb ? 'hidden' : ''} ${currentPath ? 'text-foreground-muted hover:text-foreground' : 'font-medium text-foreground'}`}
                        title={selectedBucket || undefined}
                        aria-label={selectedBucket ? `Navigate to bucket root: ${selectedBucket}` : 'Select bucket'}
                        aria-current={!currentPath ? 'page' : undefined}
                    >
                        {selectedBucket ? truncateText(selectedBucket, 24) : 'Select bucket'}
                    </button>

                    {showEllipsis && (
                        <span className="flex items-center gap-1 text-foreground-muted flex-shrink-0" aria-hidden="true">
                            {!hideBucketCrumb && <span>/</span>}
                            <span>…</span>
                        </span>
                    )}

                    {displayBreadcrumbs.map((part, i) => {
                        const actualIndex = showEllipsis ? breadcrumbs.length - maxBreadcrumbs + i : i;
                        const isLast = actualIndex === breadcrumbs.length - 1;
                        return (
                            <span key={actualIndex} className="flex items-center gap-1 min-w-0">
                                {(i > 0 || showEllipsis || !hideBucketCrumb) && <span className="text-foreground-muted flex-shrink-0" aria-hidden="true">/</span>}
                                <button
                                    onClick={() => onNavigateToBreadcrumb(actualIndex)}
                                    className={`truncate max-w-[80px] sm:max-w-[180px] ${isLast ? 'font-medium text-foreground' : 'text-foreground-muted hover:text-foreground'}`}
                                    title={part}
                                    aria-label={`Navigate to folder: ${part}`}
                                    aria-current={isLast ? 'page' : undefined}
                                >
                                    {truncateText(part, 24)}
                                </button>
                            </span>
                        );
                    })}
                </nav>

                {selectedBucket && (
                    <button
                        type="button"
                        onClick={handleCopyPath}
                        className="btn btn-ghost btn-icon w-7 h-7 flex-shrink-0 text-foreground-muted hover:text-foreground"
                        title="Copy S3 path"
                        aria-label="Copy S3 path"
                    >
                        {copiedPath ? <Check className="w-3.5 h-3.5 text-accent-green" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                )}
            </div>

            {/* Right Section - Actions */}
            <div className="flex items-center gap-1.5 flex-shrink-0" role="toolbar" aria-label="File actions">
                {selectedBucket && (
                    <>
                        <button
                            onClick={onNewFolder}
                            className="btn btn-secondary h-8 px-2.5 rounded-md flex items-center gap-1.5"
                            aria-label="Create new folder"
                        >
                            <FolderPlus className="w-4 h-4" aria-hidden="true" />
                            <span className="hidden md:inline text-xs font-medium">New Folder</span>
                        </button>

                        <label
                            className={`btn btn-primary h-8 px-2.5 rounded-md flex items-center gap-1.5 select-none ${uploading || uploadDisabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                            role="button"
                            aria-label="Upload files"
                            aria-disabled={uploading || uploadDisabled}
                            title={uploading || uploadDisabled ? uploadDisabledReason : undefined}
                        >
                            <Upload className="w-4 h-4" aria-hidden="true" />
                            <span className="hidden sm:inline text-xs font-medium pointer-events-none">Upload</span>
                            <input
                                type="file"
                                multiple
                                disabled={uploading || uploadDisabled}
                                accept="*/*"
                                capture={undefined}
                                className="sr-only"
                                onChange={e => {
                                    if (uploading || uploadDisabled) {
                                        e.target.value = '';
                                        return;
                                    }
                                    if (e.target.files && e.target.files.length > 0) {
                                        const selectedFiles = Array.from(e.target.files);
                                        e.target.value = '';
                                        onUpload(selectedFiles);
                                    }
                                }}
                                aria-label="Select files to upload"
                            />
                        </label>
                    </>
                )}

                {onOpenCommandPalette && (
                    <button
                        onClick={onOpenCommandPalette}
                        className="hidden sm:inline-flex items-center gap-1.5 h-8 px-2 text-xs text-foreground-muted hover:text-foreground bg-background-tertiary hover:bg-background-hover border border-border hover:border-border-hover rounded-md transition-colors"
                        aria-label={`Open command palette (${isMac ? 'Cmd' : 'Ctrl'}+K)`}
                        title={`Command Palette (${isMac ? '⌘K' : 'Ctrl+K'})`}
                    >
                        <Search className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                        <kbd className="flex items-center gap-0.5 text-[11px] font-medium" aria-hidden="true">
                            <span>{isMac ? '⌘' : 'Ctrl'}</span>
                            <span>K</span>
                        </kbd>
                    </button>
                )}

                <button
                    onClick={handleRefresh}
                    disabled={!selectedBucket || loading}
                    className="btn btn-ghost btn-icon w-8 h-8"
                    aria-label={loading ? 'Refreshing...' : 'Refresh file list'}
                    title="Refresh"
                >
                    <RefreshCw className={`w-4 h-4 ${isSpinning ? 'animate-spin-once' : ''}`} aria-hidden="true" />
                </button>
            </div>
        </header>
    );
}
