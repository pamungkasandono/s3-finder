import { useRef, useState, useCallback, useEffect, useLayoutEffect, useMemo, memo } from 'react';
import { FixedSizeList as List, type ListOnItemsRenderedProps } from 'react-window';
import { MoreHorizontal, Check, ArrowUp, ArrowDown } from 'lucide-react';
import { Spinner } from './Spinner';
import type { S3Object, SortField, SortDirection } from '../types';
import { formatBytes, formatDate } from '../utils/formatters';
import { getFileName, getParentPrefix, getFileTypeLabel, getFileIcon } from '../utils/fileUtils';
import { PAGINATION } from '../constants';

interface FileTableProps {
    objects: S3Object[];
    loading: boolean;
    selectedKeys: Set<string>;
    focusedKey?: string | null;
    onRowClick?: (obj: S3Object) => void;
    onRowDoubleClick?: (obj: S3Object) => void;
    onNavigate: (obj: S3Object) => void;
    onContextMenu: (e: React.MouseEvent, obj: S3Object) => void;
    onSelect: (key: string, selected: boolean) => void;
    onSelectAll: (selected: boolean) => void;
    onSelectRange: (keys: string[]) => void;
    sortField: SortField;
    sortDirection: SortDirection;
    onSort: (field: SortField) => void;
    hasMore?: boolean;
    loadingMore?: boolean;
    onLoadMore?: () => void;
    showPath?: boolean;
    onNavigateToFolder?: (prefix: string) => void;
    resetScrollKey?: string;
}

export interface RowData {
    objects: S3Object[];
    selectedKeys: Set<string>;
    focusedKey?: string | null;
    onRowClick?: (obj: S3Object) => void;
    onRowDoubleClick?: (obj: S3Object) => void;
    onNavigate: (obj: S3Object) => void;
    onContextMenu: (e: React.MouseEvent, obj: S3Object) => void;
    onItemSelect: (index: number, key: string, isCurrentlySelected: boolean) => void;
    showPath?: boolean;
    onNavigateToFolder?: (prefix: string) => void;
}

export interface RowProps {
    index: number;
    style: React.CSSProperties;
    data: RowData;
}

// Hoisted so react-window's PureComponent check never sees fresh inline references.
const LIST_STYLE: React.CSSProperties = { overscrollBehavior: 'contain' };
const getItemKey = (index: number, data: RowData) => data.objects[index]?.key ?? index;

/**
 * Pure row comparator for React.memo: ignores new itemData/style object wrappers
 * when this row's own item, position, and selection state are unchanged.
 */
export function areRowPropsEqual(prev: RowProps, next: RowProps): boolean {
    if (prev.index !== next.index) return false;
    if (
        prev.style.top !== next.style.top ||
        prev.style.height !== next.style.height ||
        prev.style.left !== next.style.left ||
        prev.style.width !== next.style.width
    ) {
        return false;
    }

    const prevObj = prev.data.objects[prev.index];
    const nextObj = next.data.objects[next.index];
    if (prevObj !== nextObj) return false;
    if (prev.data.showPath !== next.data.showPath) return false;

    const key = nextObj?.key;
    if (key !== undefined && prev.data.selectedKeys.has(key) !== next.data.selectedKeys.has(key)) {
        return false;
    }
    if ((prev.data.focusedKey === key) !== (next.data.focusedKey === key)) {
        return false;
    }

    return (
        prev.data.onRowClick === next.data.onRowClick &&
        prev.data.onRowDoubleClick === next.data.onRowDoubleClick &&
        prev.data.onNavigate === next.data.onNavigate &&
        prev.data.onContextMenu === next.data.onContextMenu &&
        prev.data.onItemSelect === next.data.onItemSelect &&
        prev.data.onNavigateToFolder === next.data.onNavigateToFolder
    );
}

