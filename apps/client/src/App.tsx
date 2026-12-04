import { useState, useEffect, useCallback, useRef, useMemo, lazy, Suspense } from 'react';
import { useDropzone } from 'react-dropzone';
import { Folder, Database, X, Search } from 'lucide-react';
import * as api from './api';
import type { Bucket, S3Object, ToastState, SortField, SortDirection, DesktopUpdateState, DesktopDownloadState } from './types';
import { getFileName, getParentPrefix, isPreviewable, triggerDownload } from './utils/fileUtils';
import { formatBytes } from './utils/formatters';
import { normalizeBucketName, validateBucketName } from './utils/validation';
import { resolveUploadConflicts, generateUniqueName, hasNameConflict } from './utils/uniqueName';
import { runBatchUpload } from './utils/batchUpload';
import {
  isBucketLockedByUpload,
  isObjectLockedByUpload,
  hasAnyLockedObject,
  type UploadTarget,
} from './utils/transferGuards';
import { useNetworkStatus } from './hooks/useNetworkStatus';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { FileTable } from './components/FileTable';
import { InspectorPanel } from './components/InspectorPanel';
import { EmptyState } from './components/EmptyState';
import { Spinner } from './components/Spinner';
import { Toast } from './components/Toast';
import { UploadProgress } from './components/UploadProgress';
import { DropOverlay } from './components/DropOverlay';
import { ErrorBanner } from './components/ErrorBanner';
import { OfflineIndicator } from './components/OfflineIndicator';
const CreateBucketModal = lazy(() => import('./components/modals/CreateBucketModal').then(m => ({ default: m.CreateBucketModal })));
const CreateFolderModal = lazy(() => import('./components/modals/CreateFolderModal').then(m => ({ default: m.CreateFolderModal })));
const RenameModal = lazy(() => import('./components/modals/RenameModal').then(m => ({ default: m.RenameModal })));
const DeleteModal = lazy(() => import('./components/modals/DeleteModal').then(m => ({ default: m.DeleteModal })));
const DeleteBucketModal = lazy(() => import('./components/modals/DeleteBucketModal').then(m => ({ default: m.DeleteBucketModal })));
const CommandPalette = lazy(() => import('./components/CommandPalette').then(m => ({ default: m.CommandPalette })));
const LoginPage = lazy(() => import('./components/LoginPage').then(m => ({ default: m.LoginPage })));
const SetupPage = lazy(() => import('./components/SetupPage').then(m => ({ default: m.SetupPage })));
const ConnectionManager = lazy(() => import('./components/ConnectionManager').then(m => ({ default: m.ConnectionManager })));
const WelcomeMessage = lazy(() => import('./components/WelcomeMessage').then(m => ({ default: m.WelcomeMessage })));
const FilePreviewModal = lazy(() => import('./components/FilePreviewModal').then(m => ({ default: m.FilePreviewModal })));
const UpdateModal = lazy(() => import('./components/modals/UpdateModal').then(m => ({ default: m.UpdateModal })));
import { BatchActionsBar } from './components/BatchActionsBar';
import { STORAGE_KEYS, PAGINATION } from './constants';
import type { Connection, FolderCount } from './api';

