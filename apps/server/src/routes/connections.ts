import { Router, Request, Response } from 'express';
import { connections, ConnectionRecord } from '../services/db.js';
import { decryptField, decryptOptionalField, encryptAndPack, encryptField, unpackAndDecrypt } from '../services/crypto.js';
import { listBuckets, testBucketAccess, S3ConnectionConfig } from '../services/s3.js';
import { isValidBucketName, isValidRegion } from '../utils/validation.js';

const router = Router();

function sendIfVaultLocked(res: Response, err: any): boolean {
  if (err?.code === 'VAULT_LOCKED') {
    res.status(401).json({
      error: err.message || 'Vault is locked. Please log in again.',
      code: 'VAULT_LOCKED',
    });
    return true;
  }
  return false;
}

const INVALID_REGION_MSG = 'Invalid region. Use letters, numbers, dots, and hyphens (max 64 chars).';

function invalidBucketMsg(pathStyle: boolean): string {
  if (pathStyle) {
    return 'Invalid bucket name. Use 3–63 letters, numbers, dots, hyphens, or underscores.';
  }
  return 'Invalid bucket name. Use 3–63 lowercase letters, numbers, dots, and hyphens (enable Path-style URLs for underscores or uppercase).';
}

// Free-text region from the UI (custom providers like Garage). Empty means "use the default".
function parseRegion(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function resolveSourceCredentials(
  sourceConnectionId: unknown,
  accessKey?: string,
  secretKey?: string
): { accessKey: string; secretKey: string } | { error: string; status: number } {
  let source: ConnectionRecord | undefined;

  if (sourceConnectionId !== undefined && sourceConnectionId !== null && sourceConnectionId !== '') {
    const id = Number(sourceConnectionId);
    if (!Number.isInteger(id) || id <= 0) {
      return { error: 'Invalid sourceConnectionId', status: 400 };
    }
    source = connections.getById(id);
    if (!source) {
      return { error: 'Source connection not found', status: 404 };
    }
  }

  return {
    accessKey: accessKey?.trim() || (source ? unpackAndDecrypt(source.access_key_enc) : ''),
    secretKey: secretKey?.trim() || (source ? unpackAndDecrypt(source.secret_key_enc) : ''),
  };
}

// Get all connections (without decrypted creds)
router.get('/', (req: Request, res: Response) => {
  try {
    const rows = connections.getAll();
    const sanitized = rows.map(row => ({
      id: row.id,
      name: row.name,
      endpoint: decryptField(row.endpoint),
      region: row.region,
      forcePathStyle: !!row.force_path_style,
      isActive: !!row.is_active,
      createdAt: row.created_at,
      bucket: decryptOptionalField(row.bucket) || null,
    }));
    res.json({ connections: sanitized });
  } catch (err: any) {
    if (sendIfVaultLocked(res, err)) return;
    console.error('Error listing connections:', err);
    res.status(500).json({ error: 'Failed to list connections' });
  }
});

// Get active connection info
router.get('/active', (req: Request, res: Response) => {
  try {
    const row = connections.getActive();
    if (!row) {
      res.json({ active: null });
      return;
    }
    res.json({
      active: {
        id: row.id,
        name: row.name,
        endpoint: decryptField(row.endpoint),
        region: row.region,
        forcePathStyle: !!row.force_path_style,
        bucket: decryptOptionalField(row.bucket) || null,
      },
    });
  } catch (err: any) {
    if (sendIfVaultLocked(res, err)) return;
    console.error('Error getting active connection:', err);
    res.status(500).json({ error: 'Failed to get active connection' });
  }
});

// Create new connection
router.post('/', async (req: Request, res: Response) => {
  try {
    const { name, endpoint, accessKey, secretKey, forcePathStyle, sourceConnectionId } = req.body;
    const region = parseRegion(req.body.region);
    const bucket = req.body.bucket?.trim() || null;

    const creds = resolveSourceCredentials(sourceConnectionId, accessKey, secretKey);
    if ('error' in creds) {
      res.status(creds.status).json({ error: creds.error });
      return;
    }

    const finalAccessKey = creds.accessKey;
    const finalSecretKey = creds.secretKey;

    if (!name?.trim() || !endpoint?.trim() || !finalAccessKey || !finalSecretKey) {
      res.status(400).json({ error: 'name, endpoint, accessKey, secretKey required and cannot be empty' });
      return;
    }

    const effectivePathStyle = forcePathStyle ?? true;
    if (bucket && !isValidBucketName(bucket, { pathStyle: effectivePathStyle })) {
      res.status(400).json({ error: invalidBucketMsg(effectivePathStyle) });
      return;
    }

    if (region && !isValidRegion(region)) {
      res.status(400).json({ error: INVALID_REGION_MSG });
      return;
    }

    if (!connections.canCreate()) {
      res.status(400).json({ error: 'Maximum connections limit reached (100)' });
      return;
    }

    // Test the connection before persisting so we can warn the user about bad creds
    // upfront. We still save on failure (testPassed=false) -- the user might be
    // configuring ahead of time before the S3 endpoint is ready.
    const config: S3ConnectionConfig = {
      endpoint,
      accessKey: finalAccessKey,
      secretKey: finalSecretKey,
      region: region || 'us-east-1',
      forcePathStyle: forcePathStyle ?? true,
    };

    let testPassed = false;
    let testError: string | undefined;
    try {
      if (bucket) {
        await testBucketAccess(config, bucket);
      } else {
        await listBuckets(config);
      }
      testPassed = true;
    } catch (testErr: any) {
      testError = testErr.message || 'Connection test failed';
      if (process.env.NODE_ENV !== 'production') {
        console.warn(`Connection test failed for '${name}':`, testErr.message);
      }
    }

    // Credentials (and in desktop vault mode, endpoint/bucket) are AES-256-GCM
    // encrypted before touching the DB so an exfiltrated DB file cannot be read offline.
    const accessKeyEnc = encryptAndPack(finalAccessKey);
    const secretKeyEnc = encryptAndPack(finalSecretKey);
    const endpointEnc = encryptField(endpoint);
    const bucketEnc = bucket ? encryptField(bucket) : null;

    const result = connections.create(
      name,
      endpointEnc,
      region || 'us-east-1',
      accessKeyEnc,
      secretKeyEnc,
      forcePathStyle ? 1 : 0,
      bucketEnc
    );

    res.json({ success: true, id: Number(result.lastInsertRowid), testPassed, testError });
  } catch (err: any) {
    if (sendIfVaultLocked(res, err)) return;
    if (err.message?.includes('UNIQUE constraint')) {
      res.status(400).json({ error: 'Connection name already exists' });
      return;
    }
    console.error('Error creating connection:', err);
    res.status(500).json({ error: 'Failed to create connection' });
  }
});

// Update connection
router.put('/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { name, endpoint, accessKey, secretKey, forcePathStyle } = req.body;
    const region = parseRegion(req.body.region);
    const bucket = req.body.bucket !== undefined ? (req.body.bucket?.trim() || null) : undefined;

    if (region && !isValidRegion(region)) {
      res.status(400).json({ error: INVALID_REGION_MSG });
      return;
    }

    const existing = connections.getById(id);
    if (!existing) {
      res.status(404).json({ error: 'Connection not found' });
      return;
    }

    const existingEndpoint = decryptField(existing.endpoint);
    const existingBucket = decryptOptionalField(existing.bucket);
    const effectivePathStyle = forcePathStyle ?? !!existing.force_path_style;
    const finalBucket = bucket !== undefined ? bucket : existingBucket;
    if (finalBucket && !isValidBucketName(finalBucket, { pathStyle: effectivePathStyle })) {
      res.status(400).json({ error: invalidBucketMsg(effectivePathStyle) });
      return;
    }

    // Use existing creds if not provided
    const finalAccessKey = accessKey || unpackAndDecrypt(existing.access_key_enc);
    const finalSecretKey = secretKey || unpackAndDecrypt(existing.secret_key_enc);

    // Test connection
    const config: S3ConnectionConfig = {
      endpoint: endpoint || existingEndpoint,
      accessKey: finalAccessKey,
      secretKey: finalSecretKey,
      region: region || existing.region,
      forcePathStyle: forcePathStyle ?? !!existing.force_path_style,
    };

    let testPassed = false;
    let testError: string | undefined;
    try {
      if (finalBucket) {
        await testBucketAccess(config, finalBucket);
      } else {
        await listBuckets(config);
      }
      testPassed = true;
    } catch (testErr: any) {
      testError = testErr.message || 'Connection test failed';
      if (process.env.NODE_ENV !== 'production') {
        console.warn(`Connection test failed for '${name || existing.name}':`, testErr.message);
      }
    }

    // Encrypt credentials and vault-protected connection metadata
    const accessKeyEnc = encryptAndPack(finalAccessKey);
    const secretKeyEnc = encryptAndPack(finalSecretKey);
    const endpointEnc = encryptField(endpoint || existingEndpoint);
    const bucketEnc = finalBucket ? encryptField(finalBucket) : null;

    connections.update(
      name || existing.name,
      endpointEnc,
      region || existing.region,
      accessKeyEnc,
      secretKeyEnc,
      (forcePathStyle ?? !!existing.force_path_style) ? 1 : 0,
      bucketEnc,
      id
    );

    res.json({ success: true, testPassed, testError });
  } catch (err: any) {
    if (sendIfVaultLocked(res, err)) return;
    if (err.message?.includes('UNIQUE constraint')) {
      res.status(400).json({ error: 'Connection name already exists' });
      return;
    }
    console.error('Error updating connection:', err);
    res.status(500).json({ error: 'Failed to update connection' });
  }
});