// Checkbox component for selection
function SelectCheckbox({ checked, onChange, ariaLabel }: { checked: boolean; onChange: () => void; ariaLabel: string }) {
    return (
        <button
            onClick={(e) => { e.stopPropagation(); onChange(); }}
            onDoubleClick={(e) => e.stopPropagation()}
            className={`w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 transition-colors ${checked
                ? 'bg-accent-purple border-accent-purple text-white'
                : 'border-border hover:border-foreground-muted'
                }`}
            aria-label={ariaLabel}
            aria-checked={checked}
            role="checkbox"
        >
            {checked && <Check className="w-3 h-3" />}
        </button>
    );
}

// Clickable sortable column header
function SortButton({ field, label, sortField, sortDirection, onSort, className }: {
    field: SortField;
    label: string;
    sortField: SortField;
    sortDirection: SortDirection;
    onSort: (field: SortField) => void;
    className?: string;
}) {
    const isActive = sortField === field;
    const SortIcon = sortDirection === 'asc' ? ArrowUp : ArrowDown;
    return (
        <button
            onClick={() => onSort(field)}
            className={`flex items-center gap-1 cursor-pointer hover:text-foreground transition-colors select-none ${isActive ? 'text-foreground' : ''} ${className || ''}`}
            aria-label={`Sort by ${label} ${isActive ? (sortDirection === 'asc' ? 'descending' : 'ascending') : 'ascending'}`}
        >
            {label}
            {isActive && <SortIcon className="w-3 h-3 flex-shrink-0" aria-hidden="true" />}
        </button>
    );
}

const FileRow = memo(({ index, style, data }: RowProps) => {
    const { objects, selectedKeys, focusedKey, onRowClick, onRowDoubleClick, onNavigate, onContextMenu, onItemSelect, showPath, onNavigateToFolder } = data;
    const obj = objects[index];
    if (!obj) return null;

    const fileName = getFileName(obj.key);
    const parentPath = showPath ? getParentPrefix(obj.key) : '';
    const isSelected = selectedKeys.has(obj.key);
    const isFocused = focusedKey === obj.key;

    return (
        <div
            style={style}
            className={`file-row group flex items-center border-b border-border transition-colors duration-75 cursor-pointer ${obj.isFolder ? 'is-folder' : ''} ${
                isSelected
                    ? 'bg-accent-purple/10 hover:bg-accent-purple/15'
                    : isFocused
                      ? 'bg-background-hover/80'
                      : 'hover:bg-background-hover'
            }`}
            onClick={() => (onRowClick ? onRowClick(obj) : obj.isFolder && onNavigate(obj))}
            onDoubleClick={() => (onRowDoubleClick ? onRowDoubleClick(obj) : obj.isFolder && onNavigate(obj))}
            onKeyDown={(e) => {
                if (e.key === 'Enter') {
                    onRowDoubleClick ? onRowDoubleClick(obj) : obj.isFolder && onNavigate(obj);
                }
            }}
            tabIndex={0}
            role="row"
            aria-rowindex={index + 1}
            aria-label={obj.isFolder ? `Folder: ${fileName}` : `File: ${fileName}`}
            aria-selected={isSelected || isFocused}
        >
            {/* Checkbox column */}
            <div className="w-10 flex items-center justify-center pl-2 flex-shrink-0" role="gridcell">
                <SelectCheckbox
                    checked={isSelected}
                    onChange={() => onItemSelect(index, obj.key, isSelected)}
                    ariaLabel={`Select ${fileName}`}
                />
            </div>

            {/* Name column */}
            <div className="flex-1 min-w-0 flex items-center gap-2 px-2 sm:px-3" role="gridcell">
                <span className={`file-icon flex-shrink-0 ${obj.isFolder ? 'text-accent-pink' : 'text-foreground-muted'}`} aria-hidden="true">
                    {getFileIcon(obj.key, obj.isFolder)}
                </span>
                <div className="min-w-0 flex-1">
                    <span className="file-name truncate block text-xs" title={obj.key}>
                        {fileName}
                    </span>
                    {showPath && (
                        <button
                            type="button"
                            onClick={e => { e.stopPropagation(); onNavigateToFolder?.(parentPath); }}
                            className="text-[11px] text-foreground-muted hover:text-accent-purple truncate block max-w-full text-left transition-colors"
                            title={parentPath ? `Open folder ${parentPath}` : 'Open bucket root'}
                        >
                            {parentPath || '/'}
                        </button>
                    )}
                </div>
            </div>

            {/* Type column */}
            <div className="w-20 hidden lg:flex items-center justify-start text-foreground-muted text-[11px] px-2 flex-shrink-0" role="gridcell">
                <span className="truncate">{getFileTypeLabel(obj.key, obj.isFolder)}</span>
            </div>

            {/* Size column */}
            <div className="w-24 hidden sm:flex items-center justify-end text-foreground-muted text-xs px-2 flex-shrink-0 tabular-nums" role="gridcell">
                {obj.isFolder ? '—' : formatBytes(obj.size)}
            </div>

            {/* Modified column */}
            <div
                className="w-32 hidden md:flex items-center justify-end text-foreground-muted text-xs px-2 flex-shrink-0 tabular-nums"
                title={!obj.isFolder && obj.lastModified ? new Date(obj.lastModified).toLocaleString() : undefined}
                role="gridcell"
            >
                {obj.isFolder ? '—' : obj.lastModified ? <time dateTime={obj.lastModified}>{formatDate(obj.lastModified)}</time> : '—'}
            </div>

            {/* Actions column */}
            <div className="min-w-[3rem] sm:w-12 flex items-center justify-end pr-2 flex-shrink-0" role="gridcell">
                {/* Size on mobile */}
                {!obj.isFolder && (
                    <span className="text-xs text-foreground-muted sm:hidden mr-1 whitespace-nowrap tabular-nums">
                        {formatBytes(obj.size)}
                    </span>
                )}
                <button
                    onClick={e => { e.stopPropagation(); onContextMenu(e, obj); }}
                    onDoubleClick={e => e.stopPropagation()}
                    className="btn btn-ghost btn-icon w-7 h-7 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity"
                    aria-label={`More options for ${fileName}`}
                    aria-haspopup="menu"
                >
                    <MoreHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
            </div>
        </div>
    );
}, areRowPropsEqual);

