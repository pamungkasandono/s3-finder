import { useState, useEffect } from 'react';
import { Copy, Check } from 'lucide-react';
import { Modal } from '../Modal';
import * as api from '../../api';
import type { ObjectMetadata } from '../../api';
import type { S3Object } from '../../types';
import { formatBytes } from '../../utils/formatters';
import { getFileName, getParentPrefix } from '../../utils/fileUtils';

interface FileDetailsModalProps {
    bucket: string;
    object: S3Object | null;
    onClose: () => void;
}

export function FileDetailsModal({ bucket, object, onClose }: FileDetailsModalProps) {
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

    const copyValue = async (field: 'uri' | 'key', value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            setCopiedField(field);
            setTimeout(() => setCopiedField(null), 1500);
        } catch { /* ignore */ }
    };

    return (
        <Modal title={object.isFolder ? 'Folder Details' : 'File Details'} onClose={onClose}>
            <div className="space-y-3 text-xs">
                <div className="space-y-1">
                    <div className="text-foreground-muted">Name</div>
                    <div className="font-medium break-all">{fileName}</div>
                </div>

                <div className="space-y-1">
                    <div className="text-foreground-muted">Location</div>
                    <div className="font-mono text-foreground-secondary break-all">
                        {parentPath ? `/${parentPath}` : '/'}
                    </div>
                </div>

                <div className="space-y-1">
                    <div className="flex items-center justify-between">
                        <span className="text-foreground-muted">S3 URI</span>
                        <button
                            type="button"
                            onClick={() => copyValue('uri', s3Uri)}
                            className="inline-flex items-center gap-1 text-foreground-muted hover:text-foreground transition-colors"
                            aria-label="Copy S3 URI"
                        >
                            {copiedField === 'uri' ? <Check className="w-3.5 h-3.5 text-accent-green" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedField === 'uri' ? 'Copied' : 'Copy'}</span>
                        </button>
                    </div>
                    <div className="font-mono text-[11px] bg-background-secondary border border-border rounded px-2 py-1.5 break-all select-all">
                        {s3Uri}
                    </div>
                </div>

                <div className="space-y-1">
                    <div className="flex items-center justify-between">
                        <span className="text-foreground-muted">Key</span>
                        <button
                            type="button"
                            onClick={() => copyValue('key', object.key)}
                            className="inline-flex items-center gap-1 text-foreground-muted hover:text-foreground transition-colors"
                            aria-label="Copy object key"
                        >
                            {copiedField === 'key' ? <Check className="w-3.5 h-3.5 text-accent-green" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedField === 'key' ? 'Copied' : 'Copy'}</span>
                        </button>
                    </div>
                    <div className="font-mono text-[11px] bg-background-secondary border border-border rounded px-2 py-1.5 break-all select-all">
                        {object.key}
                    </div>
                </div>

                {!object.isFolder && (
                    <div className="grid grid-cols-2 gap-3 pt-1">
                        <div className="space-y-1">
                            <div className="text-foreground-muted">Size</div>
                            <div style={{ fontVariantNumeric: 'tabular-nums' }}>
                                {formatBytes(sizeBytes)}
                                <span className="text-foreground-muted block text-[11px]">
                                    {sizeBytes.toLocaleString()} bytes
                                </span>
                            </div>
                        </div>

                        <div className="space-y-1">
                            <div className="text-foreground-muted">Content-Type</div>
                            <div className="font-mono break-all">
                                {loading ? 'Loading…' : metadata?.contentType || '—'}
                            </div>
                        </div>
                    </div>
                )}

                {lastModified && (
                    <div className="space-y-1">
                        <div className="text-foreground-muted">Last Modified</div>
                        <div>
                            {new Date(lastModified).toLocaleString()}
                            <span className="text-foreground-muted font-mono block text-[11px]">
                                {new Date(lastModified).toISOString()}
                            </span>
                        </div>
                    </div>
                )}

                {error && (
                    <p className="text-accent-red text-[11px]">{error}</p>
                )}

                {customMeta.length > 0 && (
                    <div className="space-y-1.5 pt-1 border-t border-border">
                        <div className="text-foreground-muted">Custom Metadata</div>
                        <div className="space-y-1 max-h-32 overflow-y-auto">
                            {customMeta.map(([k, v]) => (
                                <div key={k} className="flex items-start justify-between gap-2 font-mono text-[11px]">
                                    <span className="text-foreground-muted break-all">{k}</span>
                                    <span className="text-right break-all">{v}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                <div className="flex justify-end pt-2">
                    <button type="button" onClick={onClose} className="btn btn-secondary h-8 px-4 text-xs">
                        Close
                    </button>
                </div>
            </div>
        </Modal>
    );
}
