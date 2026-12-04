import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import * as s3 from '../services/s3.js';
import * as zip from '../services/zip.js';
import {
  computeUploadConcurrency,
  isFatalUploadError,
  runUploadWorkerPool,
} from '../services/uploadBatch.js';
import { isValidBucketName } from '../utils/validation.js';
import { assertBucketAllowed } from '../utils/pinnedBucket.js';
import {
  getProxyResponseHeaders,
  isPdfMagicBytes,
  peekStream,
  shouldInspectPdfStream,
} from '../utils/security.js';

const router = Router();

// File size limit (per file)
const MAX_FILE_SIZE = 500 * 1024 * 1024; // 500MB
const DATA_DIR = process.env.DATA_DIR || '/data';
const UPLOAD_TEMP_DIR = path.join(DATA_DIR, 'tmp-uploads');

if (!fs.existsSync(UPLOAD_TEMP_DIR)) {
  fs.mkdirSync(UPLOAD_TEMP_DIR, { recursive: true });
}

const MAX_UPLOAD_FILES_PER_BATCH = 100;

const upload = multer({
  dest: UPLOAD_TEMP_DIR,
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: MAX_UPLOAD_FILES_PER_BATCH,
  },
});

async function unlinkTempFiles(files: ReadonlyArray<Express.Multer.File> | undefined): Promise<void> {
  if (!files || files.length === 0) return;
  const paths = files.map(file => file.path).filter((p): p is string => Boolean(p));
  for (let i = 0; i < paths.length; i += 25) {
    await Promise.allSettled(paths.slice(i, i + 25).map(p => fs.promises.unlink(p)));
  }
}

function handleUploadMiddleware(req: Request, res: Response, next: NextFunction): void {
  upload.array('files')(req, res, (err: any) => {
    if (!err) {
      next();
      return;
    }

    const partialFiles = Array.isArray(req.files) ? (req.files as Express.Multer.File[]) : [];
    unlinkTempFiles(partialFiles).catch(() => {});

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'File exceeds the 500 MB per-file size limit' });
        return;
      }
      if (err.code === 'LIMIT_FILE_COUNT') {
        res.status(400).json({ error: `Too many files in a single batch (limit ${MAX_UPLOAD_FILES_PER_BATCH})` });
        return;
      }
      res.status(400).json({ error: err.message || 'Upload parsing failed' });
      return;
    }

    res.status(400).json({ error: err?.message || 'Upload failed' });
  });
}