// Delete connection
router.delete('/:id', (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = connections.getById(id);

    if (!existing) {
      res.status(404).json({ error: 'Connection not found' });
      return;
    }

    // If deleting the active connection, clear active state first
    if (existing.is_active) {
      connections.clearActive();
    }

    connections.delete(id);
    res.json({ success: true, wasActive: !!existing.is_active });
  } catch (err: any) {
    console.error('Error deleting connection:', err);
    res.status(500).json({ error: 'Failed to delete connection' });
  }
});

// Set active connection
router.post('/:id/activate', (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = connections.getById(id);

    if (!existing) {
      res.status(404).json({ error: 'Connection not found' });
      return;
    }

    connections.setActive(id);
    res.json({ success: true });
  } catch (err: any) {
    console.error('Error activating connection:', err);
    res.status(500).json({ error: 'Failed to activate connection' });
  }
});

// Disconnect (clear active)
router.post('/disconnect', (req: Request, res: Response) => {
  try {
    connections.clearActive();
    res.json({ success: true });
  } catch (err: any) {
    console.error('Error disconnecting:', err);
    res.status(500).json({ error: 'Failed to disconnect' });
  }
});

// Test connection without saving
router.post('/test', async (req: Request, res: Response) => {
  try {
    const { endpoint, accessKey, secretKey, forcePathStyle, sourceConnectionId } = req.body;
    const region = parseRegion(req.body.region);
    const bucket = req.body.bucket?.trim() || null;

    const creds = resolveSourceCredentials(sourceConnectionId, accessKey, secretKey);
    if ('error' in creds) {
      res.status(creds.status).json({ error: creds.error });
      return;
    }

    const finalAccessKey = creds.accessKey;
    const finalSecretKey = creds.secretKey;

    if (!endpoint || !finalAccessKey || !finalSecretKey) {
      res.status(400).json({ error: 'endpoint, accessKey, secretKey required' });
      return;
    }

    const effectivePathStyle = forcePathStyle ?? true;
    if (bucket && !isValidBucketName(bucket, { pathStyle: effectivePathStyle })) {
      res.status(400).json({ error: invalidBucketMsg(effectivePathStyle) });
      return;
    }

    if (region && !isValidRegion(region)) {
      res.status(400).json({ error: INVALID_REGION_MSG });
      return;
    }

    const config: S3ConnectionConfig = {
      endpoint,
      accessKey: finalAccessKey,
      secretKey: finalSecretKey,
      region: region || 'us-east-1',
      forcePathStyle: forcePathStyle ?? true,
    };

    if (bucket) {
      await testBucketAccess(config, bucket);
      res.json({ success: true, bucketCount: 1 });
    } else {
      const buckets = await listBuckets(config);
      res.json({ success: true, bucketCount: buckets.length });
    }
  } catch (err: any) {
    if (sendIfVaultLocked(res, err)) return;
    res.status(400).json({ error: `Connection failed: ${err.message}` });
  }
});

export default router;
