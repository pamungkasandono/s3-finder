import { UPLOAD_BATCH } from '../constants';
import type { UploadBatchResult } from '../api';

export interface UploadableFile {
  name: string;
  size: number;
}

export interface UploadFailure {
  name: string;
  error: string;
}

export interface UploadBatch<TFile extends UploadableFile> {
  files: TFile[];
  renamedNames: Map<TFile, string>;
  totalBytes: number;
}

export interface BuildUploadBatchesOptions {
  maxFilesPerBatch?: number;
  maxBytesPerBatch?: number;
  maxFileSize?: number;
}

export interface UploadProgressSnapshot {
  totalFiles: number;
  completedFiles: number;
  uploadedFiles: number;
  failedFiles: number;
  currentBatch: number;
  totalBatches: number;
  percent: number;
  phase: 'transferring' | 'saving';
  fileLabel: string;
}

export interface BatchUploadSummary {
  totalFiles: number;
  uploadedCount: number;
  failed: UploadFailure[];
  cancelled: boolean;
  fatalError?: string;
}

export interface RunBatchUploadOptions<TFile extends UploadableFile> {
  files: ReadonlyArray<TFile>;
  renamedNames: ReadonlyMap<TFile, string>;
  signal?: AbortSignal;
  batchOptions?: BuildUploadBatchesOptions;
  uploadBatch: (
    batchFiles: TFile[],
    batchRenamed: Map<TFile, string>,
    onProgress: (percent: number) => void,
    signal?: AbortSignal
  ) => Promise<UploadBatchResult>;
  onProgress?: (snapshot: UploadProgressSnapshot) => void;
}

function getDisplayName<TFile extends UploadableFile>(
  file: TFile,
  renamedNames: ReadonlyMap<TFile, string>
): string {
  return renamedNames.get(file) || file.name;
}

/**
 * Splits a file selection into bounded HTTP batches while rejecting files over maxFileSize upfront.
 */
export function buildUploadBatches<TFile extends UploadableFile>(
  files: ReadonlyArray<TFile>,
  renamedNames: ReadonlyMap<TFile, string>,
  opts: BuildUploadBatchesOptions = {}
): {
  batches: Array<UploadBatch<TFile>>;
  preFailed: UploadFailure[];
} {
  const maxFilesPerBatch = Math.max(1, opts.maxFilesPerBatch ?? UPLOAD_BATCH.MAX_FILES_PER_BATCH);
  const maxBytesPerBatch = Math.max(1, opts.maxBytesPerBatch ?? UPLOAD_BATCH.MAX_BYTES_PER_BATCH);
  const maxFileSize = Math.max(1, opts.maxFileSize ?? UPLOAD_BATCH.MAX_FILE_SIZE);

  const batches: Array<UploadBatch<TFile>> = [];
  const preFailed: UploadFailure[] = [];

  let currentFiles: TFile[] = [];
  let currentRenamed = new Map<TFile, string>();
  let currentBytes = 0;

  const flush = () => {
    if (currentFiles.length === 0) return;
    batches.push({
      files: currentFiles,
      renamedNames: currentRenamed,
      totalBytes: currentBytes,
    });
    currentFiles = [];
    currentRenamed = new Map<TFile, string>();
    currentBytes = 0;
  };

  for (const file of files) {
    const displayName = getDisplayName(file, renamedNames);
    if (file.size > maxFileSize) {
      const limitMb = Math.round(maxFileSize / (1024 * 1024));
      preFailed.push({
        name: displayName,
        error: `Exceeds ${limitMb} MB file size limit`,
      });
      continue;
    }

    const wouldExceedCount = currentFiles.length >= maxFilesPerBatch;
    const wouldExceedBytes = currentFiles.length > 0 && currentBytes + file.size > maxBytesPerBatch;
    if (wouldExceedCount || wouldExceedBytes) {
      flush();
    }

    currentFiles.push(file);
    currentRenamed.set(file, displayName);
    currentBytes += Math.max(0, file.size);
  }

  flush();
  return { batches, preFailed };
}

/**
 * Returns true when an error applies to the entire session/bucket/network and remaining
 * batches should stop immediately instead of repeating the same error.
 */
export function isFatalClientUploadError(err: any): boolean {
  if (!err) return false;
  if (err.code === 'CANCELLED' || err.code === 'NETWORK_ERROR') {
    return true;
  }
  return err.status === 401 || err.status === 403 || err.status === 404;
}

function formatUploadLabel<TFile extends UploadableFile>(
  files: ReadonlyArray<TFile>,
  renamedNames: ReadonlyMap<TFile, string>,
  completedFiles: number
): string {
  if (files.length === 1) {
    return getDisplayName(files[0], renamedNames);
  }
  return `${completedFiles.toLocaleString()} / ${files.length.toLocaleString()} files`;
}

function computeInFlightPercent(
  completedBytes: number,
  activeBatchBytes: number,
  totalUploadBytes: number,
  completedFiles: number,
  activeBatchFiles: number,
  totalBatchFiles: number,
  xhrPercent: number
): number {
  const clampedXhr = Math.max(0, Math.min(100, xhrPercent));
  const scaledBatchFraction = (clampedXhr / 100) * 0.95;

  if (totalUploadBytes > 0) {
    const weightedBytes = completedBytes + scaledBatchFraction * activeBatchBytes;
    return Math.min(99, Math.round((weightedBytes / totalUploadBytes) * 100));
  }

  if (totalBatchFiles > 0) {
    const weightedFiles = completedFiles + scaledBatchFraction * activeBatchFiles;
    return Math.min(99, Math.round((weightedFiles / totalBatchFiles) * 100));
  }

  return 0;
}

