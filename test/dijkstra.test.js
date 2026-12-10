'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dijkstra, MinHeap, GraphError } = require('../src/dijkstra');
const server = require('../server');

const classic = {
  nodes: ['A', 'B', 'C', 'D', 'E', 'F'],
  edges: [
    { from: 'A', to: 'B', weight: 7 },
    { from: 'A', to: 'C', weight: 9 },
    { from: 'A', to: 'F', weight: 14 },
    { from: 'B', to: 'C', weight: 10 },
    { from: 'B', to: 'D', weight: 15 },
    { from: 'C', to: 'D', weight: 11 },
    { from: 'C', to: 'F', weight: 2 },
    { from: 'D', to: 'E', weight: 6 },
    { from: 'E', to: 'F', weight: 9 },
  ],
};

test('MinHeap pops in ascending priority order', () => {
  const h = new MinHeap();
  [5, 3, 8, 1, 9, 2, 7].forEach((p) => h.push(`n${p}`, p));
  const out = [];
  while (h.size) out.push(h.pop().priority);
  assert.deepEqual(out, [1, 2, 3, 5, 7, 8, 9]);
});

test('finds the classic shortest path A→E', () => {
  const r = dijkstra(classic, 'A', 'E');
  assert.deepEqual(r.path, ['A', 'C', 'F', 'E']);
  assert.equal(r.distance, 20);
});

test('computes all distances when no target is given', () => {
  const r = dijkstra(classic, 'A');
  assert.deepEqual(r.distances, { A: 0, B: 7, C: 9, D: 20, E: 20, F: 11 });
  assert.deepEqual(r.path, []);
});

test('respects edge direction', () => {
  const g = { directed: true, nodes: ['A', 'B'], edges: [{ from: 'A', to: 'B', weight: 1 }] };
  assert.equal(dijkstra(g, 'A', 'B').distance, 1);
  const back = dijkstra(g, 'B', 'A');
  assert.equal(back.distance, null);
  assert.deepEqual(back.path, []);
});

test('unreachable nodes report null distance', () => {
  const g = { nodes: ['A', 'B', 'Z'], edges: [{ from: 'A', to: 'B', weight: 2 }] };
  assert.equal(dijkstra(g, 'A').distances.Z, null);
});

test('source equal to target', () => {
  const r = dijkstra(classic, 'C', 'C');
  assert.deepEqual(r.path, ['C']);
  assert.equal(r.distance, 0);
});

test('zero-weight edges are allowed', () => {
  const g = { nodes: ['A', 'B', 'C'], edges: [{ from: 'A', to: 'B', weight: 0 }, { from: 'B', to: 'C', weight: 0 }] };
  assert.equal(dijkstra(g, 'A', 'C').distance, 0);
});

test('rejects negative weights and bad input', () => {
  const neg = { nodes: ['A', 'B'], edges: [{ from: 'A', to: 'B', weight: -1 }] };
  assert.throws(() => dijkstra(neg, 'A', 'B'), GraphError);
  assert.throws(() => dijkstra(classic, 'Q'), GraphError);
  assert.throws(() => dijkstra({ nodes: ['A', 'A'], edges: [] }, 'A'), GraphError);
  assert.throws(() => dijkstra({}, 'A'), GraphError);
});

test('trace starts with init, ends with done, and visits each node once', () => {
  const r = dijkstra(classic, 'A');
  assert.equal(r.steps[0].type, 'init');
  assert.equal(r.steps.at(-1).type, 'done');
  const visits = r.steps.filter((s) => s.type === 'visit').map((s) => s.node);
  assert.equal(new Set(visits).size, visits.length);
  assert.equal(visits.length, 6);
});

test('matches brute-force Floyd–Warshall on random graphs', () => {
  for (let trial = 0; trial < 50; trial++) {
    const n = 2 + Math.floor(Math.random() * 12);
    const nodes = Array.from({ length: n }, (_, i) => `n${i}`);
    const edges = [];
    for (let i = 0; i < n * 2; i++) {
      const a = Math.floor(Math.random() * n);
      const b = Math.floor(Math.random() * n);
      if (a !== b) edges.push({ from: nodes[a], to: nodes[b], weight: Math.floor(Math.random() * 20) });
    }
    const directed = Math.random() < 0.5;
    const fw = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : Infinity)));
    for (const e of edges) {
      const a = nodes.indexOf(e.from);
      const b = nodes.indexOf(e.to);
      fw[a][b] = Math.min(fw[a][b], e.weight);
      if (!directed) fw[b][a] = Math.min(fw[b][a], e.weight);
    }
    for (let k = 0; k < n; k++)
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) if (fw[i][k] + fw[k][j] < fw[i][j]) fw[i][j] = fw[i][k] + fw[k][j];

    const r = dijkstra({ nodes, edges, directed }, 'n0');
    nodes.forEach((id, j) => {
      const expected = fw[0][j] === Infinity ? null : fw[0][j];
      assert.equal(r.distances[id], expected, `trial ${trial}, node ${id}`);
    });
  }
});

test('HTTP API returns a shortest path and validates input', async (t) => {
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;

  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);

  const ok = await fetch(`${base}/api/shortest-path`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ graph: classic, source: 'A', target: 'E' }),
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.deepEqual(body.path, ['A', 'C', 'F', 'E']);

  const bad = await fetch(`${base}/api/shortest-path`, { method: 'POST', body: 'not json' });
  assert.equal(bad.status, 400);

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Dijkstra/);

  const traversal = await fetch(`${base}/..%2Fserver.js`);
  assert.notEqual(traversal.status, 200);
});