FileRow.displayName = 'FileRow';

export function FileTable({
    objects,
    loading,
    selectedKeys,
    focusedKey,
    onRowClick,
    onRowDoubleClick,
    onNavigate,
    onContextMenu,
    onSelect,
    onSelectAll,
    onSelectRange,
    sortField,
    sortDirection,
    onSort,
    hasMore,
    loadingMore,
    onLoadMore,
    showPath,
    onNavigateToFolder,
    resetScrollKey,
}: FileTableProps) {
    // Callback ref ensures useLayoutEffect runs when the list slot mounts after the loading skeleton unmounts.
    const [listContainer, setListContainer] = useState<HTMLDivElement | null>(null);
    const [listHeight, setListHeight] = useState(0);
    const listRef = useRef<List<RowData>>(null);
    const lastClickedIndexRef = useRef<number>(-1);
    const objectsRef = useRef(objects);
    objectsRef.current = objects;

    // Track shift state via global keydown/keyup instead of reading e.shiftKey in
    // click handlers. React's synthetic onChange for checkboxes doesn't reliably
    // propagate the native shiftKey property, so we maintain our own ground truth.
    const shiftKeyRef = useRef(false);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => { if (e.key === 'Shift') shiftKeyRef.current = true; };
        const handleKeyUp = (e: KeyboardEvent) => { if (e.key === 'Shift') shiftKeyRef.current = false; };
        const handleBlur = () => { shiftKeyRef.current = false; };
        window.addEventListener('keydown', handleKeyDown);
        window.addEventListener('keyup', handleKeyUp);
        window.addEventListener('blur', handleBlur);
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('keyup', handleKeyUp);
            window.removeEventListener('blur', handleBlur);
        };
    }, []);

    useLayoutEffect(() => {
        if (!listContainer) {
            setListHeight(0);
            return;
        }

        const updateHeight = () => {
            const nextHeight = listContainer.clientHeight;
            setListHeight(prev => (prev === nextHeight ? prev : nextHeight));
        };

        updateHeight();

        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', updateHeight);
            return () => window.removeEventListener('resize', updateHeight);
        }

        const observer = new ResizeObserver(updateHeight);
        observer.observe(listContainer);
        return () => observer.disconnect();
    }, [listContainer]);

    // Reset shift anchor when objects list changes
    useEffect(() => {
        lastClickedIndexRef.current = -1;
    }, [objects]);

    // Reset scroll position when switching bucket/folder/search/sort
    useEffect(() => {
        listRef.current?.scrollTo(0);
    }, [resetScrollKey]);

    // Handle item selection with shift+click range support
    const handleItemSelect = useCallback((index: number, key: string, isCurrentlySelected: boolean) => {
        if (shiftKeyRef.current && lastClickedIndexRef.current >= 0 && lastClickedIndexRef.current !== index) {
            const currentObjects = objectsRef.current;
            const start = Math.min(lastClickedIndexRef.current, index);
            const end = Math.max(lastClickedIndexRef.current, index);
            const keysInRange = currentObjects.slice(start, end + 1).map(obj => obj.key);
            onSelectRange(keysInRange);
        } else {
            onSelect(key, !isCurrentlySelected);
        }
        lastClickedIndexRef.current = index;
    }, [onSelect, onSelectRange]);

    const itemData = useMemo<RowData>(() => ({
        objects,
        selectedKeys,
        focusedKey,
        onRowClick,
        onRowDoubleClick,
        onNavigate,
        onContextMenu,
        onItemSelect: handleItemSelect,
        showPath,
        onNavigateToFolder,
    }), [objects, selectedKeys, focusedKey, onRowClick, onRowDoubleClick, onNavigate, onContextMenu, handleItemSelect, showPath, onNavigateToFolder]);

    const handleItemsRendered = useCallback(({ visibleStopIndex }: ListOnItemsRenderedProps) => {
        if (hasMore && !loadingMore && onLoadMore && visibleStopIndex >= objects.length - PAGINATION.LOAD_MORE_THRESHOLD) {
            onLoadMore();
        }
    }, [hasMore, loadingMore, onLoadMore, objects.length]);

    const allSelected = objects.length > 0 && objects.every(obj => selectedKeys.has(obj.key));
    const sortProps = { sortField, sortDirection, onSort };

    if (loading && objects.length === 0) {
        return (
            <div className="h-full flex flex-col overflow-hidden" role="status" aria-label="Loading files">
                <div className="flex items-center flex-shrink-0 border-b border-border bg-background-secondary text-[11px] font-medium text-foreground-muted uppercase tracking-wider">
                    <div className="w-10 pl-2 py-2 flex-shrink-0" />
                    <div className="flex-1 min-w-0 px-2 sm:px-3 py-2">Name</div>
                    <div className="w-20 hidden lg:flex justify-start px-2 py-2 flex-shrink-0">Type</div>
                    <div className="w-24 hidden sm:flex justify-end px-2 py-2 flex-shrink-0">Size</div>
                    <div className="w-32 hidden md:flex justify-end px-2 py-2 flex-shrink-0">Modified</div>
                    <div className="w-12 py-2 flex-shrink-0" />
                </div>
                <div className="flex-1 overflow-hidden divide-y divide-border">
                    {[...Array(8)].map((_, i) => (
                        <div
                            key={i}
                            className="flex items-center h-10 stagger-item"
                            style={{ animationDelay: `${i * 30}ms` }}
                            aria-hidden="true"
                        >
                            <div className="w-10 flex justify-center pl-2 flex-shrink-0">
                                <div className="w-4 h-4 skeleton rounded" />
                            </div>
                            <div className="flex-1 min-w-0 flex items-center gap-2 px-2 sm:px-3">
                                <div className="w-4 h-4 skeleton rounded flex-shrink-0" />
                                <div className="h-3.5 skeleton" style={{ width: `${38 + (i % 4) * 14}%` }} />
                            </div>
                            <div className="w-20 hidden lg:flex px-2 flex-shrink-0">
                                <div className="h-3 w-12 skeleton" />
                            </div>
                            <div className="w-24 hidden sm:flex justify-end px-2 flex-shrink-0">
                                <div className="h-3 w-14 skeleton" />
                            </div>
                            <div className="w-32 hidden md:flex justify-end px-2 flex-shrink-0">
                                <div className="h-3 w-20 skeleton" />
                            </div>
                            <div className="w-12 flex-shrink-0" />
                        </div>
                    ))}
                </div>
                <span className="sr-only">Loading file list...</span>
            </div>
        );
    }

    return (
        <div className="relative h-full flex flex-col overflow-hidden" role="grid" aria-label="Files and folders" aria-rowcount={objects.length}>
            {loading && objects.length > 0 && (
                <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
                    <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-border bg-background-secondary/95 shadow-lg text-xs font-medium text-foreground">
                        <Spinner className="w-3.5 h-3.5 text-accent-pink" label="Loading" />
                        <span>Loading…</span>
                    </div>
                </div>
            )}
            {/* Header with sortable columns */}
            <div
                className="flex items-center flex-shrink-0 border-b border-border bg-background-secondary text-[11px] font-medium text-foreground-muted uppercase tracking-wider"
                role="row"
            >
                <div className="w-10 flex items-center justify-center pl-2 flex-shrink-0" role="columnheader">
                    <SelectCheckbox
                        checked={allSelected}
                        onChange={() => onSelectAll(!allSelected)}
                        ariaLabel={allSelected ? 'Deselect all' : 'Select all'}
                    />
                </div>
                <div className="flex-1 min-w-0 px-2 sm:px-3 py-2" role="columnheader">
                    <SortButton field="name" label="Name" {...sortProps} />
                </div>
                <div className="w-20 hidden lg:flex justify-start px-2 py-2 flex-shrink-0" role="columnheader">
                    Type
                </div>
                <div className="w-24 hidden sm:flex justify-end px-2 py-2 flex-shrink-0" role="columnheader">
                    <SortButton field="size" label="Size" {...sortProps} />
                </div>
                <div className="w-32 hidden md:flex justify-end px-2 py-2 flex-shrink-0" role="columnheader">
                    <SortButton field="lastModified" label="Modified" {...sortProps} />
                </div>
                <div className="w-12 py-2 flex-shrink-0" role="columnheader"><span className="sr-only">Actions</span></div>
            </div>

            {/* Virtualized list */}
            <div ref={setListContainer} className={`flex-1 min-h-0 overflow-hidden transition-opacity duration-150 ${loading && objects.length > 0 ? 'opacity-45 pointer-events-none' : ''}`}>
                {listHeight > 0 && (
                    <List
                        ref={listRef}
                        height={listHeight}
                        width="100%"
                        itemCount={objects.length}
                        itemSize={showPath ? PAGINATION.ROW_HEIGHT_WITH_PATH : PAGINATION.ROW_HEIGHT}
                        itemKey={getItemKey}
                        overscanCount={PAGINATION.OVERSCAN_COUNT}
                        itemData={itemData}
                        style={LIST_STYLE}
                        onItemsRendered={handleItemsRendered}
                    >
                        {FileRow}
                    </List>
                )}
            </div>

            {loadingMore ? (
                <div className="flex items-center justify-center py-2 border-t border-border bg-background-secondary/60 text-foreground-muted text-xs flex-shrink-0">
                    <Spinner className="w-3.5 h-3.5 mr-2 text-accent-pink" label="Loading more" />
                    <span>Loading more items…</span>
                </div>
            ) : hasMore && (
                <div className="flex items-center justify-center py-1.5 border-t border-border bg-background-secondary/40 text-foreground-muted text-[11px] flex-shrink-0 tabular-nums">
                    Showing first {objects.length.toLocaleString()} items — scroll to load more
                </div>
            )}
        </div>
    );
}