/**
 * Uploads files sequentially by bounded HTTP batches, reporting unified progress,
 * supporting clean cancellation via AbortSignal, and isolating per-file/non-fatal errors.
 */
export async function runBatchUpload<TFile extends UploadableFile>({
  files,
  renamedNames,
  signal,
  batchOptions,
  uploadBatch,
  onProgress,
}: RunBatchUploadOptions<TFile>): Promise<BatchUploadSummary> {
  const totalFiles = files.length;
  const { batches, preFailed } = buildUploadBatches(files, renamedNames, batchOptions);
  const failed: UploadFailure[] = [...preFailed];

  if (totalFiles === 0) {
    return { totalFiles: 0, uploadedCount: 0, failed: [], cancelled: false };
  }

  if (signal?.aborted) {
    return { totalFiles, uploadedCount: 0, failed, cancelled: true };
  }

  if (batches.length === 0) {
    onProgress?.({
      totalFiles,
      completedFiles: totalFiles,
      uploadedFiles: 0,
      failedFiles: failed.length,
      currentBatch: 0,
      totalBatches: 0,
      percent: 100,
      phase: 'saving',
      fileLabel: formatUploadLabel(files, renamedNames, totalFiles),
    });
    return { totalFiles, uploadedCount: 0, failed, cancelled: false };
  }

  const totalUploadBytes = batches.reduce((sum, batch) => sum + batch.totalBytes, 0);
  const totalBatchFiles = batches.reduce((sum, batch) => sum + batch.files.length, 0);

  let uploadedCount = 0;
  let completedFiles = preFailed.length;
  let completedBatchFiles = 0;
  let completedBytes = 0;
  let cancelled = false;
  let fatalError: string | undefined;

  for (let idx = 0; idx < batches.length; idx++) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }

    const batch = batches[idx];
    const currentBatchNum = idx + 1;

    onProgress?.({
      totalFiles,
      completedFiles,
      uploadedFiles: uploadedCount,
      failedFiles: failed.length,
      currentBatch: currentBatchNum,
      totalBatches: batches.length,
      percent: computeInFlightPercent(
        completedBytes,
        batch.totalBytes,
        totalUploadBytes,
        completedBatchFiles,
        batch.files.length,
        totalBatchFiles,
        0
      ),
      phase: 'transferring',
      fileLabel: formatUploadLabel(files, renamedNames, completedFiles),
    });

    try {
      const result = await uploadBatch(
        batch.files,
        batch.renamedNames,
        (xhrPercent) => {
          if (signal?.aborted) return;
          const phase = xhrPercent >= 100 ? 'saving' : 'transferring';
          onProgress?.({
            totalFiles,
            completedFiles,
            uploadedFiles: uploadedCount,
            failedFiles: failed.length,
            currentBatch: currentBatchNum,
            totalBatches: batches.length,
            percent: computeInFlightPercent(
              completedBytes,
              batch.totalBytes,
              totalUploadBytes,
              completedBatchFiles,
              batch.files.length,
              totalBatchFiles,
              xhrPercent
            ),
            phase,
            fileLabel: formatUploadLabel(files, renamedNames, completedFiles),
          });
        },
        signal
      );

      if (signal?.aborted) {
        uploadedCount += result.uploaded.length;
        for (const item of result.failed) {
          failed.push({ name: item.name, error: item.error });
        }
        cancelled = true;
        break;
      }

      uploadedCount += result.uploaded.length;
      for (const item of result.failed) {
        failed.push({ name: item.name, error: item.error });
      }
    } catch (err: any) {
      if (err?.code === 'CANCELLED' || signal?.aborted) {
        cancelled = true;
        break;
      }

      const errorMessage = err?.message || 'Upload failed';
      if (isFatalClientUploadError(err)) {
        fatalError = errorMessage;
        break;
      }

      for (const file of batch.files) {
        failed.push({
          name: getDisplayName(file, batch.renamedNames),
          error: errorMessage,
        });
      }
    }

    completedFiles += batch.files.length;
    completedBatchFiles += batch.files.length;
    completedBytes += batch.totalBytes;

    if (!signal?.aborted) {
      const donePercent =
        currentBatchNum === batches.length
          ? 100
          : computeInFlightPercent(
              completedBytes,
              0,
              totalUploadBytes,
              completedBatchFiles,
              0,
              totalBatchFiles,
              0
            );
      onProgress?.({
        totalFiles,
        completedFiles,
        uploadedFiles: uploadedCount,
        failedFiles: failed.length,
        currentBatch: currentBatchNum,
        totalBatches: batches.length,
        percent: donePercent,
        phase: 'saving',
        fileLabel: formatUploadLabel(files, renamedNames, completedFiles),
      });
    }
  }

  return {
    totalFiles,
    uploadedCount,
    failed,
    cancelled,
    ...(fatalError ? { fatalError } : {}),
  };
}
