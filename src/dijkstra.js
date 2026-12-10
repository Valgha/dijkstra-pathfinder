/*
 * Dijkstra's shortest path algorithm with an optional step-by-step trace.
 *
 * Universal module: loaded with require() on the server and as a plain
 * <script> in the browser (exposed as window.Dijkstra), so the playground and
 * the HTTP API run exactly the same code.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Dijkstra = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * Binary min-heap keyed by priority. Dijkstra uses lazy deletion: instead of
   * decrease-key, a node is pushed again and stale entries are skipped on pop.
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

  class GraphError extends Error {
    constructor(message) {
      super(message);
      this.name = 'GraphError';
    }
  }

  /**
   * Validate a graph payload and build an adjacency list.
   * @param {{nodes: string[], edges: {from: string, to: string, weight: number}[], directed?: boolean}} graph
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
        throw new GraphError(`Edge references an unknown node: ${JSON.stringify(e)}.`);
      }
      const w = typeof e.weight === 'number' ? e.weight : Number(e.weight);
      if (!Number.isFinite(w)) throw new GraphError(`Edge ${e.from}→${e.to} has a non-numeric weight.`);
      if (w < 0) {
        throw new GraphError(
          `Edge ${e.from}→${e.to} has negative weight ${w}. Dijkstra's algorithm requires non-negative weights.`
        );
      }
      adj.get(e.from).push({ to: e.to, weight: w });
      if (!graph.directed) adj.get(e.to).push({ to: e.from, weight: w });
    }
    return adj;
  }

  // JSON has no Infinity, so unreachable distances are reported as null.
  const toJson = (n) => (n === Infinity ? null : n);

  /**
   * @param {object} graph            { nodes, edges, directed }
   * @param {string} source           start node id
   * @param {string} [target]         optional end node id; the search stops once it is settled
   * @param {{trace?: boolean}} [options]  trace=false skips recording steps (faster, smaller)
   */
  function dijkstra(graph, source, target, options = {}) {
    const adj = buildAdjacency(graph);
    const hasTarget = target !== undefined && target !== null;
    if (!adj.has(source)) throw new GraphError(`Unknown source node "${source}".`);
    if (hasTarget && !adj.has(target)) throw new GraphError(`Unknown target node "${target}".`);

    const record = options.trace !== false;
    const steps = record ? [{ type: 'init', node: source, distance: 0 }] : null;

    const dist = new Map();
    const prev = new Map();
    const settled = new Set();
    for (const id of adj.keys()) {
      dist.set(id, Infinity);
      prev.set(id, null);
    }
    dist.set(source, 0);

    const heap = new MinHeap();
    heap.push(source, 0);

    while (heap.size > 0) {
      const { node: u, priority: d } = heap.pop();
      if (settled.has(u) || d > dist.get(u)) continue; // stale heap entry
      settled.add(u);
      if (record) steps.push({ type: 'visit', node: u, distance: d });

      if (hasTarget && u === target) break;

      for (const { to: v, weight } of adj.get(u)) {
        if (settled.has(v)) continue;
        const candidate = d + weight;
        const before = dist.get(v);
        const improved = candidate < before;
        if (record) {
          steps.push({ type: 'relax', from: u, to: v, weight, candidate, previous: toJson(before), improved });
        }
        if (improved) {
          dist.set(v, candidate);
          prev.set(v, u);
          heap.push(v, candidate);
        }
      }
    }

    const path = [];
    let distance = null;
    if (hasTarget && dist.get(target) !== Infinity) {
      for (let at = target; at !== null; at = prev.get(at)) path.push(at);
      path.reverse();
      distance = dist.get(target);
    }
    if (record) steps.push({ type: 'done', path, distance });

    const result = {
      path,
      distance,
      distances: Object.fromEntries([...dist].map(([k, v]) => [k, toJson(v)])),
      previous: Object.fromEntries(prev),
      settledCount: settled.size,
    };
    if (record) result.steps = steps;
    return result;
  }

  return { dijkstra, MinHeap, GraphError };
});
