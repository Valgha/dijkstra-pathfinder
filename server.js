'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { dijkstra, GraphError } = require('./src/dijkstra');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 256 * 1024;
const MAX_NODES = 2000;
const MAX_EDGES = 20000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new GraphError('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleShortestPath(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (err) {
    return sendJson(res, 400, { error: err instanceof GraphError ? err.message : 'Body must be valid JSON.' });
  }
  const { graph, source, target } = payload || {};
  if (graph && Array.isArray(graph.nodes) && graph.nodes.length > MAX_NODES) {
    return sendJson(res, 413, { error: `Graphs are limited to ${MAX_NODES} nodes.` });
  }
  if (graph && Array.isArray(graph.edges) && graph.edges.length > MAX_EDGES) {
    return sendJson(res, 413, { error: `Graphs are limited to ${MAX_EDGES} edges.` });
  }
  try {
    const started = process.hrtime.bigint();
    const result = dijkstra(graph, source, target);
    const micros = Number(process.hrtime.bigint() - started) / 1000;
    return sendJson(res, 200, { ...result, elapsedMicros: Math.round(micros) });
  } catch (err) {
    if (err instanceof GraphError) return sendJson(res, 400, { error: err.message });
    console.error(err);
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.normalize(path.join(PUBLIC_DIR, relative));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'public, max-age=300',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/api/health') return sendJson(res, 200, { status: 'ok' });
  if (pathname === '/api/shortest-path') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Use POST.' });
    return handleShortestPath(req, res);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    return res.end();
  }
  return serveStatic(req, res);
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Dijkstra Pathfinder listening on http://localhost:${PORT}`));
}

module.exports = server;
