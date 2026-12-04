// API and Network Constants
export const API_TIMEOUTS = {
  DEFAULT: 30000,           // 30 seconds - standard operations
  UPLOAD: 300000,           // 5 minutes - file uploads
  DELETE_BUCKET: 120000,    // 2 minutes - bucket deletion (empties first)
  DELETE_FOLDER: 120000,    // 2 minutes - recursive folder deletion
  RENAME: 60000,            // 1 minute - rename (copy + delete)
  CONNECTION_TEST: 60000,   // 1 minute - connection testing
  ZIP_PREPARE: 120000,      // 2 minutes - expanding folders before a zip download starts
} as const;

// UI Constants
export const UI_DELAYS = {
  SEARCH_DEBOUNCE: 150,     // Debounce delay for search inputs (ms)
} as const;

// Validation Constants
export const VALIDATION = {
  BUCKET_NAME_MIN: 3,
  BUCKET_NAME_MAX: 63,
  OBJECT_KEY_MAX: 1024,
  FILE_NAME_MAX: 255,
} as const;

// Pagination Constants
export const PAGINATION = {
  OBJECTS_PER_PAGE: 1000,   // S3 list objects limit
  MAX_LOAD_ALL_OBJECTS: 10000, // Safety cap when loading all items for client-side sorting
  ROW_HEIGHT: 44,           // Height of each row in virtual scroll (px)
  ROW_HEIGHT_WITH_PATH: 60, // Height of each row when parent path is displayed (px)
  OVERSCAN_COUNT: 20,       // Extra rows to render above/below viewport
  LOAD_MORE_THRESHOLD: 20,  // Start loading more when within this many items of the end
} as const;

// Batch Upload Constants
export const UPLOAD_BATCH = {
  MAX_FILES_PER_BATCH: 20,
  MAX_BYTES_PER_BATCH: 25 * 1024 * 1024, // 25 MB per HTTP batch
  MAX_FILE_SIZE: 500 * 1024 * 1024,      // 500 MB per file (matches server)
} as const;

// Storage Keys
export const STORAGE_KEYS = {
  THEME: 's3-finder-theme',
  WELCOME_DISMISSED: 's3-finder-welcome-dismissed',
  SIDEBAR_COLLAPSED: 's3-finder-sidebar-collapsed',
} as const;

