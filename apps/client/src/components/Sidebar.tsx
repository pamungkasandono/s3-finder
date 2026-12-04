import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
    Database,
    Plus,
    Trash2,
    Copy,
    Check,
    Settings,
    LogOut,
    Sun,
    Moon,
    PanelLeftClose,
    PanelLeft,
    X,
    RefreshCw,
    ArrowDownCircle,
    ChevronUp,
} from 'lucide-react';
import type { Bucket, DesktopUpdateState } from '../types';
import type { Connection } from '../api';
import { useDebounce } from '../hooks/useDebounce';
import { UI_DELAYS } from '../constants';

interface SidebarProps {
    buckets: Bucket[];
    selectedBucket: string | null;
    loading: boolean;
    sidebarOpen: boolean;
    collapsed: boolean;
    onToggleCollapse: () => void;
    connections?: Connection[];
    activeConnection?: Connection | null;
    onSwitchConnection?: (id: number) => void;
    connectionSwitchDisabled?: boolean;
    connectionSwitchDisabledReason?: string;
    lockedBucket?: string | null;
    pinnedBucket?: string;
    theme: 'dark' | 'light';
    onToggleTheme: () => void;
    onBucketSelect: (name: string) => void;
    onNewBucket: () => void;
    onDeleteBucket: (name: string) => void;
    onCloseSidebar: () => void;
    onNavigateHome: () => void;
    onOpenConnections?: () => void;
    updateState?: DesktopUpdateState | null;
    onOpenUpdateModal?: () => void;
    onLogout?: () => void;
}

const EXPANDED_WIDTH = 240;
const COLLAPSED_WIDTH = 48;