export default function App() {
  // Auth state
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [lockReason, setLockReason] = useState<'sleep' | null>(null);
  const authenticatedRef = useRef(false);

  useEffect(() => {
    authenticatedRef.current = authenticated === true;
  }, [authenticated]);

  // Connection state
  const [connections, setConnections] = useState<Connection[]>([]);
  const [activeConnection, setActiveConnection] = useState<Connection | null>(null);
  const [showConnectionManager, setShowConnectionManager] = useState(false);

  // Network status
  const networkStatus = useNetworkStatus();

  // Bucket/Object state
  const [buckets, setBuckets] = useState<Bucket[]>([]);
  const [selectedBucket, setSelectedBucket] = useState<string | null>(null);
  const [objects, setObjects] = useState<S3Object[]>([]);
  const [currentPath, setCurrentPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadFileLabel, setUploadFileLabel] = useState<string | undefined>(undefined);
  const [uploadDetailText, setUploadDetailText] = useState<string | undefined>(undefined);
  const [uploadFailedCount, setUploadFailedCount] = useState(0);
  const [uploadCancelling, setUploadCancelling] = useState(false);
  const uploadingRef = useRef(false);
  const uploadSessionRef = useRef(0);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [activeUploadTarget, setActiveUploadTarget] = useState<UploadTarget | null>(null);
  const activeUploadTargetRef = useRef<UploadTarget | null>(null);
  const [inspectedObject, setInspectedObject] = useState<S3Object | null>(null);
  // True while the server expands a zip selection; the browser's own download UI takes over after
  const [preparingZip, setPreparingZip] = useState(false);
  const preparingZipRef = useRef(false);
  const [downloadPending, setDownloadPending] = useState(false);
  const downloadPendingRef = useRef(false);
  const downloadPendingTimerRef = useRef<number | null>(null);
  const [desktopDownloads, setDesktopDownloads] = useState<DesktopDownloadState>({ activeCount: 0, items: [] });
  const desktopDownloadCountRef = useRef(0);
  const desktopDownloadsApi = window.s3FinderDesktop?.downloads;
  const [toast, setToast] = useState<ToastState | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Persisted to localStorage so the sidebar remembers its state across sessions
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    return localStorage.getItem(STORAGE_KEYS.SIDEBAR_COLLAPSED) === 'true';
  });

  // Pagination state
  const nextTokenRef = useRef<string | undefined>();
  const cancelLoadAllRef = useRef(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [loadAllLimitReached, setLoadAllLimitReached] = useState(false);
  const [folderCount, setFolderCount] = useState<FolderCount | null>(null);
  const [countingFolder, setCountingFolder] = useState(false);

  // Modal state
  const [showNewBucket, setShowNewBucket] = useState(false);
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [updateState, setUpdateState] = useState<DesktopUpdateState | null>(null);
  const desktopUpdater = window.s3FinderDesktop?.updater;

  useEffect(() => {
    if (!desktopUpdater) return;
    let mounted = true;
    desktopUpdater.getState().then((s) => {
      if (mounted) setUpdateState(s);
    }).catch(() => {});
    const unsubscribe = desktopUpdater.onStateChange((next) => {
      if (mounted) setUpdateState(next);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [desktopUpdater]);

  const handleOpenUpdateModal = useCallback(() => {
    setShowUpdateModal(true);
    const shouldCheck =
      !updateState ||
      updateState.status === 'idle' ||
      (updateState.status === 'error' && !updateState.canResume);
    if (desktopUpdater && shouldCheck) {
      desktopUpdater.checkForUpdates().catch(() => {});
    }
  }, [desktopUpdater, updateState]);
  const [showRename, setShowRename] = useState<S3Object | null>(null);
  const [showDelete, setShowDelete] = useState<S3Object | null>(null);
  const [showDeleteBucket, setShowDeleteBucket] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [showCommandPalette, setShowCommandPalette] = useState(false);

  // Selection state for batch operations
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  // Search state — when a bucket is selected, search finds files inside it (or current folder)
  const [searchResults, setSearchResults] = useState<S3Object[] | null>(null);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searchScanned, setSearchScanned] = useState(0);
  const [searchNextToken, setSearchNextToken] = useState<string | undefined>(undefined);
  const [searching, setSearching] = useState(false);
  const searchAbortRef = useRef<(() => void) | null>(null);

  // Sort state
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');

  // Preview state
  const [previewObject, setPreviewObject] = useState<S3Object | null>(null);
  const [batchPreviewObjects, setBatchPreviewObjects] = useState<S3Object[]>([]);
  const [batchPreviewStartIndex, setBatchPreviewStartIndex] = useState(0);

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME);
    return (saved === 'light' || saved === 'dark') ? saved : 'dark';
  });

  const toggleTheme = useCallback(() => {
    setTheme(prev => prev === 'dark' ? 'light' : 'dark');
  }, []);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const navigationStateRef = useRef<{ bucket: string | null; path: string }>({ bucket: null, path: '' });

  // Check auth on mount
  useEffect(() => {
    checkAuth();
  }, []);

  async function checkAuth() {
    try {
      const status = await api.getAuthStatus();
      setAuthenticated(status.authenticated);
      setConfigured(status.configured);
      if (status.authenticated) {
        loadActiveConnection();
      }
    } catch (err) {
      setAuthenticated(false);
    } finally {
      setCheckingAuth(false);
    }
  }

  async function loadActiveConnection() {
    try {
      const [conn, connList] = await Promise.all([
        api.getActiveConnection(),
        api.listConnections().catch(() => [] as Connection[]),
      ]);
      setActiveConnection(conn);
      setConnections(connList);
      if (conn) {
        if (conn.bucket) {
          // Single-bucket connection (e.g., GCS): skip listBuckets, auto-select
          setBuckets([{ name: conn.bucket }]);
          setSelectedBucket(conn.bucket);
        } else {
          loadBuckets();
        }
      }
    } catch (err) {
      console.error('Failed to load active connection:', err);
    }
  }

  const clearDownloadPending = useCallback(() => {
    if (downloadPendingTimerRef.current !== null) {
      clearTimeout(downloadPendingTimerRef.current);
      downloadPendingTimerRef.current = null;
    }
    downloadPendingRef.current = false;
    setDownloadPending(false);
  }, []);

  const armDownloadPending = useCallback(() => {
    if (downloadPendingTimerRef.current !== null) {
      clearTimeout(downloadPendingTimerRef.current);
    }
    downloadPendingRef.current = true;
    setDownloadPending(true);
    // Fallback timeout ensures handoff lock self-clears if Electron blocks or skips a download.
    downloadPendingTimerRef.current = window.setTimeout(() => {
      downloadPendingTimerRef.current = null;
      downloadPendingRef.current = false;
      setDownloadPending(false);
    }, 1500);
  }, []);

  useEffect(() => {
    if (!desktopDownloadsApi) return;
    let mounted = true;
    desktopDownloadsApi.getState().then((next) => {
      if (!mounted) return;
      desktopDownloadCountRef.current = next.activeCount;
      setDesktopDownloads(next);
      if (next.activeCount > 0) {
        clearDownloadPending();
      }
    }).catch(() => {});

    const unsubscribe = desktopDownloadsApi.onStateChange((next) => {
      if (!mounted) return;
      desktopDownloadCountRef.current = next.activeCount;
      setDesktopDownloads(next);
      if (next.activeCount > 0) {
        clearDownloadPending();
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
      clearDownloadPending();
    };
  }, [desktopDownloadsApi, clearDownloadPending]);

  const isDownloadActiveSync = useCallback(() => {
    return (
      preparingZipRef.current ||
      desktopDownloadCountRef.current > 0 ||
      downloadPendingRef.current
    );
  }, []);

  const isDownloading = preparingZip || desktopDownloads.activeCount > 0 || downloadPending;
  const isTransferActive = uploading || isDownloading;

  const abortActiveUpload = useCallback(() => {
    uploadSessionRef.current += 1;
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    uploadingRef.current = false;
    activeUploadTargetRef.current = null;
    setActiveUploadTarget(null);
    setUploading(false);
    setUploadProgress(0);
    setUploadFileLabel(undefined);
    setUploadDetailText(undefined);
    setUploadFailedCount(0);
    setUploadCancelling(false);
  }, []);

  useEffect(() => {
    return () => {
      abortActiveUpload();
    };
  }, [abortActiveUpload]);

  const clearSensitiveState = useCallback(() => {
    abortActiveUpload();
    preparingZipRef.current = false;
    setPreparingZip(false);
    clearDownloadPending();
    desktopDownloadsApi?.cancelAll().catch(() => {});
    desktopDownloadCountRef.current = 0;
    setDesktopDownloads({ activeCount: 0, items: [] });
    searchAbortRef.current?.();
    searchAbortRef.current = null;
    cancelLoadAllRef.current = true;
    setAuthenticated(false);
    setBuckets([]);
    setSelectedBucket(null);
    setObjects([]);
    setCurrentPath('');
    setActiveConnection(null);
    setConnections([]);
    setSearchResults(null);
    setSearchQuery('');
    setInspectedObject(null);
    setPreviewObject(null);
    setBatchPreviewObjects([]);
    setShowConnectionManager(false);
  }, []);

  useEffect(() => {
    const unsubVault = window.s3FinderDesktop?.vault?.onLocked((payload) => {
      if (payload?.reason === 'sleep' && authenticatedRef.current) {
        setLockReason('sleep');
      }
      clearSensitiveState();
    });
    const unsubUnauthorized = api.onUnauthorized(() => {
      clearSensitiveState();
    });
    return () => {
      unsubVault?.();
      unsubUnauthorized();
    };
  }, [clearSensitiveState]);

  function handleLogin() {
    setLockReason(null);
    setAuthenticated(true);
    loadActiveConnection();
  }

  async function handleLogout() {
    try {
      await api.logout();
      setLockReason(null);
      clearSensitiveState();
    } catch (err: any) {
      showToastMsg('Logout failed', 'error');
    }
  }

  function handleVaultReset() {
    setLockReason(null);
    clearSensitiveState();
    setConfigured(false);
    showToastMsg('All local data deleted. Please set a new password.');
    checkAuth();
  }

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEYS.THEME, theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.SIDEBAR_COLLAPSED, String(sidebarCollapsed));
  }, [sidebarCollapsed]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setShowCommandPalette(true);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        setShowConnectionManager(true);
      }
      // Cmd/Ctrl + U for upload
      if ((e.metaKey || e.ctrlKey) && e.key === 'u') {
        e.preventDefault();
        if (selectedBucket && !uploadingRef.current && !isDownloadActiveSync() && fileInputRef.current) {
          fileInputRef.current.click();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedBucket]);

  const showToastMsg = (message: string, type: 'success' | 'error' = 'success') => setToast({ message, type });

  const loadBuckets = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const data = await api.listBuckets();
      setBuckets(data);
    } catch (err: any) {
      if (err.message?.includes('No active S3 connection')) {
        setShowConnectionManager(true);
      } else {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const loadObjects = useCallback(async () => {
    if (!selectedBucket) return;
    cancelLoadAllRef.current = true;
    setLoadingAll(false);
    setLoadAllLimitReached(false);
    api.cancelRequest('countObjects');
    setFolderCount(null);
    setCountingFolder(false);
    try {
      setLoading(true);
      setError(null);
      nextTokenRef.current = undefined;
      const result = await api.listObjects(selectedBucket, currentPath, 200);
      setObjects(result.objects);
      nextTokenRef.current = result.nextContinuationToken;
      setHasMore(result.isTruncated);
    } catch (err: any) {
      if (err.code !== 'CANCELLED') {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, [selectedBucket, currentPath]);

  const handleCountFolder = useCallback(async () => {
    if (!selectedBucket || countingFolder) return;
    try {
      setCountingFolder(true);
      const count = await api.countObjects(selectedBucket, currentPath);
      setFolderCount(count);
    } catch (err: any) {
      if (err.code !== 'CANCELLED') {
        showToastMsg(err.message || 'Failed to count items', 'error');
      }
    } finally {
      setCountingFolder(false);
    }
  }, [selectedBucket, currentPath, countingFolder]);

  const loadMore = useCallback(async () => {
    if (!selectedBucket || !nextTokenRef.current || loadingMore || loadingAll) return;
    try {
      setLoadingMore(true);
      const result = await api.listObjects(selectedBucket, currentPath, 200, nextTokenRef.current);
      setObjects(prev => [...prev, ...result.objects]);
      nextTokenRef.current = result.nextContinuationToken;
      setHasMore(result.isTruncated);
    } catch (err: any) {
      if (err.code !== 'CANCELLED') {
        setError(err.message);
      }
    } finally {
      setLoadingMore(false);
    }
  }, [selectedBucket, currentPath, loadingMore, loadingAll]);

  const stopLoadAll = useCallback(() => {
    cancelLoadAllRef.current = true;
    api.cancelRequest('listObjects');
  }, []);

  // Load remaining pages (up to MAX_LOAD_ALL_OBJECTS) so client-side sorting covers the whole folder.
  const loadAllObjects = useCallback(async () => {
    if (!selectedBucket || !nextTokenRef.current || loadingAll || loadingMore) return;
    cancelLoadAllRef.current = false;
    setLoadingAll(true);
    setLoadAllLimitReached(false);

    let totalLoaded = objects.length;
    try {
      while (
        nextTokenRef.current &&
        totalLoaded < PAGINATION.MAX_LOAD_ALL_OBJECTS &&
        !cancelLoadAllRef.current
      ) {
        const remaining = PAGINATION.MAX_LOAD_ALL_OBJECTS - totalLoaded;
        const pageSize = Math.min(PAGINATION.OBJECTS_PER_PAGE, remaining);
        const result = await api.listObjects(selectedBucket, currentPath, pageSize, nextTokenRef.current);
        if (cancelLoadAllRef.current) break;

        totalLoaded += result.objects.length;
        setObjects(prev => [...prev, ...result.objects]);
        nextTokenRef.current = result.nextContinuationToken;
        setHasMore(result.isTruncated);

        if (!result.isTruncated || result.objects.length === 0) break;
      }

      if (!cancelLoadAllRef.current && nextTokenRef.current && totalLoaded >= PAGINATION.MAX_LOAD_ALL_OBJECTS) {
        setLoadAllLimitReached(true);
      }
    } catch (err: any) {
      if (err.code !== 'CANCELLED') {
        setError(err.message);
      }
    } finally {
      setLoadingAll(false);
    }
  }, [selectedBucket, currentPath, loadingAll, loadingMore, objects.length]);

  useEffect(() => {
    if (selectedBucket && authenticated) loadObjects();
  }, [selectedBucket, currentPath, authenticated, loadObjects]);

  const stopSearch = useCallback(() => {
    searchAbortRef.current?.();
    searchAbortRef.current = null;
    setSearching(false);
  }, []);

  // Progressive SSE S3 search runs explicitly on Enter or clicking "Search" (or "Scan more").
  const handleDeepSearch = useCallback((continuationToken?: string) => {
    const trimmed = searchQuery.trim();
    if (!selectedBucket || trimmed.length < 3) return;
    const prefix = currentPath;

    searchAbortRef.current?.();
    searchAbortRef.current = null;

    const baseScanned = continuationToken ? searchScanned : 0;
    if (!continuationToken) {
      setSearchResults([]);
      setSearchScanned(0);
      setSearchTruncated(false);
      setSearchNextToken(undefined);
    }

    setSearching(true);
    const abort = api.searchObjectsStream(selectedBucket, trimmed, {
      prefix: prefix || undefined,
      continuationToken,
      onBatch: (batch, scanned) => {
        setSearchScanned(baseScanned + scanned);
        if (batch.length > 0) {
          setSearchResults(prev => {
            const existing = prev ?? [];
            const seen = new Set(existing.map(o => o.key));
            const next = [...existing];
            for (const item of batch) {
              if (!seen.has(item.key)) {
                seen.add(item.key);
                next.push(item);
              }
            }
            return next;
          });
        }
      },
      onDone: ({ scanned, truncated, nextContinuationToken }) => {
        searchAbortRef.current = null;
        setSearchScanned(baseScanned + scanned);
        setSearchTruncated(truncated);
        setSearchNextToken(nextContinuationToken);
        setSearching(false);
      },
      onError: (msg) => {
        searchAbortRef.current = null;
        setSearching(false);
        showToastMsg(msg || 'Search failed', 'error');
      },
    });
    searchAbortRef.current = abort;
  }, [selectedBucket, searchQuery, currentPath, searchScanned]);

  // Reset active stream & results whenever query, bucket, or folder changes.
  useEffect(() => {
    searchAbortRef.current?.();
    searchAbortRef.current = null;
    setSearchResults(null);
    setSearchTruncated(false);
    setSearchScanned(0);
    setSearchNextToken(undefined);
    setSearching(false);
  }, [searchQuery, selectedBucket, currentPath]);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.();
    };
  }, []);

  useEffect(() => {
    navigationStateRef.current = { bucket: selectedBucket, path: currentPath };
  }, [selectedBucket, currentPath]);

  // Browser history integration for folder navigation.
  // isPopState and isInitialMount refs prevent duplicate pushState calls:
  // - isPopState: when the user hits Back/Forward, we update state from the event
  //   but must NOT push a new history entry in response (that would break the stack).
  // - isInitialMount: on first render we replaceState instead of pushing, so
  //   refreshing the page doesn't create a duplicate entry.
  const isPopState = useRef(false);
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const state = event.state;
      const nextBucket = state?.bucket || null;
      const nextPath = state?.path || '';

      // Ignore no-op popstate transitions
      if (
        navigationStateRef.current.bucket === nextBucket &&
        navigationStateRef.current.path === nextPath
      ) {
        return;
      }

      isPopState.current = true;

      if (state) {
        setSelectedBucket(nextBucket);
        setCurrentPath(nextPath);
      } else {
        // No state means we're at the initial page
        setSelectedBucket(null);
        setCurrentPath('');
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Push state when bucket or path changes (but not on initial load or popstate)
  const isInitialMount = useRef(true);
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      // Replace initial state
      window.history.replaceState(
        { bucket: selectedBucket, path: currentPath },
        '',
        window.location.pathname
      );
      return;
    }

    if (isPopState.current) {
      isPopState.current = false;
      return;
    }

    // Push new state for user-initiated navigation
    window.history.pushState(
      { bucket: selectedBucket, path: currentPath },
      '',
      window.location.pathname
    );
  }, [selectedBucket, currentPath]);

  const handleCancelUpload = useCallback(() => {
    if (!uploadingRef.current || !uploadAbortRef.current) return;
    setUploadCancelling(true);
    uploadAbortRef.current.abort();
  }, []);

  // Upload flow: check connectivity first (fail fast), auto-rename colliding names,
  // and send sequential bounded batches so thousands of small files or large files
  // upload reliably without hitting HTTP timeouts or overwhelming S3.
  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    const targetBucket = selectedBucket;
    const targetPath = currentPath;
    if (!targetBucket || acceptedFiles.length === 0 || uploadingRef.current) return;

    if (isDownloadActiveSync()) {
      showToastMsg('Cannot upload while a download is in progress', 'error');
      return;
    }

    // Bail early if offline -- better UX than waiting for a timeout
    if (!networkStatus.isOnline || !networkStatus.isBackendReachable) {
      showToastMsg('Cannot upload - check your connection', 'error');
      return;
    }

    const sessionId = ++uploadSessionRef.current;
    const controller = new AbortController();
    const target: UploadTarget = { bucket: targetBucket, prefix: targetPath };
    uploadAbortRef.current = controller;
    uploadingRef.current = true;
    activeUploadTargetRef.current = target;
    setActiveUploadTarget(target);

    setUploading(true);
    setUploadProgress(0);
    setUploadCancelling(false);
    setUploadFailedCount(0);
    setUploadDetailText(undefined);
    setUploadFileLabel(
      acceptedFiles.length === 1
        ? acceptedFiles[0].name
        : `0 / ${acceptedFiles.length.toLocaleString()} files`
    );

    try {
      // Get existing file names in current folder to check for duplicates
      const existingNames = new Set(
        objects
          .filter(obj => !obj.isFolder)
          .map(obj => getFileName(obj.key))
      );

      // Resolve conflicts by generating unique names (O(N))
      const renamedFiles = resolveUploadConflicts(acceptedFiles, existingNames);
      const renamedCount = Array.from(renamedFiles.entries())
        .filter(([file, finalName]) => file.name !== finalName).length;

      const summary = await runBatchUpload({
        files: acceptedFiles,
        renamedNames: renamedFiles,
        signal: controller.signal,
        uploadBatch: (batchFiles, batchRenamed, onBatchProgress, batchSignal) =>
          api.uploadFiles(targetBucket, targetPath, batchFiles, batchRenamed, onBatchProgress, batchSignal),
        onProgress: (snapshot) => {
          if (uploadSessionRef.current !== sessionId) return;
          setUploadProgress(snapshot.percent);
          setUploadFileLabel(snapshot.fileLabel);
          setUploadFailedCount(snapshot.failedFiles);
          if (snapshot.totalBatches > 1) {
            setUploadDetailText(
              snapshot.phase === 'saving'
                ? `Batch ${snapshot.currentBatch}/${snapshot.totalBatches} · Saving to S3…`
                : `Batch ${snapshot.currentBatch}/${snapshot.totalBatches}`
            );
          } else {
            setUploadDetailText(snapshot.phase === 'saving' ? 'Saving to S3…' : undefined);
          }
        },
      });

      if (uploadSessionRef.current !== sessionId) return;

      const stillViewingTarget =
        navigationStateRef.current.bucket === targetBucket &&
        navigationStateRef.current.path === targetPath;

      if (summary.uploadedCount > 0 && stillViewingTarget) {
        loadObjects();
      }

      if (summary.cancelled) {
        const msg = summary.uploadedCount > 0
          ? `Upload cancelled (${summary.uploadedCount.toLocaleString()} uploaded)`
          : 'Upload cancelled';
        showToastMsg(msg);
      } else if (summary.fatalError) {
        const prefix = summary.uploadedCount > 0
          ? `${summary.uploadedCount.toLocaleString()} uploaded before error: `
          : '';
        showToastMsg(`${prefix}${summary.fatalError}`, 'error');
      } else if (summary.failed.length > 0) {
        if (summary.uploadedCount > 0) {
          showToastMsg(
            `Uploaded ${summary.uploadedCount.toLocaleString()} file${summary.uploadedCount > 1 ? 's' : ''}, ${summary.failed.length.toLocaleString()} failed`,
            'error'
          );
        } else {
          showToastMsg(summary.failed[0].error || 'Upload failed', 'error');
        }
      } else {
        const msg = renamedCount > 0
          ? `${summary.uploadedCount.toLocaleString()} file${summary.uploadedCount > 1 ? 's' : ''} uploaded (${renamedCount} renamed)`
          : `${summary.uploadedCount.toLocaleString()} file${summary.uploadedCount > 1 ? 's' : ''} uploaded`;
        showToastMsg(msg);
      }
    } catch (err: any) {
      if (uploadSessionRef.current !== sessionId) return;
      const errorMsg = err?.code === 'NETWORK_ERROR'
        ? 'Upload failed - connection lost'
        : err?.code === 'TIMEOUT'
          ? 'Upload timed out - file may be too large'
          : err?.message || 'Upload failed';
      showToastMsg(errorMsg, 'error');
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
      }
      if (uploadSessionRef.current === sessionId) {
        uploadingRef.current = false;
        activeUploadTargetRef.current = null;
        setActiveUploadTarget(null);
        setUploading(false);
        setUploadProgress(0);
        setUploadFileLabel(undefined);
        setUploadDetailText(undefined);
        setUploadFailedCount(0);
        setUploadCancelling(false);
      }
    }
  }, [selectedBucket, currentPath, loadObjects, objects, networkStatus.isOnline, networkStatus.isBackendReachable, isDownloadActiveSync]);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    noClick: true,
    disabled: isTransferActive,
  });

  const handleCreateBucket = async () => {
    const name = normalizeBucketName(newName);
    if (!name) return;

    const validation = validateBucketName(name, { pathStyle: activeConnection?.forcePathStyle ?? false });
    if (!validation.valid) {
      showToastMsg(validation.error || 'Invalid bucket name', 'error');
      return;
    }

    // Check if bucket already exists
    const existingBucketNames = new Set(buckets.map(b => b.name.toLowerCase()));
    if (existingBucketNames.has(name)) {
      showToastMsg(`Bucket "${name}" already exists`, 'error');
      return;
    }

    // Optimistic updates: show the new bucket in the sidebar immediately so the
    // UI feels instant, then confirm with the server. If the API call fails we
    // roll back the local state and surface an error toast.
    const newBucket: Bucket = { name, creationDate: new Date().toISOString() };
    setBuckets(prev => [...prev, newBucket].sort((a, b) => a.name.localeCompare(b.name)));
    setShowNewBucket(false);
    setNewName('');

    try {
      await api.createBucket(name);
      setSelectedBucket(name);
      showToastMsg(`Bucket "${name}" created`);
    } catch (err: any) {
      // Rollback -- revert the optimistic insert
      setBuckets(prev => prev.filter(b => b.name !== name));
      setSelectedBucket(null);
      showToastMsg(err.message || 'Failed to create bucket', 'error');
    }
  };

  const handleDeleteBucket = async (name: string) => {
    if (isBucketLockedByUpload(name, activeUploadTargetRef.current)) {
      showToastMsg('Cannot delete bucket while an upload to it is in progress', 'error');
      return;
    }

    // Same optimistic pattern: remove from UI now, rollback if the API rejects
    const previousBuckets = buckets;
    setBuckets(prev => prev.filter(b => b.name !== name));

    if (selectedBucket === name) {
      setSelectedBucket(null);
      setObjects([]);
      setCurrentPath('');
    }

    try {
      await api.deleteBucket(name);
      showToastMsg(`Bucket deleted`);
    } catch (err: any) {
      // Rollback on error
      setBuckets(previousBuckets);
      showToastMsg(err.message || 'Failed to delete bucket', 'error');
    }
  };

  const handleNavigate = useCallback((obj: S3Object) => {
    if (obj.isFolder) setCurrentPath(obj.key);
  }, []);

  const handleGoBack = () => {
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    setCurrentPath(parts.length ? parts.join('/') + '/' : '');
  };

  const handleDownload = useCallback((obj: S3Object) => {
    if (!selectedBucket) return;
    if (uploadingRef.current) {
      showToastMsg('Cannot download while an upload is in progress', 'error');
      return;
    }
    if (desktopDownloadsApi) {
      armDownloadPending();
    }
    triggerDownload(api.getProxyUrl(selectedBucket, obj.key, true), getFileName(obj.key));
  }, [selectedBucket, desktopDownloadsApi, armDownloadPending]);

  // Zip download: the server expands folders and mints a one-shot token, then the
  // browser fetches the archive as a native download -- it streams straight to
  // disk with progress in the browser's own download UI, never buffered in memory.
  const handleDownloadZip = useCallback(async (items: S3Object[]) => {
    if (!selectedBucket || items.length === 0 || preparingZipRef.current) return;

    if (uploadingRef.current) {
      showToastMsg('Cannot download while an upload is in progress', 'error');
      return;
    }

    if (!networkStatus.isOnline || !networkStatus.isBackendReachable) {
      showToastMsg('Cannot download - check your connection', 'error');
      return;
    }

    preparingZipRef.current = true;
    setPreparingZip(true);
    try {
      // Archive paths are relative to the folder being browsed. A single folder is
      // rooted at its parent instead so it unpacks as "<name>/...", and search
      // results (which can come from anywhere) keep their full bucket paths.
      const single = items.length === 1 && items[0].isFolder ? items[0] : null;
      const prefix = single ? getParentPrefix(single.key) : searchResults ? '' : currentPath;
      const { token, filename, fileCount } = await api.createZipDownload(
        selectedBucket,
        prefix,
        items.map(obj => ({ key: obj.key, isFolder: obj.isFolder }))
      );
      if (desktopDownloadsApi) {
        armDownloadPending();
      }
      triggerDownload(api.getZipUrl(selectedBucket, token), filename);
      showToastMsg(`Downloading ${filename} (${fileCount} file${fileCount !== 1 ? 's' : ''})`);
    } catch (err: any) {
      showToastMsg(err.message || 'Failed to prepare download', 'error');
    } finally {
      preparingZipRef.current = false;
      setPreparingZip(false);
    }
  }, [selectedBucket, currentPath, searchResults, networkStatus.isOnline, networkStatus.isBackendReachable, desktopDownloadsApi, armDownloadPending]);

  // "Download this folder" from the command palette
  const handleDownloadCurrentFolder = useCallback(() => {
    if (currentPath) handleDownloadZip([{ key: currentPath, size: 0, isFolder: true }]);
  }, [currentPath, handleDownloadZip]);

  // Selection handlers for batch operations
  const handleSelect = useCallback((key: string, selected: boolean) => {
    setSelectedKeys(prev => {
      const next = new Set(prev);
      if (selected) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  }, []);

  const handleSelectAll = useCallback((selected: boolean) => {
    if (selected) {
      setSelectedKeys(new Set(displayObjectsRef.current.map(obj => obj.key)));
    } else {
      setSelectedKeys(new Set());
    }
  }, []);

  // Range selection for shift+click
  const handleSelectRange = useCallback((keys: string[]) => {
    setSelectedKeys(prev => {
      const next = new Set(prev);
      keys.forEach(key => next.add(key));
      return next;
    });
  }, []);

  // Sort handler
  const handleSort = useCallback((field: SortField) => {
    if (field === sortField) {
      setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  }, [sortField]);

  const clearSelection = useCallback(() => {
    setSelectedKeys(new Set());
  }, []);

  // Clear selection when path or bucket changes
  useEffect(() => {
    clearSelection();
  }, [selectedBucket, currentPath, clearSelection]);

  // Batch delete handler
  const handleBatchDelete = async () => {
    if (selectedKeys.size === 0 || !selectedBucket) return;

    const objectsToDelete = sourceObjects.filter(obj => selectedKeys.has(obj.key));
    if (hasAnyLockedObject(selectedBucket, objectsToDelete, activeUploadTargetRef.current)) {
      showToastMsg('Cannot delete folder while an upload to it is in progress', 'error');
      return;
    }
    const keysToDelete = new Set(selectedKeys);

    // Optimistic update
    setObjects(prev => prev.filter(obj => !keysToDelete.has(obj.key)));
    clearSelection();

    try {
      const result = await api.deleteObjects(
        selectedBucket,
        objectsToDelete.map(obj => ({ key: obj.key, isFolder: obj.isFolder }))
      );

      if (result.failed.length > 0) {
        showToastMsg(`Deleted ${result.deleted.length}, ${result.failed.length} failed`, 'error');
        // Reload to get accurate state
        loadObjects();
      } else {
        showToastMsg(`Deleted ${result.deleted.length} items`);
      }
    } catch (err: any) {
      showToastMsg(err.message || 'Batch delete failed', 'error');
      loadObjects(); // Reload to restore state
    }
  };

  // Filters the selection down to only previewable file types (images, text, etc.)
  // so folders and unsupported formats are silently skipped in batch preview.
  const handleBatchPreview = useCallback(() => {
    if (selectedKeys.size === 0) return;
    const previewableFiles = objects
      .filter(obj => selectedKeys.has(obj.key) && !obj.isFolder && isPreviewable(obj.key));
    if (previewableFiles.length === 0) return;
    setBatchPreviewObjects(previewableFiles);
    setBatchPreviewStartIndex(0);
  }, [selectedKeys, objects]);

  // Selection resolved against whatever the table is showing (search results or
  // the folder listing). A lone file downloads directly; anything else -- several
  // files, or any folder -- goes out as one .zip, since browsers throttle or block
  // a burst of separate downloads and folders can't be fetched any other way.
  const selectedObjects = useMemo(() => {
    const source = searchResults ?? objects;
    return source.filter(obj => selectedKeys.has(obj.key));
  }, [searchResults, objects, selectedKeys]);

  const batchDownloadMode: 'file' | 'zip' =
    selectedObjects.length === 1 && !selectedObjects[0].isFolder ? 'file' : 'zip';

  const handleBatchDownload = () => {
    if (selectedObjects.length === 0) return;
    if (batchDownloadMode === 'file') {
      handleDownload(selectedObjects[0]);
    } else {
      handleDownloadZip(selectedObjects);
    }
  };

  // Count previewable files in selection
  const previewableSelectedCount = useMemo(() => {
    return objects.filter(obj => selectedKeys.has(obj.key) && !obj.isFolder && isPreviewable(obj.key)).length;
  }, [selectedKeys, objects]);

  const handleCreateFolder = async () => {
    if (!newName.trim() || !selectedBucket) return;

    // Get existing names to check for duplicates
    const existingNames = new Set(objects.map(obj => getFileName(obj.key)));

    // Generate unique folder name if needed
    let folderName = newName.trim();
    if (hasNameConflict(folderName, existingNames)) {
      folderName = generateUniqueName(folderName, existingNames, true);
    }

    const folderKey = currentPath + folderName + '/';

    // Optimistic update - add folder immediately
    const newFolder: S3Object = {
      key: folderKey,
      size: 0,
      isFolder: true,
    };
    setObjects(prev => [...prev, newFolder].sort((a, b) => {
      // Folders first, then alphabetical
      if (a.isFolder && !b.isFolder) return -1;
      if (!a.isFolder && b.isFolder) return 1;
      return a.key.localeCompare(b.key);
    }));
    setShowNewFolder(false);
    setNewName('');

    try {
      await api.createFolder(selectedBucket, currentPath + folderName);
      const msg = folderName !== newName.trim()
        ? `Folder created as "${folderName}"`
        : `Folder created`;
      showToastMsg(msg);
    } catch (err: any) {
      // Rollback on error
      setObjects(prev => prev.filter(obj => obj.key !== folderKey));
      showToastMsg(err.message || 'Failed to create folder', 'error');
    }
  };

  const handleRename = async () => {
    if (!showRename || !newName.trim() || !selectedBucket) return;

    if (isObjectLockedByUpload(selectedBucket, showRename.key, showRename.isFolder, activeUploadTargetRef.current)) {
      showToastMsg('Cannot rename folder while an upload to it is in progress', 'error');
      setShowRename(null);
      setNewName('');
      return;
    }

    // Get existing names (excluding the item being renamed)
    const existingNames = new Set(
      objects
        .filter(obj => obj.key !== showRename.key)
        .map(obj => getFileName(obj.key))
    );

    // Generate unique name if there's a conflict
    let finalName = newName.trim();
    const originalName = finalName;
    if (hasNameConflict(finalName, existingNames)) {
      finalName = generateUniqueName(finalName, existingNames, showRename.isFolder);
    }

    let newKey: string;
    if (showRename.isFolder) {
      const pathParts = showRename.key.split('/').filter(Boolean);
      pathParts.pop();
      const parentPath = pathParts.length > 0 ? pathParts.join('/') + '/' : '';
      newKey = parentPath + finalName + '/';
    } else {
      const lastSlash = showRename.key.lastIndexOf('/');
      const dirPath = lastSlash >= 0 ? showRename.key.substring(0, lastSlash + 1) : '';
      newKey = dirPath + finalName;
    }

    if (showRename.key === newKey) {
      setShowRename(null);
      setNewName('');
      return;
    }

    // Optimistic update - update objects list immediately
    const renamedObj = showRename;
    const previousObjects = objects;
    setObjects(prev => prev.map(obj =>
      obj.key === renamedObj.key ? { ...obj, key: newKey } : obj
    ).sort((a, b) => {
      if (a.isFolder && !b.isFolder) return -1;
      if (!a.isFolder && b.isFolder) return 1;
      return a.key.localeCompare(b.key);
    }));
    setShowRename(null);
    setNewName('');

    const msg = finalName !== originalName
      ? `Renamed to "${finalName}"`
      : `Renamed`;

    try {
      await api.renameObject(selectedBucket, renamedObj.key, newKey);
      showToastMsg(msg);
    } catch (err: any) {
      // Rollback on error
      setObjects(previousObjects);
      showToastMsg(err.message || 'Rename failed', 'error');
    }
  };

  const handleDelete = async () => {
    if (!showDelete || !selectedBucket) return;

    if (isObjectLockedByUpload(selectedBucket, showDelete.key, showDelete.isFolder, activeUploadTargetRef.current)) {
      showToastMsg('Cannot delete folder while an upload to it is in progress', 'error');
      setShowDelete(null);
      return;
    }

    // Optimistic update - remove object immediately
    const deletedObject = showDelete;
    const previousObjects = objects;
    setObjects(prev => prev.filter(obj => obj.key !== deletedObject.key));
    setShowDelete(null);

    try {
      await api.deleteObject(selectedBucket, deletedObject.key, deletedObject.isFolder);
      showToastMsg(`Deleted`);
    } catch (err: any) {
      // Rollback on error
      setObjects(previousObjects);
      showToastMsg(err.message || 'Delete failed', 'error');
    }
  };

  const handleConnectionChange = () => {
    abortActiveUpload();
    // Reset state when switching connections
    setSelectedBucket(null);
    setCurrentPath('');
    setObjects([]);
    setSearchQuery('');
    setSearchResults(null);
    setInspectedObject(null);
    loadActiveConnection();
  };

  const handleSwitchConnection = useCallback(async (id: number) => {
    if (uploadingRef.current || isDownloadActiveSync()) {
      showToastMsg('Cannot switch connections while an upload or download is in progress', 'error');
      return;
    }
    try {
      await api.activateConnection(id);
      handleConnectionChange();
    } catch (err: any) {
      showToastMsg(err.message || 'Failed to switch connection', 'error');
    }
  }, [isDownloadActiveSync]);

  useEffect(() => {
    setInspectedObject(null);
  }, [selectedBucket, currentPath]);

  // Suppress browser context menu globally except inside editable inputs
  useEffect(() => {
    const preventGlobalContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener('contextmenu', preventGlobalContextMenu);
    return () => window.removeEventListener('contextmenu', preventGlobalContextMenu);
  }, []);

  const breadcrumbs = useMemo(() => currentPath.split('/').filter(Boolean), [currentPath]);

  const handleNavigateToFolder = useCallback((folderPath: string) => {
    setSearchQuery('');
    setSearchResults(null);
    setSearchTruncated(false);
    setCurrentPath(folderPath);
  }, []);

  // When S3 search results exist, show them; otherwise show the current folder objects.
  const sourceObjects = searchResults ?? objects;

  const displayObjects = useMemo(() => {
    return [...sourceObjects].sort((a, b) => {
      if (a.isFolder && !b.isFolder) return -1;
      if (!a.isFolder && b.isFolder) return 1;

      const multiplier = sortDirection === 'asc' ? 1 : -1;

      switch (sortField) {
        case 'name':
          return multiplier * getFileName(a.key).localeCompare(getFileName(b.key), undefined, { numeric: true, sensitivity: 'base' });
        case 'size':
          return multiplier * (a.size - b.size);
        case 'lastModified': {
          const aDate = a.lastModified ? new Date(a.lastModified).getTime() : 0;
          const bDate = b.lastModified ? new Date(b.lastModified).getTime() : 0;
          return multiplier * (aDate - bDate);
        }
        default:
          return 0;
      }
    });
  }, [sourceObjects, sortField, sortDirection]);

  const handleRowClick = useCallback((obj: S3Object) => {
    setInspectedObject(obj);
  }, []);

  const handleRowDoubleClick = useCallback((obj: S3Object) => {
    if (obj.isFolder) {
      handleNavigate(obj);
      return;
    }
    if (isPreviewable(obj.key)) {
      setPreviewObject(obj);
    } else {
      handleDownload(obj);
    }
  }, [handleNavigate, handleDownload]);

  // Keyboard navigation for file table (ArrowUp/Down, Enter, Backspace, F2, Delete, Escape, Ctrl/Cmd+A)
  useEffect(() => {
    const anyModalOpen = Boolean(
      showNewBucket ||
      showNewFolder ||
      showRename ||
      showDelete ||
      showDeleteBucket ||
      previewObject ||
      batchPreviewObjects.length > 0 ||
      showConnectionManager ||
      showCommandPalette ||
      showUpdateModal
    );

    const handleTableKeys = (e: KeyboardEvent) => {
      if (!authenticated || !selectedBucket || anyModalOpen) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        if (displayObjects.length > 0) {
          e.preventDefault();
          handleSelectAll(true);
        }
        return;
      }

      if (e.key === 'Escape') {
        if (selectedKeys.size > 0) {
          setSelectedKeys(new Set());
        } else if (inspectedObject) {
          setInspectedObject(null);
        }
        return;
      }

      if (e.key === 'Backspace' && currentPath) {
        e.preventDefault();
        handleGoBack();
        return;
      }

      if (displayObjects.length === 0) return;

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const curIdx = inspectedObject
          ? displayObjects.findIndex(o => o.key === inspectedObject.key)
          : -1;
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(displayObjects.length - 1, curIdx + 1)
            : curIdx <= 0
              ? 0
              : curIdx - 1;
        setInspectedObject(displayObjects[nextIdx]);
        return;
      }

      if (!inspectedObject) return;

      if (e.key === 'Enter' && activeEl?.getAttribute('role') !== 'row') {
        e.preventDefault();
        handleRowDoubleClick(inspectedObject);
      } else if (e.key === 'F2') {
        e.preventDefault();
        if (isObjectLockedByUpload(selectedBucket, inspectedObject.key, inspectedObject.isFolder, activeUploadTargetRef.current)) {
          showToastMsg('Cannot rename folder while an upload to it is in progress', 'error');
          return;
        }
        setNewName(getFileName(inspectedObject.key));
        setShowRename(inspectedObject);
      } else if (e.key === 'Delete') {
        e.preventDefault();
        if (selectedKeys.size > 1) {
          handleBatchDelete();
        } else if (selectedKeys.size === 1) {
          const onlyKey = Array.from(selectedKeys)[0];
          const target = displayObjects.find(o => o.key === onlyKey);
          if (target) {
            if (isObjectLockedByUpload(selectedBucket, target.key, target.isFolder, activeUploadTargetRef.current)) {
              showToastMsg('Cannot delete folder while an upload to it is in progress', 'error');
              return;
            }
            setShowDelete(target);
          }
        } else {
          if (isObjectLockedByUpload(selectedBucket, inspectedObject.key, inspectedObject.isFolder, activeUploadTargetRef.current)) {
            showToastMsg('Cannot delete folder while an upload to it is in progress', 'error');
            return;
          }
          setShowDelete(inspectedObject);
        }
      }
    };

    window.addEventListener('keydown', handleTableKeys);
    return () => window.removeEventListener('keydown', handleTableKeys);
  }, [
    authenticated,
    selectedBucket,
    currentPath,
    displayObjects,
    inspectedObject,
    selectedKeys,
    showNewBucket,
    showNewFolder,
    showRename,
    showDelete,
    showDeleteBucket,
    previewObject,
    batchPreviewObjects.length,
    showConnectionManager,
    showCommandPalette,
    showUpdateModal,
    handleRowDoubleClick,
  ]);
  const isNonDefaultSort = sortField !== 'name' || sortDirection !== 'asc';
  const showPartialSortBanner = Boolean(
    selectedBucket &&
    searchResults === null &&
    !loading &&
    ((hasMore && isNonDefaultSort) || loadingAll || (loadAllLimitReached && hasMore))
  );

  const loadedCounts = useMemo(() => {
    let folders = 0;
    for (const obj of objects) {
      if (obj.isFolder) folders++;
    }
    return { folders, files: objects.length - folders, total: objects.length };
  }, [objects]);

  // Ref mirrors the latest displayObjects so event callbacks (like handleSelectAll)
  // always see current data without needing displayObjects in their dependency arrays,
  // which would re-create the callbacks on every render and break memoization downstream.
  const displayObjectsRef = useRef(displayObjects);
  displayObjectsRef.current = displayObjects;

  // Loading state - use same background as app to prevent white flash
  if (checkingAuth) {
    return (
      <div className="fixed inset-0 bg-background flex items-center justify-center" role="status" aria-live="polite">
        <div className="text-foreground-muted" aria-label="Loading application">
          <svg className="w-6 h-6 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
        </div>
      </div>
    );
  }

  // Not configured - show setup wizard
  if (configured === false) {
    return <Suspense fallback={null}><SetupPage onSetupComplete={() => {
      checkAuth();
      showToastMsg('Setup complete! Please log in.');
    }} /></Suspense>;
  }

  // Not authenticated - show login
  if (!authenticated) {
    return <Suspense fallback={null}><LoginPage onLogin={handleLogin} lockedReason={lockReason} onVaultReset={handleVaultReset} /></Suspense>;
  }

  // Authenticated - show app
  const fileTableResetKey = `${selectedBucket ?? ''}\0${currentPath}\0${searchResults !== null ? `s:${searchQuery}` : 'b'}\0${sortField}\0${sortDirection}`;
  const inspectedLockedByUpload = Boolean(
    selectedBucket &&
    inspectedObject &&
    isObjectLockedByUpload(selectedBucket, inspectedObject.key, inspectedObject.isFolder, activeUploadTarget)
  );
  const selectionLockedByUpload = Boolean(
    selectedBucket &&
    hasAnyLockedObject(selectedBucket, selectedObjects, activeUploadTarget)
  );

  return (
    <div className="h-screen flex bg-background overflow-hidden">
      {/* Skip link for accessibility */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[100] focus:bg-background focus:px-4 focus:py-2 focus:rounded-md focus:ring-2 focus:ring-accent-pink focus:text-foreground"
      >
        Skip to main content
      </a>

      <Sidebar
        buckets={buckets}
        selectedBucket={selectedBucket}
        loading={loading}
        sidebarOpen={sidebarOpen}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(c => !c)}
        connections={connections}
        activeConnection={activeConnection}
        onSwitchConnection={handleSwitchConnection}
        connectionSwitchDisabled={isTransferActive}
        connectionSwitchDisabledReason="Cannot switch connections while an upload or download is in progress"
        lockedBucket={activeUploadTarget?.bucket ?? null}
        pinnedBucket={activeConnection?.bucket ?? undefined}
        theme={theme}
        onToggleTheme={toggleTheme}
        onBucketSelect={(name) => { setSelectedBucket(name); setCurrentPath(''); setSidebarOpen(false); setSearchQuery(''); }}
        onNewBucket={() => { setNewName(''); setShowNewBucket(true); }}
        onDeleteBucket={(name) => {
          if (isBucketLockedByUpload(name, activeUploadTargetRef.current)) {
            showToastMsg('Cannot delete bucket while an upload to it is in progress', 'error');
            return;
          }
          setShowDeleteBucket(name);
        }}
        onCloseSidebar={() => setSidebarOpen(false)}
        onNavigateHome={() => { setSelectedBucket(null); setCurrentPath(''); setSidebarOpen(false); setSearchQuery(''); }}
        onOpenConnections={() => setShowConnectionManager(true)}
        updateState={updateState}
        onOpenUpdateModal={desktopUpdater ? handleOpenUpdateModal : undefined}
        onLogout={handleLogout}
      />

      <main id="main-content" className="flex-1 flex flex-col min-w-0" tabIndex={-1} {...getRootProps()}>
        <input {...getInputProps()} />

        <Header
          selectedBucket={selectedBucket}
          currentPath={currentPath}
          loading={loading}
          busy={loading || searching || loadingMore || loadingAll || countingFolder || uploading || isDownloading}
          uploading={uploading}
          uploadDisabled={isDownloading}
          uploadDisabledReason={
            isDownloading
              ? 'Upload disabled while a download is in progress'
              : uploading
                ? 'Upload already in progress'
                : undefined
          }
          onOpenSidebar={() => setSidebarOpen(true)}
          onGoBack={handleGoBack}
          onNavigateToRoot={() => setCurrentPath('')}
          onNavigateToBreadcrumb={(i) => setCurrentPath(breadcrumbs.slice(0, i + 1).join('/') + '/')}
          onRefresh={() => loadObjects()}
          onNewFolder={() => { setNewName(''); setShowNewFolder(true); }}
          onUpload={onDrop}
          onOpenCommandPalette={() => setShowCommandPalette(true)}
        />

        <ErrorBanner error={error} onDismiss={() => setError(null)} />
        <UploadProgress
          uploading={uploading}
          progress={uploadProgress}
          fileLabel={uploadFileLabel}
          detailText={uploadDetailText}
          failedCount={uploadFailedCount}
          cancelling={uploadCancelling}
          onCancel={handleCancelUpload}
        />
        {desktopDownloads.activeCount > 0 && (
          <div
            className="px-4 py-2 border-b border-border bg-background-secondary flex items-center justify-between gap-3 text-xs animate-fadeInDown"
            role="status"
            aria-live="polite"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Spinner className="w-3.5 h-3.5 text-accent-purple flex-shrink-0" label="Downloading" />
              <span className="font-medium truncate">
                {desktopDownloads.activeCount === 1
                  ? `Downloading ${desktopDownloads.items[0]?.filename || 'file'}…`
                  : `Downloading ${desktopDownloads.activeCount} files…`}
              </span>
              <span className="text-foreground-muted tabular-nums flex-shrink-0">
                {(() => {
                  const received = desktopDownloads.items.reduce((sum, item) => sum + item.receivedBytes, 0);
                  const knownTotal = desktopDownloads.items.every(item => item.totalBytes > 0)
                    ? desktopDownloads.items.reduce((sum, item) => sum + item.totalBytes, 0)
                    : 0;
                  if (knownTotal > 0) {
                    const pct = Math.min(100, Math.round((received / knownTotal) * 100));
                    return `${formatBytes(received)} / ${formatBytes(knownTotal)} (${pct}%)`;
                  }
                  return formatBytes(received);
                })()}
              </span>
            </div>
            {desktopDownloadsApi && (
              <button
                type="button"
                onClick={() => desktopDownloadsApi.cancelAll().catch(() => {})}
                className="btn btn-ghost text-xs px-2 py-1 text-accent-red hover:bg-accent-red/10 flex-shrink-0"
              >
                Cancel
              </button>
            )}
          </div>
        )}
        <DropOverlay isDragActive={isDragActive} />

        {/* Dedicated Object Search Toolbar (scoped to active breadcrumb path) */}
        {selectedBucket && activeConnection && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-1.5 border-b border-border bg-background-secondary/50 flex-shrink-0">
            <div className="flex items-center gap-2 flex-1 min-w-[220px] max-w-lg">
              <div className="flex items-center gap-2 flex-1 min-w-0 h-7 px-2.5 rounded-md border border-border bg-background hover:border-border-hover focus-within:border-accent-pink transition-colors">
                <Search className="w-3.5 h-3.5 text-foreground-muted flex-shrink-0" aria-hidden="true" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && searchQuery.trim().length >= 3) {
                      e.preventDefault();
                      handleDeepSearch();
                    } else if (e.key === 'Escape' && searchQuery) {
                      e.preventDefault();
                      setSearchQuery('');
                    }
                  }}
                  placeholder={currentPath ? `Search in /${currentPath}…` : `Search in ${selectedBucket}…`}
                  className="flex-1 min-w-0 bg-transparent border-0 outline-none text-xs text-foreground placeholder:text-foreground-muted"
                  aria-label="Search objects"
                  autoComplete="off"
                  spellCheck="false"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="text-foreground-muted hover:text-foreground flex-shrink-0"
                    aria-label="Clear object search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => handleDeepSearch()}
                disabled={searchQuery.trim().length < 3 || searching}
                className="btn btn-secondary h-7 px-3 text-xs rounded-md flex-shrink-0"
                title={searchQuery.trim().length < 3 ? 'Enter at least 3 characters to search' : 'Search recursively in current folder (Enter)'}
              >
                Search
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              {!searching && searchResults === null && searchQuery.trim().length > 0 && searchQuery.trim().length < 3 ? (
                <span className="text-foreground-muted">Enter at least 3 characters</span>
              ) : searching ? (
                <div className="flex items-center gap-2 text-foreground-secondary tabular-nums">
                  <Spinner className="w-3.5 h-3.5 text-accent-pink" label="Scanning S3" />
                  <span>
                    Scanning… {searchScanned.toLocaleString()} objects · {displayObjects.length} {displayObjects.length === 1 ? 'match' : 'matches'}
                  </span>
                  <button
                    type="button"
                    onClick={stopSearch}
                    className="text-accent-red hover:underline font-medium"
                  >
                    Stop
                  </button>
                </div>
              ) : searchResults !== null && (
                <div className="flex items-center gap-2 tabular-nums">
                  <span className="text-foreground-secondary">
                    {displayObjects.length}{searchTruncated ? '+' : ''} {displayObjects.length === 1 ? 'result' : 'results'}
                    <span className="text-foreground-muted"> (scanned {searchScanned.toLocaleString()})</span>
                  </span>
                  {searchNextToken && (
                    <button
                      type="button"
                      onClick={() => handleDeepSearch(searchNextToken)}
                      className="text-accent-purple hover:underline font-medium"
                    >
                      Scan more
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {showPartialSortBanner && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-border bg-background-secondary/40 text-xs flex-shrink-0">
              <span className="text-foreground-secondary">
                {loadingAll
                  ? `Loading remaining items… (${objects.length.toLocaleString()} loaded)`
                  : loadAllLimitReached
                    ? `Sorted within first ${objects.length.toLocaleString()} loaded items (limit reached).`
                    : `Sorted within ${objects.length.toLocaleString()} loaded items — more files in this folder aren't loaded yet.`}
              </span>
              {loadingAll ? (
                <button
                  type="button"
                  onClick={stopLoadAll}
                  className="text-accent-red hover:underline font-medium"
                >
                  Stop
                </button>
              ) : !loadAllLimitReached && (
                <button
                  type="button"
                  onClick={loadAllObjects}
                  className="text-accent-purple hover:underline font-medium"
                >
                  Load all
                </button>
              )}
            </div>
          )}
          {!activeConnection ? (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <EmptyState
                icon={Database}
                title="No connection configured"
                description="Add an S3 connection to get started"
                action={
                  <button
                    onClick={() => setShowConnectionManager(true)}
                    className="group mt-6 px-6 py-3 rounded-lg border border-dashed border-border text-foreground-secondary hover:text-accent-purple hover:border-accent-purple hover:bg-accent-purple/5 transition-all text-sm font-medium"
                  >
                    Add Connection
                  </button>
                }
              />
            </div>
          ) : !selectedBucket ? (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <EmptyState icon={Database} title="No bucket selected" description="Select a bucket from the sidebar" />
            </div>
          ) : searching && (!searchResults || displayObjects.length === 0) ? (
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
              <Spinner className="w-6 h-6 text-accent-pink" label="Searching S3" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  Searching S3 for &ldquo;{searchQuery.trim()}&rdquo;…
                </p>
                <p className="text-xs text-foreground-muted tabular-nums">
                  Scanning {currentPath ? `/${currentPath}` : 'entire bucket'} · {searchScanned.toLocaleString()} objects
                </p>
              </div>
              <button
                type="button"
                onClick={stopSearch}
                className="btn btn-secondary h-7 px-3 text-xs mt-1"
              >
                Stop
              </button>
            </div>
          ) : searchResults && displayObjects.length === 0 ? (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <EmptyState icon={Folder} title="No results" description="No files or folders match your search" />
            </div>
          ) : displayObjects.length === 0 && !loading ? (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <EmptyState icon={Folder} title="Empty folder" description="Drop files here to upload" />
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-hidden">
              <FileTable
                objects={displayObjects}
                loading={loading}
                selectedKeys={selectedKeys}
                focusedKey={inspectedObject?.key ?? null}
                onRowClick={handleRowClick}
                onRowDoubleClick={handleRowDoubleClick}
                onNavigate={handleNavigate}
                onSelect={handleSelect}
                onSelectAll={handleSelectAll}
                onSelectRange={handleSelectRange}
                sortField={sortField}
                sortDirection={sortDirection}
                onSort={handleSort}
                hasMore={hasMore}
                loadingMore={loadingMore}
                onLoadMore={loadMore}
                showPath={searchResults !== null}
                onNavigateToFolder={handleNavigateToFolder}
                resetScrollKey={fileTableResetKey}
              />
            </div>
          )}
          </div>
          {selectedBucket && inspectedObject && (
            <InspectorPanel
              bucket={selectedBucket}
              object={inspectedObject}
              showOpenContainingFolder={searchResults !== null}
              downloadDisabled={uploading || preparingZip}
              downloadDisabledReason={
                uploading
                  ? 'Download disabled while an upload is in progress'
                  : preparingZip
                    ? 'Preparing download…'
                    : undefined
              }
              mutationDisabled={inspectedLockedByUpload}
              mutationDisabledReason="Cannot rename or delete folder while an upload to it is in progress"
              onClose={() => setInspectedObject(null)}
              onOpenFolder={handleNavigate}
              onOpenContainingFolder={handleNavigateToFolder}
              onPreview={(obj) => setPreviewObject(obj)}
              onDownload={handleDownload}
              onDownloadZip={(obj) => handleDownloadZip([obj])}
              onRename={(obj) => {
                if (isObjectLockedByUpload(selectedBucket, obj.key, obj.isFolder, activeUploadTargetRef.current)) {
                  showToastMsg('Cannot rename folder while an upload to it is in progress', 'error');
                  return;
                }
                setNewName(getFileName(obj.key));
                setShowRename(obj);
              }}
              onDelete={(obj) => {
                if (isObjectLockedByUpload(selectedBucket, obj.key, obj.isFolder, activeUploadTargetRef.current)) {
                  showToastMsg('Cannot delete folder while an upload to it is in progress', 'error');
                  return;
                }
                setShowDelete(obj);
              }}
            />
          )}
        </div>

        {/* Slim Folder Item Count Bar */}
        {selectedBucket && searchResults === null && !loading && (
          <div className="h-7 px-3 sm:px-4 border-t border-border bg-background-secondary text-[11px] text-foreground-muted flex items-center flex-shrink-0">
            {!hasMore ? (
              <span className="tabular-nums truncate">
                {loadedCounts.total.toLocaleString()} {loadedCounts.total === 1 ? 'item' : 'items'}
                {loadedCounts.total > 0 && ` (${loadedCounts.folders.toLocaleString()} ${loadedCounts.folders === 1 ? 'folder' : 'folders'}, ${loadedCounts.files.toLocaleString()} ${loadedCounts.files === 1 ? 'file' : 'files'})`}
              </span>
            ) : folderCount ? (
              <span className="tabular-nums truncate">
                {folderCount.total.toLocaleString()}{folderCount.truncated ? '+' : ''} items · {objects.length.toLocaleString()} loaded
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 tabular-nums">
                <span className="inline-flex items-center gap-1.5 text-accent-yellow">
                  <span className="w-1.5 h-1.5 rounded-full bg-accent-yellow" aria-hidden="true" />
                  Partial · {objects.length.toLocaleString()}+ loaded
                </span>
                <button
                  type="button"
                  onClick={handleCountFolder}
                  disabled={countingFolder}
                  className="text-accent-purple hover:underline disabled:opacity-50 font-medium"
                >
                  {countingFolder ? 'Counting…' : 'Count'}
                </button>
              </span>
            )}
          </div>
        )}
      </main>

      {/* Live region for screen reader announcements */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {toast?.message}
      </div>

      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}

      <Suspense fallback={null}>
        <CreateBucketModal
          isOpen={showNewBucket}
          value={newName}
          onChange={setNewName}
          onClose={() => { setNewName(''); setShowNewBucket(false); }}
          onCreate={handleCreateBucket}
          forcePathStyle={activeConnection?.forcePathStyle ?? false}
        />

        <CreateFolderModal
          isOpen={showNewFolder}
          value={newName}
          onChange={setNewName}
          onClose={() => { setNewName(''); setShowNewFolder(false); }}
          onCreate={handleCreateFolder}
        />

        <RenameModal
          isOpen={!!showRename}
          value={newName}
          onChange={setNewName}
          onClose={() => { setNewName(''); setShowRename(null); }}
          onRename={handleRename}
        />

        <DeleteModal
          object={showDelete}
          onClose={() => setShowDelete(null)}
          onDelete={handleDelete}
        />

        <DeleteBucketModal
          bucketName={showDeleteBucket}
          onClose={() => setShowDeleteBucket(null)}
          onDelete={() => { handleDeleteBucket(showDeleteBucket!); setShowDeleteBucket(null); }}
        />

        <ConnectionManager
          isOpen={showConnectionManager}
          onClose={() => setShowConnectionManager(false)}
          onConnectionChange={handleConnectionChange}
          transferActive={isTransferActive}
        />

        {desktopUpdater && (
          <UpdateModal
            isOpen={showUpdateModal}
            updateState={updateState}
            onClose={() => setShowUpdateModal(false)}
            onCheckForUpdates={() => desktopUpdater.checkForUpdates()}
            onDownloadUpdate={() => desktopUpdater.downloadUpdate()}
            onCancelDownload={() => desktopUpdater.cancelDownload?.()}
            onInstallUpdate={() => desktopUpdater.installUpdate()}
            onOpenReleasePage={() => desktopUpdater.openReleasePage()}
          />
        )}

        <CommandPalette
          isOpen={showCommandPalette}
          buckets={buckets}
          selectedBucket={selectedBucket}
          currentPath={currentPath}
          canCreateBucket={!activeConnection?.bucket}
          canUpload={!isTransferActive}
          canDownloadFolder={!uploading && !preparingZip}
          canSwitchConnections={!isTransferActive}
          onClose={() => setShowCommandPalette(false)}
          onSelectBucket={(name) => { setSelectedBucket(name); setCurrentPath(''); setSearchQuery(''); }}
          onNavigateToRoot={() => setCurrentPath('')}
          onGoBack={handleGoBack}
          onRefresh={() => loadObjects()}
          onNewFolder={() => { setNewName(''); setShowNewFolder(true); }}
          onUpload={() => fileInputRef.current?.click()}
          onDownloadFolder={handleDownloadCurrentFolder}
          onOpenConnections={() => setShowConnectionManager(true)}
          onNewBucket={() => { setNewName(''); setShowNewBucket(true); }}
        />

        {/* Single file preview (from context menu) */}
        <FilePreviewModal
          object={previewObject}
          bucket={selectedBucket || ''}
          onClose={() => setPreviewObject(null)}
          onDownload={handleDownload}
          downloadDisabled={uploading}
          downloadDisabledReason="Download disabled while an upload is in progress"
        />

        {/* Batch preview (from selection bar) */}
        {batchPreviewObjects.length > 0 && (
          <FilePreviewModal
            object={null}
            bucket={selectedBucket || ''}
            onClose={() => setBatchPreviewObjects([])}
            onDownload={handleDownload}
            downloadDisabled={uploading}
            downloadDisabledReason="Download disabled while an upload is in progress"
            objects={batchPreviewObjects}
            startIndex={batchPreviewStartIndex}
          />
        )}

      </Suspense>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        disabled={isTransferActive}
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            const selectedFiles = Array.from(e.target.files);
            e.target.value = '';
            onDrop(selectedFiles);
          }
        }}
      />

      {/* Welcome message for new users */}
      {!activeConnection && (
        <Suspense fallback={null}>
          <WelcomeMessage onConfigure={() => setShowConnectionManager(true)} />
        </Suspense>
      )}

      {/* Network status indicator */}
      <OfflineIndicator
        isOnline={networkStatus.isOnline}
        isBackendReachable={networkStatus.isBackendReachable}
      />

      {/* Batch actions bar */}
      <BatchActionsBar
        selectedCount={selectedKeys.size}
        previewableCount={previewableSelectedCount}
        downloadMode={batchDownloadMode}
        downloading={preparingZip}
        downloadDisabled={uploading}
        downloadDisabledReason="Download disabled while an upload is in progress"
        deleteDisabled={selectionLockedByUpload}
        deleteDisabledReason="Cannot delete folder while an upload to it is in progress"
        onClearSelection={clearSelection}
        onDeleteSelected={handleBatchDelete}
        onPreviewSelected={handleBatchPreview}
        onDownloadSelected={handleBatchDownload}
      />
    </div>
  );
}
