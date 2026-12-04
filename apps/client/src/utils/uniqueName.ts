/**
 * Utility functions for generating unique file/folder names
 */

function splitBaseAndExt(baseName: string, isFolder: boolean): { nameWithoutExt: string; ext: string } {
    let nameWithoutExt: string;
    let ext: string;

    if (isFolder) {
        nameWithoutExt = baseName;
        ext = '';
    } else {
        const lastDot = baseName.lastIndexOf('.');
        if (lastDot > 0) {
            nameWithoutExt = baseName.substring(0, lastDot);
            ext = baseName.substring(lastDot);
        } else {
            nameWithoutExt = baseName;
            ext = '';
        }
    }

    // Strip an existing "(n)" suffix first so re-uploading "file (1).jpg" becomes
    // "file (2).jpg" instead of the ugly "file (1) (1).jpg".
    const suffixMatch = nameWithoutExt.match(/^(.+)\s*\((\d+)\)$/);
    if (suffixMatch) {
        nameWithoutExt = suffixMatch[1].trim();
    }

    return { nameWithoutExt, ext };
}

function generateUniqueNameFromLowerSet(
    baseName: string,
    existingNamesLower: Set<string>,
    isFolder: boolean = false,
    stemCounters?: Map<string, number>
): string {
    if (!existingNamesLower.has(baseName.toLowerCase())) {
        return baseName;
    }

    const { nameWithoutExt, ext } = splitBaseAndExt(baseName, isFolder);
    const stemKey = `${nameWithoutExt.toLowerCase()}\0${ext.toLowerCase()}`;
    const startCounter = stemCounters?.get(stemKey) ?? 1;
    const maxCounter = startCounter + existingNamesLower.size + 2;

    let counter = startCounter;
    let newName: string;

    do {
        newName = `${nameWithoutExt} (${counter})${ext}`;
        counter++;
    } while (existingNamesLower.has(newName.toLowerCase()) && counter < maxCounter);

    stemCounters?.set(stemKey, counter);
    return newName;
}

/**
 * Generate a unique name by appending (1), (2), etc. if the name already exists
 * @param baseName - The original name (e.g., "photo.jpg" or "folder")
 * @param existingNames - Set of names that already exist (case-insensitive comparison)
 * @param isFolder - Whether this is a folder (affects how extension is handled)
 * @returns A unique name
 */
export function generateUniqueName(
    baseName: string,
    existingNames: Set<string>,
    isFolder: boolean = false
): string {
    // S3 keys are technically case-sensitive, but users don't expect "Photo.jpg"
    // and "photo.jpg" to coexist in the same folder, so we compare case-insensitively.
    const existingNamesLower = new Set(
        Array.from(existingNames).map(n => n.toLowerCase())
    );
    return generateUniqueNameFromLowerSet(baseName, existingNamesLower, isFolder);
}

/**
 * Process a list of files to upload, generating unique names for duplicates in O(N) time.
 * @param files - Array of files to upload
 * @param existingNames - Set of names that already exist in the current folder
 * @returns Map of original file to new unique name
 */
export function resolveUploadConflicts<T extends { name: string }>(
    files: ReadonlyArray<T>,
    existingNames: Set<string>
): Map<T, string> {
    const result = new Map<T, string>();
    // Tracks names we've already assigned in *this* batch. Without this, uploading
    // three copies of "photo.jpg" at once would all resolve to "photo (1).jpg".
    const usedNamesLower = new Set(
        Array.from(existingNames).map(n => n.toLowerCase())
    );
    const stemCounters = new Map<string, number>();

    for (const file of files) {
        const uniqueName = generateUniqueNameFromLowerSet(file.name, usedNamesLower, false, stemCounters);
        result.set(file, uniqueName);
        usedNamesLower.add(uniqueName.toLowerCase());
    }

    return result;
}

/**
 * Check if a name conflicts with existing objects
 * @param name - The name to check
 * @param existingNames - Set of existing names
 * @returns true if there's a conflict
 */
export function hasNameConflict(name: string, existingNames: Set<string>): boolean {
    const existingNamesLower = new Set(
        Array.from(existingNames).map(n => n.toLowerCase())
    );
    return existingNamesLower.has(name.toLowerCase());
}
