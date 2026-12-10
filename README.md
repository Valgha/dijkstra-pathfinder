# Dijkstra Pathfinder

An interactive visualizer and JSON API for **Dijkstra's shortest path algorithm**.

Build a weighted graph in the browser, choose a start and end node, and watch the
algorithm settle nodes, relax edges and trace the shortest route step by step.

## Features

- **Graph editor**: click to add nodes, click two nodes to connect them, drag to move,
  click a weight to edit it, right-click to delete.
- **Step-by-step animation** with play/pause, single-step and speed control.
- **Live distance table** and a readable trace of every settle/relax step.
- **Presets**: the classic 6-node textbook graph, a city street grid, and random graphs.
- **Directed or undirected** edges.
- **REST API** backed by a binary-heap Dijkstra: `O((V + E) log V)`.
- Zero runtime dependencies (plain Node.js `http`).

## Run locally

```bash
npm start          # http://localhost:3000
npm test           # 11 tests, including a randomized check against Floyd–Warshall
```

Requires Node.js 20+.

## API

`POST /api/shortest-path`

```json
{
  "graph": {
    "directed": false,
    "nodes": ["A", "B", "C"],
    "edges": [
      { "from": "A", "to": "B", "weight": 4 },
      { "from": "B", "to": "C", "weight": 1 },
      { "from": "A", "to": "C", "weight": 7 }
    ]
  },
  "source": "A",
  "target": "C"
}
```

Response:

```json
{
  "path": ["A", "B", "C"],
  "distance": 5,
  "distances": { "A": 0, "B": 4, "C": 5 },
  "previous": { "A": null, "B": "A", "C": "B" },
  "steps": [ { "type": "init", ... }, { "type": "visit", ... }, { "type": "relax", ... }, { "type": "done", ... } ],
  "elapsedMicros": 41
}
```

- `target` is optional; without it you get distances to every node.
- Unreachable nodes have distance `null`.
- Negative weights are rejected with `400`, since Dijkstra's algorithm does not support them.

`GET /api/health` returns `{ "status": "ok" }`.

## Deploy on Render

The repo includes a `render.yaml` blueprint. In Render choose **New → Blueprint**,
connect this repository and apply. Render runs `npm install` / `npm start` and checks
`/api/health`. You can also create a plain **Web Service** with the same commands.

## How the algorithm works

1. Set `dist(source) = 0` and every other distance to infinity.
2. Pop the unsettled node `u` with the smallest tentative distance from a min-heap and mark it settled.
   Its distance is now final, because all weights are non-negative.
3. For each neighbour `v` of `u`, if `dist(u) + w(u, v) < dist(v)`, update `dist(v)`,
   record `u` as its predecessor and push `v` onto the heap.
4. Repeat until the target is settled or the heap is empty, then walk the predecessors back
   from the target to rebuild the path.

Source: [`src/dijkstra.js`](src/dijkstra.js).
