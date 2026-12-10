'use strict';

/**
 * Binary min-heap keyed by priority. Supports lazy deletion: stale entries
 * are skipped by the caller when popped.
 */
class MinHeap {
  constructor() {
    this.items = [];
  }

  get size() {
    return this.items.length;
  }

  push(node, priority) {
    this.items.push({ node, priority });
    this.#bubbleUp(this.items.length - 1);
  }

  pop() {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0) {
      this.items[0] = last;
      this.#sinkDown(0);
    }
    return top;
  }

  #bubbleUp(i) {
    const a = this.items;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent].priority <= a[i].priority) break;
      [a[parent], a[i]] = [a[i], a[parent]];
      i = parent;
    }
  }

  #sinkDown(i) {
    const a = this.items;
    const n = a.length;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let smallest = i;
      if (l < n && a[l].priority < a[smallest].priority) smallest = l;
      if (r < n && a[r].priority < a[smallest].priority) smallest = r;
      if (smallest === i) break;
      [a[smallest], a[i]] = [a[i], a[smallest]];
      i = smallest;
    }
  }
}

/**
 * Validate and normalise a graph payload.
 * @param {{nodes: string[], edges: {from: string, to: string, weight: number}[], directed?: boolean}} graph
 * @returns {Map<string, {to: string, weight: number}[]>} adjacency list
 */
function buildAdjacency(graph) {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new GraphError('Graph must have "nodes" and "edges" arrays.');
  }
  const adj = new Map();
  for (const id of graph.nodes) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new GraphError('Every node id must be a non-empty string.');
    }
    if (adj.has(id)) throw new GraphError(`Duplicate node id "${id}".`);
    adj.set(id, []);
  }
  for (const e of graph.edges) {
    if (!e || !adj.has(e.from) || !adj.has(e.to)) {
      throw new GraphError(`Edge references unknown node: ${JSON.stringify(e)}.`);
    }
    const w = Number(e.weight);
    if (!Number.isFinite(w)) throw new GraphError(`Edge ${e.from}→${e.to} has a non-numeric weight.`);
    if (w < 0) {
      throw new GraphError(`Edge ${e.from}→${e.to} has negative weight ${w}. Dijkstra requires non-negative weights.`);
    }
    adj.get(e.from).push({ to: e.to, weight: w });
    if (!graph.directed) adj.get(e.to).push({ to: e.from, weight: w });
  }
  return adj;
}

class GraphError extends Error {}

/**
 * Dijkstra's shortest path algorithm with a step-by-step trace.
 *
 * @param {object} graph   { nodes, edges, directed }
 * @param {string} source  start node id
 * @param {string} [target] optional end node id; search stops early once it is settled
 * @returns {{
 *   distances: Record<string, number|null>,
 *   previous: Record<string, string|null>,
 *   path: string[],
 *   distance: number|null,
 *   steps: object[]
 * }}
 */
function dijkstra(graph, source, target) {
  const adj = buildAdjacency(graph);
  if (!adj.has(source)) throw new GraphError(`Unknown source node "${source}".`);
  if (target !== undefined && target !== null && !adj.has(target)) {
    throw new GraphError(`Unknown target node "${target}".`);
  }

  const dist = new Map();
  const prev = new Map();
  const settled = new Set();
  for (const id of adj.keys()) {
    dist.set(id, Infinity);
    prev.set(id, null);
  }
  dist.set(source, 0);

  const steps = [{ type: 'init', node: source, distance: 0 }];
  const heap = new MinHeap();
  heap.push(source, 0);

  while (heap.size > 0) {
    const { node: u, priority: d } = heap.pop();
    if (settled.has(u) || d > dist.get(u)) continue; // stale heap entry
    settled.add(u);
    steps.push({ type: 'visit', node: u, distance: d });

    if (u === target) break;

    for (const { to: v, weight } of adj.get(u)) {
      if (settled.has(v)) continue;
      const candidate = d + weight;
      const improved = candidate < dist.get(v);
      steps.push({
        type: 'relax',
        from: u,
        to: v,
        weight,
        candidate,
        previous: toJson(dist.get(v)),
        improved,
      });
      if (improved) {
        dist.set(v, candidate);
        prev.set(v, u);
        heap.push(v, candidate);
      }
    }
  }

  let path = [];
  let distance = null;
  if (target !== undefined && target !== null && dist.get(target) !== Infinity) {
    for (let at = target; at !== null; at = prev.get(at)) path.push(at);
    path.reverse();
    distance = dist.get(target);
  }
  steps.push({ type: 'done', path, distance });

  return {
    distances: Object.fromEntries([...dist].map(([k, v]) => [k, toJson(v)])),
    previous: Object.fromEntries(prev),
    path,
    distance,
    steps,
  };
}

// JSON has no Infinity; unreachable distances are reported as null.
function toJson(n) {
  return n === Infinity ? null : n;
}

module.exports = { dijkstra, MinHeap, GraphError };
