'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');

const graph = {
  nodes: ['A', 'B', 'C'],
  edges: [
    { from: 'A', to: 'B', weight: 4 },
    { from: 'B', to: 'C', weight: 1 },
    { from: 'A', to: 'C', weight: 7 },
  ],
};

async function startServer(t, options = {}) {
  const server = createApp({ log: false, ...options });
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://localhost:${server.address().port}`;
}

const post = (base, body, headers = {}) =>
  fetch(`${base}/api/shortest-path`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('serves the playground with security headers', async (t) => {
  const base = await startServer(t);
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(await res.text(), /Dijkstra Playground/);
});

test('serves every asset the page references', async (t) => {
  const base = await startServer(t);
  for (const asset of ['/style.css', '/js/app.js', '/js/lib.js', '/js/graph-mode.js', '/js/grid-mode.js', '/lib/dijkstra.js', '/favicon.svg', '/manifest.webmanifest', '/robots.txt']) {
    const res = await fetch(`${base}${asset}`);
    assert.equal(res.status, 200, asset);
  }
});

test('static assets are gzipped and support ETag revalidation', async (t) => {
  const base = await startServer(t);
  const res = await fetch(`${base}/style.css`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(res.headers.get('content-encoding'), 'gzip');
  const etag = res.headers.get('etag');
  assert.ok(etag);
  const again = await fetch(`${base}/style.css`, { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);
});

test('unknown paths and traversal attempts return 404', async (t) => {
  const base = await startServer(t);
  assert.equal((await fetch(`${base}/nope`)).status, 404);
  assert.equal((await fetch(`${base}/..%2Fserver.js`)).status, 404);
  assert.equal((await fetch(`${base}/%2e%2e/package.json`)).status, 404);
  const api = await fetch(`${base}/api/nope`);
  assert.equal(api.status, 404);
  assert.ok((await api.json()).error);
});

test('health check and API description', async (t) => {
  const base = await startServer(t);
  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');
  const info = await fetch(`${base}/api`);
  assert.ok((await info.json()).endpoints);
});

test('POST /api/shortest-path returns the path', async (t) => {
  const base = await startServer(t);
  const res = await post(base, { graph, source: 'A', target: 'C' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.path, ['A', 'B', 'C']);
  assert.equal(body.distance, 5);
  assert.ok(Array.isArray(body.steps));
  assert.equal(typeof body.elapsedMicros, 'number');
});

test('trace: false omits steps', async (t) => {
  const base = await startServer(t);
  const body = await (await post(base, { graph, source: 'A', target: 'C', trace: false })).json();
  assert.equal(body.steps, undefined);
  assert.equal(body.distance, 5);
});

test('API rejects bad input with clear errors', async (t) => {
  const base = await startServer(t);
  assert.equal((await post(base, 'not json')).status, 400);
  assert.equal((await post(base, 'null')).status, 400);
  assert.equal((await post(base, { graph, source: 'Z' })).status, 400);
  const neg = await post(base, { graph: { nodes: ['A', 'B'], edges: [{ from: 'A', to: 'B', weight: -2 }] }, source: 'A' });
  assert.equal(neg.status, 400);
  assert.match((await neg.json()).error, /negative/);
  const wrongMethod = await fetch(`${base}/api/shortest-path`);
  assert.equal(wrongMethod.status, 405);
});

test('API rejects oversized graphs and bodies', async (t) => {
  const base = await startServer(t);
  const nodes = Array.from({ length: 5001 }, (_, i) => `n${i}`);
  assert.equal((await post(base, { graph: { nodes, edges: [] }, source: 'n0' })).status, 413);
  const huge = JSON.stringify({ pad: 'x'.repeat(1024 * 1024 + 10) });
  assert.equal((await post(base, huge)).status, 413);
});

test('API supports CORS preflight', async (t) => {
  const base = await startServer(t);
  const res = await fetch(`${base}/api/shortest-path`, { method: 'OPTIONS' });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('access-control-allow-methods'), /POST/);
});

test('API is rate limited per client', async (t) => {
  const base = await startServer(t, { rateLimit: 3 });
  const headers = { 'X-Forwarded-For': '203.0.113.7' };
  for (let i = 0; i < 3; i++) assert.equal((await post(base, { graph, source: 'A' }, headers)).status, 200);
  const limited = await post(base, { graph, source: 'A' }, headers);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  // A different client is unaffected.
  assert.equal((await post(base, { graph, source: 'A' }, { 'X-Forwarded-For': '198.51.100.1' })).status, 200);
});

test('HSTS is sent only behind HTTPS', async (t) => {
  const base = await startServer(t);
  assert.equal((await fetch(`${base}/`)).headers.get('strict-transport-security'), null);
  const https = await fetch(`${base}/`, { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.match(https.headers.get('strict-transport-security'), /max-age/);
});
