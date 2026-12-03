import './env.js';
import express from 'express';
import session from 'express-session';
import helmet from 'helmet';
import http from 'http';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

import { SQLiteStore, preferences, closeDb, clearAllSessions } from './services/db.js';
import { lockVault } from './services/crypto.js';
import { requireAuth, authReady } from './middleware/auth.js';
import { parseTrustProxy } from './utils/security.js';
import authRouter from './routes/auth.js';
import bucketsRouter from './routes/buckets.js';
import objectsRouter from './routes/objects.js';
import connectionsRouter from './routes/connections.js';
import setupRouter from './routes/setup.js';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// Security headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'"],
    },
  },
}));

// Default to false when running without a reverse proxy so spoofed X-Forwarded-For
// headers cannot bypass IP rate limits. Set TRUST_PROXY=1 behind a single reverse proxy.
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

// Body parsing
app.use(express.json({ limit: '10mb' }));

// Monkey-patch res.json to log 5xx responses -- we intercept here instead of
// relying on the global error handler because many routes catch errors themselves
// and return structured JSON without re-throwing.
app.use((req, res, next) => {
  const originalJson = res.json;
  // @ts-ignore
  res.json = function (body) {
    if (res.statusCode >= 500) {
      console.error(`[${req.method}] ${req.url} returned ${res.statusCode}:`, body);
    }
    return originalJson.call(this, body);
  };
  next();
});

// Session secret priority:
// - Desktop mode: strictly ephemeral per-launch in RAM so no session token survives restart or disk theft.
// - Server/Docker mode: DB (setup wizard) > env var > random fallback.
let sessionSecret: string | undefined;
if (process.env.DESKTOP_MODE === 'true') {
  sessionSecret = crypto.randomBytes(32).toString('hex');
  preferences.delete('session_secret');
  clearAllSessions();
  console.log('Desktop mode: Ephemeral session secret generated');
} else {
  sessionSecret = preferences.get('session_secret') || process.env.SESSION_SECRET;
  if (!sessionSecret) {
    sessionSecret = crypto.randomBytes(32).toString('hex');
    console.warn('WARNING: SESSION_SECRET not set, generating random secret. Sessions will invalidate on restart.');
  } else {
    console.log('Using configured session secret');
  }
}

app.use(session({
  name: 'sid',
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  store: new SQLiteStore() as any,
  cookie: {
    // 'auto' lets express-session use the trust proxy setting to decide:
    // secure over HTTPS, plain over HTTP. This is critical for self-hosted
    // Docker deployments accessed via http://localhost without a TLS proxy.
    secure: 'auto',
    httpOnly: true,
    sameSite: 'strict',
    maxAge: 24 * 60 * 60 * 1000, // 1 day default
  },
}));

// Auth routes (no auth required)
app.use('/api/auth', authRouter);
app.use('/api/setup', setupRouter);


// Health check (no auth required)
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Protected API routes
app.use('/api/buckets', requireAuth, bucketsRouter);
app.use('/api/objects', requireAuth, objectsRouter);
app.use('/api/connections', requireAuth, connectionsRouter);

// Global Error Handler
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err?.code === 'VAULT_LOCKED') {
    if (!res.headersSent) {
      res.status(401).json({
        error: err.message || 'Vault is locked. Please log in again.',
        code: 'VAULT_LOCKED',
      });
    }
    return;
  }
  console.error('Unhandled Server Error:', err);
  if (!res.headersSent) {
    // Don't expose error details in production
    const message = process.env.NODE_ENV === 'production'
      ? 'Internal Server Error'
      : err.message;
    res.status(500).json({ error: message });
  }
});

// Serve static files if they exist (Production / Docker / Desktop)
const publicPath = process.env.PUBLIC_DIR || path.join(__dirname, '..', 'public');

if (fs.existsSync(publicPath)) {
  console.log(`Serving static files from: ${publicPath}`);
  app.use(express.static(publicPath));

  // SPA catch-all: any non-API, non-static route falls through to index.html
  // so client-side routing (React Router, etc.) can handle it.
  app.get('*', (req, res) => {
    res.sendFile(path.join(publicPath, 'index.html'));
  });
} else {
  console.log(`Static files not found at ${publicPath} (Running in API-only/Dev mode)`);
}

export interface ServerHandle {
  server: http.Server;
  port: number;
  host: string;
  lockVault: () => void;
  close: () => Promise<void>;
}

function listenAsync(server: http.Server, port: number, host?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolve(addr.port);
      } else {
        resolve(port);
      }
    };

    server.once('error', onError);
    server.once('listening', onListening);
    if (host) {
      server.listen(port, host);
    } else {
      server.listen(port);
    }
  });
}

export async function startServer(options?: {
  host?: string;
  port?: number;
  fallbackRandomPort?: boolean;
}): Promise<ServerHandle> {
  await authReady;

  const requestedPort = options?.port ?? (
    process.env.PORT !== undefined && process.env.PORT !== ''
      ? Number(process.env.PORT)
      : 3000
  );
  const host = options?.host ?? process.env.HOST;
  const server = http.createServer(app);

  let actualPort: number;
  try {
    actualPort = await listenAsync(server, requestedPort, host);
  } catch (err: any) {
    if (options?.fallbackRandomPort && err?.code === 'EADDRINUSE' && requestedPort !== 0) {
      actualPort = await listenAsync(server, 0, host);
    } else {
      throw err;
    }
  }

  const displayHost = host || 'localhost';
  console.log(`S3 Finder running on http://${displayHost}:${actualPort}`);
  console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);

  const lockActiveVault = () => {
    lockVault();
    clearAllSessions();
  };

  return {
    server,
    port: actualPort,
    host: displayHost,
    lockVault: lockActiveVault,
    close: async () => {
      lockActiveVault();
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };

        const timer = setTimeout(finish, 1500);
        timer.unref();

        server.close(finish);
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      });
      closeDb();
    },
  };
}

const isDirectRun = Boolean(process.argv[1] && path.resolve(process.argv[1]) === __filename);
if (isDirectRun && process.env.DESKTOP_EMBEDDED !== 'true') {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