export function Sidebar({
    buckets,
    selectedBucket,
    loading,
    sidebarOpen,
    collapsed,
    onToggleCollapse,
    connections = [],
    activeConnection,
    onSwitchConnection,
    connectionSwitchDisabled = false,
    connectionSwitchDisabledReason,
    lockedBucket = null,
    pinnedBucket,
    theme,
    onToggleTheme,
    onBucketSelect,
    onNewBucket,
    onDeleteBucket,
    onCloseSidebar,
    onNavigateHome,
    onOpenConnections,
    updateState,
    onOpenUpdateModal,
    onLogout,
}: SidebarProps) {
    const [copiedBucket, setCopiedBucket] = useState<string | null>(null);
    const [bucketFilter, setBucketFilter] = useState('');
    const [switcherOpen, setSwitcherOpen] = useState(false);
    const switcherRef = useRef<HTMLDivElement>(null);

    const debouncedFilter = useDebounce(bucketFilter, UI_DELAYS.SEARCH_DEBOUNCE);

    useEffect(() => {
        if (connectionSwitchDisabled) {
            setSwitcherOpen(false);
        }
    }, [connectionSwitchDisabled]);

    useEffect(() => {
        if (!switcherOpen) return;
        const handleOutside = (e: MouseEvent) => {
            if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
                setSwitcherOpen(false);
            }
        };
        const handleEsc = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setSwitcherOpen(false);
        };
        window.addEventListener('mousedown', handleOutside);
        window.addEventListener('keydown', handleEsc);
        return () => {
            window.removeEventListener('mousedown', handleOutside);
            window.removeEventListener('keydown', handleEsc);
        };
    }, [switcherOpen]);

    const filteredBuckets = useMemo(() =>
        buckets.filter(b => !debouncedFilter.trim() || b.name.toLowerCase().includes(debouncedFilter.toLowerCase())),
        [buckets, debouncedFilter]
    );

    const handleCopyBucketName = useCallback(async (e: React.MouseEvent, bucketName: string) => {
        e.stopPropagation();
        try {
            await navigator.clipboard.writeText(bucketName);
            setCopiedBucket(bucketName);
            setTimeout(() => setCopiedBucket(null), 2000);
        } catch {
            try {
                const textArea = document.createElement('textarea');
                textArea.value = bucketName;
                textArea.style.position = 'fixed';
                textArea.style.opacity = '0';
                document.body.appendChild(textArea);
                textArea.select();
                document.execCommand('copy');
                document.body.removeChild(textArea);
                setCopiedBucket(bucketName);
                setTimeout(() => setCopiedBucket(null), 2000);
            } catch { /* ignore */ }
        }
    }, []);

    const isResumable = Boolean(
        updateState?.canResume && (updateState.status === 'error' || updateState.status === 'available')
    );
    const resumeLabel =
        updateState?.progress?.percent !== undefined
            ? `Resume Update (${updateState.progress.percent}%)`
            : 'Resume Update';
    const isUpdateHighlighted =
        updateState?.status === 'available' ||
        updateState?.status === 'downloaded' ||
        isResumable;

    // ── Expanded content (shared between desktop and mobile) ──
    const renderExpanded = (idPrefix: 'desktop' | 'mobile') => (
        <>
            {/* Header (h-12 aligned with main Header) */}
            <div className="h-12 flex items-center justify-between pl-3.5 pr-1.5 border-b border-border flex-shrink-0">
                <div className="flex items-center gap-2 cursor-pointer transition-opacity hover:opacity-80" onClick={onNavigateHome} role="button" tabIndex={collapsed ? -1 : 0} onKeyDown={(e) => e.key === 'Enter' && onNavigateHome()}>
                    <img src="/s3Finder.png" alt="S3 Finder logo" className="w-6 h-6 rounded-md object-cover" />
                    <span className="font-semibold text-sm whitespace-nowrap">S3 Finder</span>
                </div>
                <div className="flex items-center">
                    <button onClick={onToggleTheme} className="p-2 text-foreground-muted hover:text-foreground transition-colors rounded-md" tabIndex={collapsed ? -1 : 0} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
                        {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                    </button>
                    <button onClick={onToggleCollapse} className="p-2 text-foreground-muted hover:text-foreground transition-colors hidden md:flex items-center justify-center rounded-md" aria-label="Collapse sidebar" title="Collapse sidebar">
                        <PanelLeftClose className="w-4 h-4" />
                    </button>
                    <button onClick={onCloseSidebar} className="p-2 text-foreground-muted hover:text-foreground transition-colors flex md:hidden items-center justify-center rounded-md" aria-label="Close sidebar">
                        <X className="w-4 h-4" />
                    </button>
                </div>
            </div>

            {/* Filter Buckets (always dedicated to buckets) */}
            <div className="px-2.5 pt-2.5 pb-1 flex-shrink-0">
                <input
                    id={`${idPrefix}-bucket-search`}
                    type="search"
                    name="bucket-search"
                    placeholder="Filter buckets…"
                    value={bucketFilter}
                    onChange={e => setBucketFilter(e.target.value)}
                    className="input h-8 text-xs !rounded-md"
                    tabIndex={collapsed ? -1 : 0}
                    aria-label="Filter buckets"
                    autoComplete="off"
                    spellCheck="false"
                    enterKeyHint="search"
                />
            </div>

            {/* Buckets header */}
            <div className="flex items-center justify-between pl-[18px] pr-1.5 py-1.5 flex-shrink-0">
                <span className="text-[11px] font-semibold text-foreground-muted uppercase tracking-wider" id={`${idPrefix}-buckets-heading`}>Buckets</span>
                {!pinnedBucket && (
                    <button onClick={onNewBucket} className="create-bucket-btn p-1.5 text-foreground-secondary hover:text-foreground hover:bg-background-hover transition-colors" tabIndex={collapsed ? -1 : 0} aria-label="Create new bucket" title="New Bucket">
                        <Plus className="w-3.5 h-3.5" />
                    </button>
                )}
            </div>

            {/* Buckets list */}
            <div className="flex-1 overflow-y-auto px-2.5 min-h-0 bucket-scrollable" role="list" aria-labelledby={`${idPrefix}-buckets-heading`}>
                <div className="space-y-px">
                    {filteredBuckets.map((bucket, i) => (
                        <div
                            key={bucket.name}
                            className={`sidebar-item group ${i < 15 ? 'stagger-item ' : ''}h-8 !rounded-md ${selectedBucket === bucket.name ? 'active' : ''}`}
                            style={i < 15 ? { animationDelay: `${i * 25}ms` } : undefined}
                            onClick={() => onBucketSelect(bucket.name)}
                            onKeyDown={(e) => e.key === 'Enter' && onBucketSelect(bucket.name)}
                            role="listitem"
                            tabIndex={collapsed ? -1 : 0}
                            aria-selected={selectedBucket === bucket.name}
                            aria-label={`Bucket: ${bucket.name}`}
                        >
                            <Database className="sidebar-icon w-3.5 h-3.5 flex-shrink-0" />
                            <span className="flex-1 truncate text-xs">{bucket.name}</span>
                            <div className="flex items-center gap-0.5 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                                <button onClick={e => handleCopyBucketName(e, bucket.name)} className="flex items-center justify-center w-6 h-6 rounded text-foreground-secondary hover:text-accent-purple active:scale-95 transition-all" tabIndex={collapsed ? -1 : 0} aria-label={`Copy: ${bucket.name}`}>
                                    {copiedBucket === bucket.name ? <Check className="w-3 h-3 text-accent-green" /> : <Copy className="w-3 h-3" />}
                                </button>
                                {!pinnedBucket && (
                                    <button
                                        onClick={e => {
                                            e.stopPropagation();
                                            if (lockedBucket === bucket.name) return;
                                            onDeleteBucket(bucket.name);
                                        }}
                                        disabled={lockedBucket === bucket.name}
                                        title={lockedBucket === bucket.name ? 'Cannot delete bucket while an upload to it is in progress' : undefined}
                                        className="flex items-center justify-center w-6 h-6 rounded text-foreground-secondary hover:text-accent-red active:scale-95 transition-all disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-foreground-secondary"
                                        tabIndex={collapsed ? -1 : 0}
                                        aria-label={`Delete: ${bucket.name}`}
                                    >
                                        <Trash2 className="w-3 h-3" />
                                    </button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
                {filteredBuckets.length === 0 && !loading && (
                    <div className="py-8 text-center"><p className="text-xs text-foreground-muted">{debouncedFilter ? 'No matching buckets' : 'No buckets'}</p></div>
                )}
            </div>

            {/* Bottom section */}
            <div className="flex-shrink-0 border-t border-border px-2.5 py-1.5 pb-safe">
                {onOpenConnections && (
                    <div className="relative" ref={idPrefix === 'desktop' ? switcherRef : undefined}>
                        <button
                            type="button"
                            disabled={connectionSwitchDisabled}
                            title={connectionSwitchDisabled ? connectionSwitchDisabledReason : undefined}
                            onClick={() => {
                                if (connectionSwitchDisabled) return;
                                if (connections.length > 0 && onSwitchConnection && idPrefix === 'desktop') {
                                    setSwitcherOpen(prev => !prev);
                                } else {
                                    onOpenConnections();
                                }
                            }}
                            className="w-full flex items-center gap-2 h-8 px-2.5 text-foreground-muted hover:text-foreground text-xs transition-colors cursor-pointer rounded-md hover:bg-background-hover disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:text-foreground-muted disabled:hover:bg-transparent"
                            tabIndex={collapsed ? -1 : 0}
                            aria-expanded={idPrefix === 'desktop' ? switcherOpen : undefined}
                            aria-label="Switch or manage connections"
                        >
                            <Settings className="w-3.5 h-3.5 flex-shrink-0" />
                            <span className="flex-1 truncate text-left">{activeConnection?.name || 'Connections'}</span>
                            {connections.length > 0 && onSwitchConnection && idPrefix === 'desktop' && (
                                <ChevronUp className={`w-3.5 h-3.5 flex-shrink-0 transition-transform ${switcherOpen ? 'rotate-180' : ''}`} />
                            )}
                        </button>

                        {switcherOpen && idPrefix === 'desktop' && (
                            <div className="absolute left-0 right-0 bottom-full mb-1 z-40 rounded-md border border-border bg-background-secondary shadow-xl py-1 max-h-64 overflow-y-auto">
                                {connections.map((conn) => {
                                    const isActive = conn.id === activeConnection?.id;
                                    return (
                                        <button
                                            key={conn.id}
                                            type="button"
                                            onClick={() => {
                                                setSwitcherOpen(false);
                                                if (!isActive) onSwitchConnection?.(conn.id);
                                            }}
                                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs text-left hover:bg-background-hover transition-colors ${isActive ? 'text-foreground font-medium bg-background-tertiary/60' : 'text-foreground-secondary'}`}
                                        >
                                            <span className="truncate">{conn.name}</span>
                                            {isActive && <Check className="w-3.5 h-3.5 text-accent-purple flex-shrink-0" />}
                                        </button>
                                    );
                                })}
                                <div className="my-1 border-t border-border" />
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSwitcherOpen(false);
                                        onOpenConnections();
                                    }}
                                    className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs text-foreground-muted hover:text-foreground hover:bg-background-hover transition-colors"
                                >
                                    <Settings className="w-3.5 h-3.5 flex-shrink-0" />
                                    <span>Manage connections…</span>
                                </button>
                            </div>
                        )}
                    </div>
                )}
                {onOpenUpdateModal && (
                    <button
                        onClick={onOpenUpdateModal}
                        className={`w-full flex items-center gap-2 h-8 px-2.5 text-xs transition-colors cursor-pointer rounded-md hover:bg-background-hover ${
                            isUpdateHighlighted
                                ? 'text-accent-pink hover:text-accent-pink/80 font-medium'
                                : 'text-foreground-muted hover:text-foreground'
                        }`}
                        tabIndex={collapsed ? -1 : 0}
                    >
                        {updateState?.status === 'checking' || updateState?.status === 'downloading' ? (
                            <RefreshCw className="w-3.5 h-3.5 flex-shrink-0 animate-spin" />
                        ) : isUpdateHighlighted ? (
                            <ArrowDownCircle className="w-3.5 h-3.5 flex-shrink-0" />
                        ) : (
                            <RefreshCw className="w-3.5 h-3.5 flex-shrink-0" />
                        )}
                        <span className="flex-1 truncate text-left">
                            {isResumable
                                ? resumeLabel
                                : updateState?.status === 'available' && updateState.latestVersion
                                  ? `Update v${updateState.latestVersion}`
                                  : updateState?.status === 'downloaded'
                                    ? 'Restart to Update'
                                    : updateState?.status === 'downloading'
                                      ? `Updating… ${updateState.progress?.percent ?? 0}%`
                                      : updateState?.status === 'checking'
                                        ? 'Checking updates…'
                                        : 'Check for Updates'}
                        </span>
                        {updateState?.currentVersion && !isUpdateHighlighted && (
                            <span className="text-[10px] font-mono text-foreground-muted">v{updateState.currentVersion}</span>
                        )}
                    </button>
                )}
                {onLogout && (
                    <button onClick={onLogout} className="w-full flex items-center gap-2 h-8 px-2.5 text-foreground-muted hover:text-accent-red text-xs transition-colors cursor-pointer rounded-md hover:bg-background-hover" tabIndex={collapsed ? -1 : 0}>
                        <LogOut className="w-3.5 h-3.5 flex-shrink-0" />
                        <span>Logout</span>
                    </button>
                )}
            </div>
        </>
    );

    // ── Collapsed icon strip content ──
    const collapsedContent = (
        <div className="flex flex-col items-center h-full py-1.5 gap-0.5">
            <button onClick={onToggleCollapse} className="w-8 h-8 flex items-center justify-center text-foreground-muted hover:text-foreground transition-colors flex-shrink-0 rounded-md" aria-label="Expand sidebar" title="Expand sidebar">
                <PanelLeft className="w-4 h-4" />
            </button>
            <button onClick={onNavigateHome} className="w-8 h-8 flex items-center justify-center my-0.5 flex-shrink-0" aria-label="Home" title="S3 Finder">
                <img src="/s3Finder.png" alt="S3 Finder" className="w-6 h-6 rounded-md object-cover" />
            </button>
            {!pinnedBucket && (
                <button onClick={onNewBucket} className="w-8 h-8 flex items-center justify-center text-foreground-muted hover:text-foreground transition-colors flex-shrink-0 rounded-md" aria-label="Create bucket" title="Create bucket">
                    <Plus className="w-3.5 h-3.5" />
                </button>
            )}
            <div className="w-5 h-px bg-border my-0.5 flex-shrink-0" />
            <div className="flex-1 flex flex-col items-center gap-px overflow-y-auto min-h-0 bucket-scrollable w-full px-1">
                {buckets.map(bucket => (
                    <button
                        key={bucket.name}
                        onClick={() => onBucketSelect(bucket.name)}
                        className={`w-8 h-8 flex items-center justify-center rounded-md transition-colors flex-shrink-0 ${
                            selectedBucket === bucket.name ? 'text-accent-pink bg-accent-pink/10' : 'text-foreground-muted hover:text-foreground'
                        }`}
                        aria-label={`Bucket: ${bucket.name}`}
                        title={bucket.name}
                    >
                        <Database className="w-3.5 h-3.5" />
                    </button>
                ))}
            </div>
            <div className="w-5 h-px bg-border my-0.5 flex-shrink-0" />
            <button onClick={onToggleTheme} className="w-8 h-8 flex items-center justify-center text-foreground-muted hover:text-foreground transition-colors flex-shrink-0 rounded-md" aria-label={theme === 'dark' ? 'Light mode' : 'Dark mode'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            {onOpenConnections && (
                <button
                    onClick={onOpenConnections}
                    disabled={connectionSwitchDisabled}
                    className="w-8 h-8 flex items-center justify-center text-foreground-muted hover:text-foreground transition-colors flex-shrink-0 rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
                    aria-label="Connections"
                    title={connectionSwitchDisabled && connectionSwitchDisabledReason ? connectionSwitchDisabledReason : (activeConnection?.name || 'Connections')}
                >
                    <Settings className="w-3.5 h-3.5" />
                </button>
            )}
            {onOpenUpdateModal && (
                <button
                    onClick={onOpenUpdateModal}
                    className={`relative w-8 h-8 flex items-center justify-center transition-colors flex-shrink-0 rounded-md ${
                        isUpdateHighlighted
                            ? 'text-accent-pink hover:text-accent-pink/80'
                            : 'text-foreground-muted hover:text-foreground'
                    }`}
                    aria-label="Check for Updates"
                    title={
                        isResumable
                            ? resumeLabel
                            : updateState?.status === 'downloading'
                              ? `Updating… ${updateState.progress?.percent ?? 0}%`
                              : updateState?.status === 'available' && updateState.latestVersion
                                ? `Update available: v${updateState.latestVersion}`
                                : updateState?.status === 'downloaded'
                                  ? 'Restart to install update'
                                  : 'Check for Updates'
                    }
                >
                    {updateState?.status === 'checking' || updateState?.status === 'downloading' ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : isUpdateHighlighted ? (
                        <>
                            <ArrowDownCircle className="w-3.5 h-3.5" />
                            <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-accent-pink" />
                        </>
                    ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                    )}
                </button>
            )}
            {onLogout && (
                <button onClick={onLogout} className="w-8 h-8 flex items-center justify-center text-foreground-muted hover:text-accent-red transition-colors flex-shrink-0 rounded-md" aria-label="Logout" title="Logout">
                    <LogOut className="w-3.5 h-3.5" />
                </button>
            )}
        </div>
    );

    return (
        <>
            {/* Mobile overlay backdrop */}
            {sidebarOpen && (
                <div className="fixed inset-0 bg-black/50 z-40 md:hidden" onClick={onCloseSidebar} />
            )}

            <aside
                className="hidden md:block relative border-r border-border bg-background-secondary flex-shrink-0 overflow-hidden"
                style={{
                    width: collapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH,
                    transition: 'width 240ms cubic-bezier(0.4, 0, 0.2, 1)',
                }}
                role="navigation"
                aria-label="Sidebar navigation"
            >
                <div
                    className="absolute inset-0"
                    style={{
                        opacity: collapsed ? 1 : 0,
                        pointerEvents: collapsed ? 'auto' : 'none',
                        transition: collapsed ? 'opacity 180ms ease 80ms' : 'opacity 120ms ease',
                    }}
                >
                    {collapsedContent}
                </div>

                <div
                    className="h-full flex flex-col"
                    style={{
                        width: EXPANDED_WIDTH,
                        opacity: collapsed ? 0 : 1,
                        pointerEvents: collapsed ? 'none' : 'auto',
                        transition: collapsed ? 'opacity 120ms ease' : 'opacity 180ms ease 80ms',
                    }}
                >
                    {renderExpanded('desktop')}
                </div>
            </aside>

            <aside
                className={`md:hidden flex flex-col w-[260px] sm:w-[240px] border-r border-border bg-background-secondary fixed inset-y-0 left-0 z-50 transition-transform duration-200 ease-in-out ${
                    sidebarOpen ? 'translate-x-0' : '-translate-x-full'
                }`}
                role="navigation"
                aria-label="Sidebar navigation"
            >
                {renderExpanded('mobile')}
            </aside>
        </>
    );
}
