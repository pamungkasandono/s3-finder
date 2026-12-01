import path from 'path';

const SAFE_INLINE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/avif',
  'application/pdf',
  'text/plain',
]);

/**
 * Parses the TRUST_PROXY env var for Express's `trust proxy` setting.
 * Defaults to `false` so spoofed X-Forwarded-For headers are ignored when no
 * reverse proxy is present.
 */
export function parseTrustProxy(value?: string): boolean | number | string {
  const trimmed = value?.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0') return false;
  if (lower === 'true') return true;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);

  return trimmed;
}

/**
 * Returns true only for MIME types that are safe to render inline on the app
 * origin without risking active script execution (excludes HTML, SVG, XML, JS).
 */
export function isSafeInlineContentType(contentType?: string): boolean {
  const baseMime = (contentType || '').split(';')[0].trim().toLowerCase();
  if (!baseMime) return false;
  if (SAFE_INLINE_MIME_TYPES.has(baseMime)) return true;
  return /^(audio|video)\/[a-z0-9.+-]+$/.test(baseMime);
}

/**
 * Builds an RFC 6266 Content-Disposition header with sanitized filename.
 */
export function buildContentDisposition(
  disposition: 'inline' | 'attachment',
  filename: string
): string {
  const base = path.posix.basename(filename.replace(/\\/g, '/')) || 'download';
  const sanitized = base.replace(/[<>:"/\\|?*\x00-\x1f;]/g, '_').trim() || 'download';
  const ascii = sanitized.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const utf8 = encodeURIComponent(sanitized).replace(
    /['()*]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/**
 * Computes security headers for `/api/objects/:bucket/proxy` responses.
 */
export function getProxyResponseHeaders(
  key: string,
  contentType?: string,
  forceDownload = false
): Record<string, string> {
  const baseMime = (contentType || '').split(';')[0].trim().toLowerCase();
  const safeInline = !forceDownload && isSafeInlineContentType(contentType);
  const filename = key.split('/').filter(Boolean).pop() || 'download';

  const csp =
    safeInline && baseMime === 'application/pdf'
      ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'"
      : "default-src 'none'; sandbox";

  return {
    'Content-Disposition': buildContentDisposition(safeInline ? 'inline' : 'attachment', filename),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': csp,
  };
}
