import path from 'path';
import { PassThrough, type Readable } from 'stream';

const PDF_MAGIC = Buffer.from('%PDF-');
const OCTET_STREAM_MIMES = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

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

  // Browser built-in PDF viewers require internal resources/styles inside the iframe;
  // `nosniff` + verified `%PDF-` magic bytes ensure HTML/JS cannot execute as PDF.
  const csp =
    safeInline && baseMime === 'application/pdf'
      ? "frame-ancestors 'self'"
      : "default-src 'none'; sandbox";

  return {
    'Content-Disposition': buildContentDisposition(safeInline ? 'inline' : 'attachment', filename),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': csp,
  };
}

/**
 * Verifies strict `%PDF-` magic bytes at offset 0.
 */
export function isPdfMagicBytes(head: Buffer): boolean {
  return head.length >= PDF_MAGIC.length && head.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
}

/**
 * Returns true when an inline proxy request should inspect the leading stream
 * bytes to verify a real PDF (covering both declared PDFs and `.pdf` objects
 * uploaded with generic octet-stream metadata).
 */
export function shouldInspectPdfStream(
  key: string,
  contentType?: string,
  forceDownload = false
): boolean {
  if (forceDownload) return false;
  const baseMime = (contentType || '').split(';')[0].trim().toLowerCase();
  if (baseMime === 'application/pdf') return true;
  return key.toLowerCase().endsWith('.pdf') && OCTET_STREAM_MIMES.has(baseMime);
}

/**
 * Peeks up to `minBytes` from a Readable stream without consuming data from the
 * returned replay stream.
 */
export function peekStream(
  source: Readable,
  minBytes: number
): Promise<{ head: Buffer; stream: Readable }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      source.off('data', onData);
      source.off('end', onEnd);
      source.off('error', onError);
    };

    const finish = (ended: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!ended) {
        source.pause();
      }

      const head = Buffer.concat(chunks);
      const passthrough = new PassThrough();

      source.on('error', err => {
        if (!passthrough.destroyed) {
          passthrough.destroy(err);
        }
      });
      passthrough.on('close', () => {
        if (!source.destroyed) {
          source.destroy();
        }
      });

      if (head.length > 0) {
        passthrough.write(head);
      }

      if (ended) {
        passthrough.end();
      } else {
        source.pipe(passthrough);
      }

      resolve({ head, stream: passthrough });
    };

    const onData = (chunk: Buffer | Uint8Array | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      total += buf.length;
      if (total >= minBytes) {
        finish(false);
      }
    };

    const onEnd = () => finish(true);

    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    source.on('data', onData);
    source.on('end', onEnd);
    source.on('error', onError);
  });
}
