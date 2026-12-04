import { useState, useEffect } from 'react';
import { X, Copy, Check, Eye, Download, FolderArchive, FolderOpen, Edit3, Trash2 } from 'lucide-react';
import * as api from '../api';
import type { ObjectMetadata } from '../api';
import type { S3Object } from '../types';
import { formatBytes } from '../utils/formatters';
import { getFileName, getParentPrefix, getFileIcon, getFileTypeLabel, isPreviewable } from '../utils/fileUtils';

interface InspectorPanelProps {
    bucket: string;
    object: S3Object | null;
    showOpenContainingFolder?: boolean;
    downloadDisabled?: boolean;
    downloadDisabledReason?: string;
    mutationDisabled?: boolean;
    mutationDisabledReason?: string;
    onClose: () => void;
    onOpenFolder: (obj: S3Object) => void;
    onOpenContainingFolder?: (prefix: string) => void;
    onPreview: (obj: S3Object) => void;
    onDownload: (obj: S3Object) => void;
    onDownloadZip: (obj: S3Object) => void;
    onRename: (obj: S3Object) => void;
    onDelete: (obj: S3Object) => void;
}

export function InspectorPanel({
    bucket,
    object,
    showOpenContainingFolder,
    downloadDisabled = false,
    downloadDisabledReason,
    mutationDisabled = false,
    mutationDisabledReason,
    onClose,
    onOpenFolder,
    onOpenContainingFolder,
    onPreview,
    onDownload,
    onDownloadZip,
    onRename,
    onDelete,
}: InspectorPanelProps) {
    const [metadata, setMetadata] = useState<ObjectMetadata | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copiedField, setCopiedField] = useState<'uri' | 'key' | null>(null);

    useEffect(() => {
        if (!object || !bucket || object.isFolder) {
            setMetadata(null);
            setLoading(false);
            setError(null);
            return;
        }

        let cancelled = false;
        setLoading(true);
        setError(null);
        api.getObjectMetadata(bucket, object.key)
            .then(data => {
                if (cancelled) return;
                setMetadata(data);
                setLoading(false);
            })
            .catch(err => {
                if (cancelled || err.code === 'CANCELLED') return;
                setError(err.message || 'Failed to load metadata');
                setLoading(false);
            });

        return () => { cancelled = true; };
    }, [bucket, object]);

    if (!object) return null;

    const fileName = getFileName(object.key);
    const parentPath = getParentPrefix(object.key);
    const s3Uri = `s3://${bucket}/${object.key}`;
    const sizeBytes = metadata?.contentLength ?? object.size;
    const lastModified = metadata?.lastModified ?? object.lastModified;
    const customMeta = metadata?.metadata ? Object.entries(metadata.metadata) : [];
    const canPreview = !object.isFolder && isPreviewable(object.key);

    const copyValue = async (field: 'uri' | 'key', value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            setCopiedField(field);
            setTimeout(() => setCopiedField(null), 1500);
        } catch { /* ignore */ }
    };

    return (
        <aside
            className="w-[300px] lg:w-[320px] border-l border-border bg-background-secondary flex-shrink-0 flex flex-col min-h-0"
            aria-label="Object inspector"
        >
            {/* Header */}
            <div className="h-10 px-3 border-b border-border flex items-center justify-between gap-2 flex-shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                    <span className={object.isFolder ? 'text-accent-pink' : 'text-foreground-muted'}>
                        {getFileIcon(object.key, object.isFolder)}
                    </span>
                    <span className="text-xs font-semibold truncate text-foreground" title={fileName}>
                        {fileName}
                    </span>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    className="btn btn-ghost btn-icon w-7 h-7 flex-shrink-0"
                    aria-label="Close inspector"
                    title="Close (Esc)"
                >
                    <X className="w-3.5 h-3.5" />
                </button>
            </div>

            {/* Quick Actions */}
            <div className="p-2.5 border-b border-border flex flex-wrap gap-1.5 flex-shrink-0">
                {showOpenContainingFolder && onOpenContainingFolder && (
                    <button
                        type="button"
                        onClick={() => onOpenContainingFolder(parentPath)}
                        className="btn btn-secondary h-7 px-2.5 text-xs"
                    >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>Open folder</span>
                    </button>
                )}
                {object.isFolder ? (
                    <>
                        <button
                            type="button"
                            onClick={() => onOpenFolder(object)}
                            className="btn btn-primary h-7 px-2.5 text-xs"
                        >
                            <FolderOpen className="w-3.5 h-3.5" />
                            <span>Open</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => onDownloadZip(object)}
                            disabled={downloadDisabled}
                            title={downloadDisabled ? downloadDisabledReason : undefined}
                            className="btn btn-secondary h-7 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            <FolderArchive className="w-3.5 h-3.5" />
                            <span>.zip</span>
                        </button>
                    </>
                ) : (
                    <>
                        {canPreview && (
                            <button
                                type="button"
                                onClick={() => onPreview(object)}
                                className="btn btn-primary h-7 px-2.5 text-xs"
                            >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Preview</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => onDownload(object)}
                            disabled={downloadDisabled}
                            title={downloadDisabled ? downloadDisabledReason : undefined}
                            className={`btn ${canPreview ? 'btn-secondary' : 'btn-primary'} h-7 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed`}
                        >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download</span>
                        </button>
                    </>
                )}
                <button
                    type="button"
                    onClick={() => onRename(object)}
                    disabled={mutationDisabled}
                    className="btn btn-secondary h-7 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                    title={mutationDisabled && mutationDisabledReason ? mutationDisabledReason : 'Rename (F2)'}
                >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Rename</span>
                </button>
                <button
                    type="button"
                    onClick={() => onDelete(object)}
                    disabled={mutationDisabled}
                    className="btn btn-secondary h-7 px-2.5 text-xs text-accent-red hover:bg-accent-red/10 disabled:opacity-50 disabled:cursor-not-allowed"
                    title={mutationDisabled && mutationDisabledReason ? mutationDisabledReason : 'Delete (Del)'}
                >
                    <Trash2 className="w-3.5 h-3.5" />
                </button>
            </div>

            {/* Metadata Body */}
            <div className="flex-1 overflow-y-auto p-3 space-y-3.5 text-xs">
                <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-0.5">
                        <div className="text-[11px] text-foreground-muted">Type</div>
                        <div className="font-medium text-foreground">{getFileTypeLabel(object.key, object.isFolder)}</div>
                    </div>
                    {!object.isFolder && (
                        <div className="space-y-0.5">
                            <div className="text-[11px] text-foreground-muted">Size</div>
                            <div className="font-medium text-foreground tabular-nums">
                                {formatBytes(sizeBytes)}
                                <span className="text-[10px] text-foreground-muted block">
                                    {sizeBytes.toLocaleString()} bytes
                                </span>
                            </div>
                        </div>
                    )}
                </div>

                <div className="space-y-1">
                    <div className="text-[11px] text-foreground-muted">Location</div>
                    <div className="font-mono text-[11px] text-foreground-secondary break-all">
                        {parentPath ? `/${parentPath}` : '/'}
                    </div>
                </div>

                <div className="space-y-1">
                    <div className="flex items-center justify-between">
                        <span className="text-[11px] text-foreground-muted">S3 URI</span>
                        <button
                            type="button"
                            onClick={() => copyValue('uri', s3Uri)}
                            className="inline-flex items-center gap-1 text-[11px] text-foreground-muted hover:text-foreground transition-colors"
                        >
                            {copiedField === 'uri' ? <Check className="w-3 h-3 text-accent-green" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedField === 'uri' ? 'Copied' : 'Copy'}</span>
                        </button>
                    </div>
                    <div className="font-mono text-[11px] bg-background border border-border rounded px-2 py-1.5 break-all select-all">
                        {s3Uri}
                    </div>
                </div>

                <div className="space-y-1">
                    <div className="flex items-center justify-between">
                        <span className="text-[11px] text-foreground-muted">Object Key</span>
                        <button
                            type="button"
                            onClick={() => copyValue('key', object.key)}
                            className="inline-flex items-center gap-1 text-[11px] text-foreground-muted hover:text-foreground transition-colors"
                        >
                            {copiedField === 'key' ? <Check className="w-3 h-3 text-accent-green" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedField === 'key' ? 'Copied' : 'Copy'}</span>
                        </button>
                    </div>
                    <div className="font-mono text-[11px] bg-background border border-border rounded px-2 py-1.5 break-all select-all">
                        {object.key}
                    </div>
                </div>

                {!object.isFolder && (
                    <div className="space-y-0.5">
                        <div className="text-[11px] text-foreground-muted">Content-Type</div>
                        <div className="font-mono text-[11px] text-foreground-secondary break-all">
                            {loading ? 'Loading…' : metadata?.contentType || '—'}
                        </div>
                    </div>
                )}

                {lastModified && (
                    <div className="space-y-0.5">
                        <div className="text-[11px] text-foreground-muted">Last Modified</div>
                        <div className="text-foreground-secondary">
                            {new Date(lastModified).toLocaleString()}
                            <span className="text-foreground-muted font-mono block text-[10px]">
                                {new Date(lastModified).toISOString()}
                            </span>
                        </div>
                    </div>
                )}

                {error && <p className="text-accent-red text-[11px]">{error}</p>}

                {customMeta.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-border">
                        <div className="text-[11px] font-medium text-foreground-muted">Custom Metadata</div>
                        <div className="space-y-1">
                            {customMeta.map(([k, v]) => (
                                <div key={k} className="flex items-start justify-between gap-2 font-mono text-[11px]">
                                    <span className="text-foreground-muted break-all">{k}</span>
                                    <span className="text-right break-all text-foreground-secondary">{v}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </aside>
    );
}
