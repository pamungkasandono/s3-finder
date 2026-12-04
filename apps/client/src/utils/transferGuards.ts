export interface UploadTarget {
  bucket: string;
  prefix: string;
}

export function normalizeFolderPrefix(key: string): string {
  const trimmed = key.replace(/^\/+/, '');
  if (!trimmed) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

export function isBucketLockedByUpload(
  bucketName: string | null | undefined,
  target: UploadTarget | null
): boolean {
  if (!bucketName || !target) return false;
  return target.bucket === bucketName;
}

/**
 * Returns true when an object is the target folder of an active upload or one of
 * its ancestor folders, preventing rename/delete operations that would split
 * incoming batch files across old and new prefixes.
 */
export function isObjectLockedByUpload(
  bucket: string | null | undefined,
  key: string,
  isFolder: boolean,
  target: UploadTarget | null
): boolean {
  if (!bucket || !target || target.bucket !== bucket || !isFolder) {
    return false;
  }

  const targetPrefix = normalizeFolderPrefix(target.prefix);
  if (!targetPrefix) {
    return false;
  }

  const folderPrefix = normalizeFolderPrefix(key);
  if (!folderPrefix) {
    return false;
  }

  return targetPrefix === folderPrefix || targetPrefix.startsWith(folderPrefix);
}

export function hasAnyLockedObject(
  bucket: string | null | undefined,
  objects: ReadonlyArray<{ key: string; isFolder: boolean }>,
  target: UploadTarget | null
): boolean {
  if (!bucket || !target || objects.length === 0) return false;
  return objects.some(obj => isObjectLockedByUpload(bucket, obj.key, obj.isFolder, target));
}