// Sanitize filename - prevent path traversal, preserve unicode
function sanitizeFilename(filename: string): string {
  // Strip path components, then only remove truly dangerous characters
  return path.basename(filename).replace(/[<>:"|?*\x00-\x1f]/g, '_');
}

// Validate object key -- the ../ check blocks path traversal attacks that could
// escape the intended prefix and access/overwrite arbitrary keys in the bucket.
function isValidObjectKey(key: string): boolean {
  return key.length > 0 && Buffer.byteLength(key, 'utf8') <= 1024 && !key.includes('../');
}

// Helper to extract S3 error details
function getS3ErrorDetails(error: any): { message: string; s3Code?: string; status: number } {
  const s3Code = error.name || error.Code || error.$metadata?.httpStatusCode;
  const message = error.message || 'Operation failed';
  const status = error.status || error.$metadata?.httpStatusCode || 500;
  return { message, s3Code, status };
}

// Search files/folders across the entire bucket by substring match on filename.
// Must be defined before the /:bucket catch-all so Express matches it first.
router.get('/:bucket/search/stream', async (req: Request, res: Response) => {
  const { bucket } = req.params;
  const query = ((req.query.q as string) || '').trim();
  const prefix = (req.query.prefix as string) || '';
  const continuationToken = (req.query.continuationToken as string) || undefined;

  try {
    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (prefix && prefix.includes('../')) {
      return res.status(400).json({ error: 'Invalid prefix' });
    }
    if (!query || query.length < 3) {
      return res.status(400).json({ error: 'Search query must be at least 3 characters' });
    }
  } catch (error: any) {
    const { message, s3Code, status } = getS3ErrorDetails(error);
    return res.status(status).json({ error: message, s3Code });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    for await (const event of s3.searchObjectsStream(bucket, query, {
      prefix,
      continuationToken,
      signal: controller.signal,
    })) {
      if (controller.signal.aborted || res.writableEnded) break;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
  } catch (error: any) {
    if (error?.name !== 'AbortError' && !controller.signal.aborted && !res.writableEnded) {
      const { message } = getS3ErrorDetails(error);
      res.write(`event: error\ndata: ${JSON.stringify({ error: message })}\n\n`);
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
});

router.get('/:bucket/search', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const query = (req.query.q as string || '').trim();
    const prefix = (req.query.prefix as string) || '';

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (prefix && prefix.includes('../')) {
      return res.status(400).json({ error: 'Invalid prefix' });
    }
    if (!query || query.length < 3) {
      return res.json({ results: [], truncated: false });
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const { results, truncated } = await s3.searchObjects(bucket, query, prefix, 50, 10000, controller.signal);
    if (controller.signal.aborted || res.writableEnded) return;
    res.json({ results, truncated });
  } catch (error: any) {
    if (error?.name === 'AbortError' || res.writableEnded) return;
    console.error('Error searching objects:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

// Count direct files and subfolders in a folder (on-demand for paginated folders).
// Must be defined before the /:bucket catch-all so Express matches it first.
router.get('/:bucket/count', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const prefix = (req.query.prefix as string) || '';

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (prefix && prefix.includes('../')) {
      return res.status(400).json({ error: 'Invalid prefix' });
    }

    const result = await s3.countObjects(bucket, prefix);
    res.json(result);
  } catch (error: any) {
    console.error('Error counting objects:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

router.get('/:bucket', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);

    const prefix = (req.query.prefix as string) || '';
    if (prefix && prefix.includes('../')) {
      return res.status(400).json({ error: 'Invalid prefix' });
    }
    const parsedMaxKeys = req.query.maxKeys ? parseInt(req.query.maxKeys as string, 10) : undefined;
    const maxKeys = parsedMaxKeys && !isNaN(parsedMaxKeys) ? Math.min(Math.max(parsedMaxKeys, 1), 1000) : undefined;
    const continuationToken = req.query.continuationToken ? (req.query.continuationToken as string) : undefined;
    const { objects, prefixes, nextContinuationToken, isTruncated } = await s3.listObjects(bucket, prefix, '/', maxKeys, continuationToken);
    res.json({ objects, prefixes, bucket, prefix, nextContinuationToken, isTruncated });
  } catch (error: any) {
    console.error('Error listing objects:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

router.get('/:bucket/proxy', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const key = req.query.key as string;

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (!key || !isValidObjectKey(key)) {
      return res.status(400).json({ error: 'Invalid key' });
    }

    // Single GetObject call returns the stream and headers together. An earlier version
    // did HeadObject first for metadata, then GetObject for the body -- two round-trips
    // to S3 for every download. GetObject already includes content-type and content-length.
    const { body, contentType, contentLength } = await s3.getObjectStream(bucket, key);
    if (!body) {
      return res.status(404).json({ error: 'Object not found' });
    }

    const forceDownload = req.query.download === '1' || req.query.download === 'true';
    let effectiveContentType = contentType;
    let nodeStream = body as import('stream').Readable;

    if (shouldInspectPdfStream(key, contentType, forceDownload)) {
      const { head, stream } = await peekStream(nodeStream, 5);
      nodeStream = stream;
      effectiveContentType = isPdfMagicBytes(head) ? 'application/pdf' : 'application/octet-stream';
    }

    res.setHeader('Content-Type', effectiveContentType || 'application/octet-stream');
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }

    const securityHeaders = getProxyResponseHeaders(key, effectiveContentType, forceDownload);
    for (const [header, value] of Object.entries(securityHeaders)) {
      res.setHeader(header, value);
    }

    res.on('close', () => {
      if (!res.writableFinished && !nodeStream.destroyed) {
        nodeStream.destroy();
      }
    });

    // Handle stream errors during transfer
    nodeStream.on('error', (err: Error) => {
      console.error('Stream error during proxy:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Download interrupted' });
      } else {
        res.end();
      }
    });
    nodeStream.pipe(res);
  } catch (error: any) {
    console.error('Error proxying object:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    if (!res.headersSent) {
      res.status(status).json({ error: message, s3Code });
    }
  }
});

// Zip download, step 1: validate the selection, expand folders, mint a one-shot
// token. Step 2 (GET below) streams the archive. See services/zip.ts for why.
router.post('/:bucket/zip', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const { objects } = req.body;
    const prefix = typeof req.body.prefix === 'string' ? req.body.prefix : '';

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (prefix.includes('../')) {
      return res.status(400).json({ error: 'Invalid prefix' });
    }
    if (!Array.isArray(objects) || objects.length === 0) {
      return res.status(400).json({ error: 'No objects specified' });
    }
    for (const obj of objects) {
      if (!obj?.key || !isValidObjectKey(obj.key)) {
        return res.status(400).json({ error: 'Invalid key' });
      }
    }

    const selection: zip.ZipSelection[] = objects.map((obj: { key: string; isFolder?: boolean }) => ({
      key: obj.key,
      isFolder: !!obj.isFolder,
    }));
    const job = await zip.createZipJob(bucket, prefix, selection);
    res.json(job);
  } catch (error: any) {
    console.error('Error preparing zip download:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

router.get('/:bucket/zip/:token', async (req: Request, res: Response) => {
  try {
    const { bucket, token } = req.params;

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);

    const job = /^[a-f0-9]{32}$/.test(token) ? zip.takeZipJob(token, bucket) : undefined;
    if (!job) {
      return res.status(404).json({ error: 'Download link expired. Please try again.' });
    }

    await zip.streamZip(job, res);
  } catch (error: any) {
    console.error('Error streaming zip download:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    if (!res.headersSent) {
      res.status(status).json({ error: message, s3Code });
    }
  }
});

router.get('/:bucket/metadata', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const key = req.query.key as string;

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (!key || !isValidObjectKey(key)) {
      return res.status(400).json({ error: 'Invalid key' });
    }

    const metadata = await s3.getObjectMetadata(bucket, key);
    res.json(metadata);
  } catch (error: any) {
    console.error('Error getting metadata:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

router.post('/:bucket/upload', handleUploadMiddleware, async (req: Request, res: Response) => {
  const files = (req.files as Express.Multer.File[]) || [];
  const controller = new AbortController();
  const onDisconnect = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  req.on('aborted', onDisconnect);
  res.on('close', onDisconnect);

  try {
    const { bucket } = req.params;
    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);

    const prefix = typeof req.body.prefix === 'string' ? req.body.prefix : '';
    if (prefix.includes('../')) {
      return res.status(400).json({ error: 'Invalid prefix' });
    }

    if (files.length === 0) {
      return res.status(400).json({ error: 'No files provided' });
    }

    // Parse renamed names if provided (for handling duplicate names)
    let renamedNames: string[] | null = null;
    if (typeof req.body.names === 'string' && req.body.names.length > 0) {
      try {
        const parsed = JSON.parse(req.body.names);
        if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) {
          renamedNames = parsed;
        }
      } catch {
        // Ignore malformed names payload, fall back to original names
      }
    }

    const results: Array<{ key: string; size: number }> = [];
    const failed: Array<{ name: string; key: string; error: string }> = [];
    let fatalError: { message: string; s3Code?: string; status: number; code?: string } | null = null;

    const concurrency = computeUploadConcurrency(files);

    await runUploadWorkerPool({
      items: files,
      concurrency,
      signal: controller.signal,
      shouldStop: () => fatalError !== null,
      worker: async (file, i) => {
        const originalName = renamedNames && renamedNames[i] ? renamedNames[i] : file.originalname;
        const safeName = sanitizeFilename(originalName);
        const key = prefix ? `${prefix}${safeName}` : safeName;

        if (!isValidObjectKey(key)) {
          failed.push({
            name: originalName,
            key,
            error: 'Invalid file name or path exceeds S3 key limit (1024 bytes)',
          });
          return;
        }

        try {
          await s3.uploadFile(bucket, key, file.path, file.size, file.mimetype, controller.signal);
          results.push({ key, size: file.size });
        } catch (err: any) {
          if (controller.signal.aborted || err?.name === 'AbortError') {
            return;
          }

          const { message, s3Code, status } = getS3ErrorDetails(err);
          failed.push({ name: originalName, key, error: message });

          if (isFatalUploadError(err)) {
            const code = typeof err?.code === 'string' ? err.code : undefined;
            const isVaultLocked = code === 'VAULT_LOCKED' || status === 401;
            if (!fatalError || isVaultLocked) {
              fatalError = { message, s3Code: s3Code ? String(s3Code) : undefined, status, code };
            }
            controller.abort();
          }
        }
      },
    });

    if (res.writableEnded || res.headersSent) {
      return;
    }

    if (fatalError) {
      const f = fatalError as { message: string; s3Code?: string; status: number; code?: string };
      if (f.code === 'VAULT_LOCKED' || f.status === 401) {
        return res.status(401).json({
          error: f.message,
          s3Code: f.code || f.s3Code || 'VAULT_LOCKED',
          ...(f.code ? { code: f.code } : {}),
          uploaded: results,
          failed,
        });
      }
      if (results.length === 0) {
        return res.status(f.status).json({
          error: f.message,
          s3Code: f.s3Code,
          uploaded: [],
          failed,
        });
      }
    }

    res.json({ success: failed.length === 0, uploaded: results, failed });
  } catch (error: any) {
    console.error('Error uploading files:', error);
    if (!res.writableEnded && !res.headersSent) {
      const { message, s3Code, status } = getS3ErrorDetails(error);
      res.status(status).json({ error: message, s3Code });
    }
  } finally {
    req.off('aborted', onDisconnect);
    res.off('close', onDisconnect);
    // Multer writes uploads to disk before we read them into Buffer payloads.
    // Always clean up temp files -- even on error or cancel -- to prevent disk fill.
    await unlinkTempFiles(files);
  }
});

router.post('/:bucket/folder', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const { path: folderPath } = req.body;

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (!folderPath || !isValidObjectKey(folderPath)) {
      return res.status(400).json({ error: 'Invalid path' });
    }

    await s3.createFolder(bucket, folderPath);
    res.json({ success: true, message: `Folder created` });
  } catch (error: any) {
    console.error('Error creating folder:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

router.put('/:bucket/rename', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const { oldKey, newKey } = req.body;

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (!oldKey || !newKey || !isValidObjectKey(oldKey) || !isValidObjectKey(newKey)) {
      return res.status(400).json({ error: 'Invalid keys' });
    }

    if (oldKey === newKey) {
      return res.json({ success: true, message: 'No change needed' });
    }

    await s3.renameObject(bucket, oldKey, newKey);
    res.json({ success: true, message: 'Renamed successfully' });
  } catch (error: any) {
    console.error('Error renaming object:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

router.post('/:bucket/copy', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const { sourceKey, destBucket, destKey } = req.body;

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (destBucket && !isValidBucketName(destBucket)) {
      return res.status(400).json({ error: 'Invalid destination bucket name' });
    }
    // destBucket in the body is the one the URL-param guard can't see.
    // Check it here so a pinned connection can't copy OUT to another bucket.
    assertBucketAllowed(destBucket || bucket);
    if (!sourceKey || !destKey || !isValidObjectKey(sourceKey) || !isValidObjectKey(destKey)) {
      return res.status(400).json({ error: 'Invalid keys' });
    }

    await s3.copyObject(bucket, sourceKey, destBucket || bucket, destKey);
    res.json({ success: true, message: 'Copied successfully' });
  } catch (error: any) {
    console.error('Error copying object:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

router.delete('/:bucket', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const key = req.query.key as string;
    const isFolder = req.query.isFolder === 'true';

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);
    if (!key || !isValidObjectKey(key)) {
      return res.status(400).json({ error: 'Invalid key' });
    }

    if (isFolder) {
      await s3.deleteFolder(bucket, key);
    } else {
      await s3.deleteObject(bucket, key);
    }

    res.json({ success: true, message: 'Deleted successfully' });
  } catch (error: any) {
    console.error('Error deleting object:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

// Batch delete objects
router.post('/:bucket/batch-delete', async (req: Request, res: Response) => {
  try {
    const { bucket } = req.params;
    const { objects } = req.body;

    if (!isValidBucketName(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket name' });
    }
    assertBucketAllowed(bucket);

    if (!Array.isArray(objects) || objects.length === 0) {
      return res.status(400).json({ error: 'No objects specified' });
    }

    const deleted: string[] = [];
    const failed: string[] = [];

    for (const obj of objects) {
      try {
        if (!obj.key || !isValidObjectKey(obj.key)) {
          failed.push(obj.key || 'unknown');
          continue;
        }

        if (obj.isFolder) {
          await s3.deleteFolder(bucket, obj.key);
        } else {
          await s3.deleteObject(bucket, obj.key);
        }
        deleted.push(obj.key);
      } catch (err) {
        console.error(`Failed to delete ${obj.key}:`, err);
        failed.push(obj.key);
      }
    }

    res.json({ deleted, failed });
  } catch (error: any) {
    console.error('Error in batch delete:', error);
    const { message, s3Code, status } = getS3ErrorDetails(error);
    res.status(status).json({ error: message, s3Code });
  }
});

export default router;
