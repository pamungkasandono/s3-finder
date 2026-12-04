export const UPLOAD_FILE_CONCURRENCY = 5;
export const LARGE_FILE_CONCURRENCY_THRESHOLD = 25 * 1024 * 1024; // 25 MB
export const MAX_CONCURRENT_BATCH_BYTES = 100 * 1024 * 1024; // 100 MB

const FATAL_HTTP_STATUSES = new Set([401, 403, 404]);
const FATAL_S3_CODES = new Set([
  'NoSuchBucket',
  'AccessDenied',
  'InvalidAccessKeyId',
  'SignatureDoesNotMatch',
  'ExpiredToken',
]);

/**
 * Computes safe S3 upload concurrency for a batch: up to 5 concurrent PutObjects for
 * small files, dropping to 1 if any single file exceeds 25 MB or total batch bytes
 * exceed 100 MB so peak server RAM and S3 concurrency remain bounded.
 */
export function computeUploadConcurrency(files: ReadonlyArray<{ size: number }>): number {
  if (files.length <= 1) return 1;

  let totalBytes = 0;
  for (const file of files) {
    if (file.size > LARGE_FILE_CONCURRENCY_THRESHOLD) {
      return 1;
    }
    totalBytes += file.size;
    if (totalBytes > MAX_CONCURRENT_BATCH_BYTES) {
      return 1;
    }
  }

  return Math.min(UPLOAD_FILE_CONCURRENCY, files.length);
}

/**
 * Determines whether an upload failure should halt remaining files in the batch
 * immediately (auth, vault lock, missing bucket, permission error, or abort).
 */
export function isFatalUploadError(err: any): boolean {
  if (!err) return false;
  if (err.code === 'VAULT_LOCKED' || err.name === 'AbortError') {
    return true;
  }

  const status = err.status || err.$metadata?.httpStatusCode;
  if (typeof status === 'number' && FATAL_HTTP_STATUSES.has(status)) {
    return true;
  }

  const code = err.name || err.Code || err.code;
  if (typeof code === 'string' && FATAL_S3_CODES.has(code)) {
    return true;
  }

  return false;
}

export interface RunUploadWorkerPoolOptions<TItem> {
  items: ReadonlyArray<TItem>;
  concurrency: number;
  signal?: AbortSignal;
  shouldStop?: () => boolean;
  worker: (item: TItem, index: number) => Promise<void>;
}

/**
 * Executes upload work items using a fixed-size worker pool, stopping new work
 * immediately when aborted or when shouldStop() returns true.
 */
export async function runUploadWorkerPool<TItem>({
  items,
  concurrency,
  signal,
  shouldStop,
  worker,
}: RunUploadWorkerPoolOptions<TItem>): Promise<void> {
  if (items.length === 0) return;

  const workerCount = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  let nextIndex = 0;

  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (signal?.aborted || shouldStop?.()) {
        return;
      }
      const index = nextIndex++;
      if (index >= items.length) {
        return;
      }
      await worker(items[index], index);
    }
  });

  await Promise.all(runners);
}
