'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { dijkstra, GraphError } = require('./src/dijkstra');

const PUBLIC_DIR = path.join(__dirname, 'public');

const LIMITS = {
  bodyBytes: 1024 * 1024,
  nodes: 5000,
  edges: 50000,
  traceSteps: 50000,
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

const API_INFO = {
  name: 'Dijkstra Pathfinder API',
  endpoints: {
    'POST /api/shortest-path': {
      body: {
        graph: { directed: 'boolean (default false)', nodes: 'string[]', edges: '{from, to, weight>=0}[]' },
        source: 'string',
        target: 'string (optional; omit to get distances to every node)',
        trace: 'boolean (default true; false omits the step-by-step trace)',
      },
      returns: '{ path, distance, distances, previous, settledCount, steps?, elapsedMicros }',
    },
    'GET /api/health': 'liveness probe',
  },
  limits: { nodes: LIMITS.nodes, edges: LIMITS.edges, bodyBytes: LIMITS.bodyBytes },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- static assets: read, hashed and gzipped once at startup ----------
function loadAssets() {
  const assets = new Map();
  const add = (urlPath, file) => {
    const body = fs.readFileSync(file);
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    const compressible = /^(text\/|application\/(json|manifest)|image\/svg)/.test(type);
    assets.set(urlPath, {
      body,
      gzip: compressible ? zlib.gzipSync(body, { level: 9 }) : null,
      etag: `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 20)}"`,
      type,
      // Asset URLs aren't content-hashed, so always revalidate (cheap 304 via ETag).
      // This guarantees a deploy never serves new HTML with stale JS/CSS.
      cache: 'no-cache',
    });
  };
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else add('/' + path.relative(PUBLIC_DIR, full).split(path.sep).join('/'), full);
    }
  };
  walk(PUBLIC_DIR);
  add('/lib/dijkstra.js', path.join(__dirname, 'src', 'dijkstra.js'));
  assets.set('/', assets.get('/index.html'));
  return assets;
}

// ---------- fixed-window rate limiter (per client IP) ----------
function createRateLimiter(limit, windowMs) {
  const hits = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.reset <= now) hits.delete(key);
  }, windowMs);
  sweep.unref();
  return {
    check(key) {
      const now = Date.now();
      let entry = hits.get(key);
      if (!entry || entry.reset <= now) {
        entry = { count: 0, reset: now + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return { ok: entry.count <= limit, retryAfter: Math.ceil((entry.reset - now) / 1000) };
    },
    stop() {
      clearInterval(sweep);
    },
  };
}

function clientIp(req) {
  // Render (and most PaaS) put the original client first in X-Forwarded-For.
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

const acceptsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding'] || '');

function sendJson(req, res, status, obj) {
  let body = Buffer.from(JSON.stringify(obj));
  const headers = { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
  if (body.length > 1024 && acceptsGzip(req)) {
    body = zlib.gzipSync(body);
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = body.length;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': MIME['.txt'], 'Cache-Control': 'no-store' });
  res.end(text);
}

function serveAsset(req, res, asset) {
  const headers = {
    'Content-Type': asset.type,
    'Cache-Control': asset.cache,
    ETag: asset.etag,
    Vary: 'Accept-Encoding',
  };
  if (req.headers['if-none-match'] === asset.etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  let body = asset.body;
  if (asset.gzip && acceptsGzip(req)) {
    body = asset.gzip;
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function readBody(req) {
  const declared = Number(req.headers['content-length']);
  if (declared > LIMITS.bodyBytes) return Promise.reject(new HttpError(413, 'Request body too large.'));
  return new Promise((resolve, reject) => {
    let size = 0;
    let chunks = [];
    req.on('data', (chunk) => {
      if (chunks === null) return; // already rejected; discard the rest
      size += chunk.length;
      if (size > LIMITS.bodyBytes) {
        chunks = null;
        reject(new HttpError(413, 'Request body too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => chunks && resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleShortestPath(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Body must be valid JSON.');
  }
  if (!payload || typeof payload !== 'object') throw new HttpError(400, 'Body must be a JSON object.');
  const { graph, source, target, trace } = payload;
  if (graph && Array.isArray(graph.nodes) && graph.nodes.length > LIMITS.nodes) {
    throw new HttpError(413, `Graphs are limited to ${LIMITS.nodes} nodes.`);
  }
  if (graph && Array.isArray(graph.edges) && graph.edges.length > LIMITS.edges) {
    throw new HttpError(413, `Graphs are limited to ${LIMITS.edges} edges.`);
  }

  const started = process.hrtime.bigint();
  let result;
  try {
    result = dijkstra(graph, source, target, { trace: trace !== false });
  } catch (err) {
    if (err instanceof GraphError) throw new HttpError(400, err.message);
    throw err;
  }
  const elapsedMicros = Math.round(Number(process.hrtime.bigint() - started) / 1000);
  if (result.steps && result.steps.length > LIMITS.traceSteps) {
    result.steps = result.steps.slice(0, LIMITS.traceSteps);
    result.traceTruncated = true;
  }
  sendJson(req, res, 200, { ...result, elapsedMicros });
}

function createApp({ rateLimit = 120, rateWindowMs = 60_000, log = true } = {}) {
  const assets = loadAssets();
  const limiter = createRateLimiter(rateLimit, rateWindowMs);

  async function route(req, res, pathname) {
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
        });
        return res.end();
      }
      if (pathname === '/api/health') {
        return sendJson(req, res, 200, { status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
      }
      if (pathname === '/api' || pathname === '/api/') return sendJson(req, res, 200, API_INFO);
      if (pathname === '/api/shortest-path') {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST, OPTIONS');
          throw new HttpError(405, 'Use POST.');
        }
        const { ok, retryAfter } = limiter.check(clientIp(req));
        if (!ok) {
          res.setHeader('Retry-After', String(retryAfter));
          throw new HttpError(429, 'Too many requests. Please slow down.');
        }
        return handleShortestPath(req, res);
      }
      throw new HttpError(404, 'Unknown API endpoint.');
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return sendText(res, 405, 'Method not allowed');
    }
    const asset = assets.get(pathname);
    if (!asset) return sendText(res, 404, 'Not found');
    return serveAsset(req, res, asset);
  }

  const server = http.createServer((req, res) => {
    const started = process.hrtime.bigint();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    if (req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      return sendText(res, 400, 'Bad request');
    }

    if (log) {
      res.on('finish', () => {
        if (pathname === '/api/health') return;
        const ms = (Number(process.hrtime.bigint() - started) / 1e6).toFixed(1);
        console.log(`${req.method} ${pathname} ${res.statusCode} ${ms}ms`);
      });
    }

    route(req, res, pathname).catch((err) => {
      const isHttp = err instanceof HttpError;
      if (!isHttp) console.error(err);
      if (res.headersSent) return res.destroy();
      const status = isHttp ? err.status : 500;
      const message = isHttp ? err.message : 'Internal server error.';
      if (status === 413) {
        // Discard the rest of an oversized upload so the client can read the 413,
        // close the connection afterwards, and hard-stop clients that keep sending.
        req.resume();
        res.setHeader('Connection', 'close');
        setTimeout(() => req.socket.destroy(), 5000).unref();
      }
      if (pathname.startsWith('/api')) sendJson(req, res, status, { error: message });
      else sendText(res, status, message);
    });
  });

  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 65_000; // longer than typical load-balancer idle timeouts
  server.on('close', () => limiter.stop());
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createApp({ rateLimit: Number(process.env.RATE_LIMIT_PER_MIN) || 120 });
  server.listen(port, () => console.log(`Dijkstra Pathfinder listening on http://localhost:${port}`));

  const shutdown = (signal) => {
    console.log(`${signal} received, shutting down gracefully`);
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
}

module.exports = { createApp, LIMITS };
