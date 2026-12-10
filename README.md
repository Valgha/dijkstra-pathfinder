# Dijkstra Playground

An interactive playground for **Dijkstra's shortest path algorithm**: build graphs, draw mazes,
and watch the algorithm settle nodes, relax edges and trace the shortest route step by step.

## Two ways to play

**Graph mode**: a free-form weighted graph editor.
- Click empty space to add a node, click two nodes to connect them, drag to move.
- Click a weight to edit it. Right-click (or use the Erase tool) to delete.
- Directed or undirected edges, plus Classic / City grid / Random examples.
- Import and export graphs as JSON.

**Grid & Maze mode**: pathfinding on a board.
- Drag to paint walls or **mud** (passable, but 5× the cost).
- Drag the ▶ start and ◎ end markers. One click generates a maze with loops.
- Optional diagonal moves (cost √2, no corner-cutting).

**In both modes**
- Play / pause / single-step with a speed slider.
- **Live re-routing**: after a run, any edit re-solves instantly, so you can drag an endpoint and watch the path move.
- Pseudocode with the current line highlighted, a live priority-queue view, a distance table and a trace log.
- Undo/redo, autosave, and **share links** that encode the whole playground in the URL.
- Keyboard shortcuts: `Space` run/pause, `→` step, `R` reset, `Ctrl+Z` / `Ctrl+Shift+Z` undo/redo, `1`/`2` switch mode.
- Works on desktop, tablet and phone (touch supported). Respects `prefers-reduced-motion`.

## Run locally

```bash
npm start          # http://localhost:3000
npm test           # algorithm (incl. randomized check vs Floyd–Warshall), server and static build
```

Requires Node.js 20+. No runtime dependencies.

## Architecture

```
src/dijkstra.js     Binary-heap Dijkstra with step trace. Universal module: used by the
                    server *and* served to the browser at /lib/dijkstra.js
server.js           Zero-dependency Node HTTP server (static files + JSON API)
public/             The playground (vanilla JS ES modules, SVG graph editor, CSS grid board)
scripts/            Static build of the playground for GitHub Pages
test/               node:test suites
render.yaml         Render blueprint
```

The playground runs the algorithm in the browser, so it stays instant even while you drag.
The same code powers the HTTP API.

### Production hardening
- Strict Content-Security-Policy, `nosniff`, `X-Frame-Options`, Referrer/Permissions policies, HSTS behind HTTPS
- Static assets preloaded in memory, gzip-compressed, ETag revalidation
- Per-client rate limiting on the API (`RATE_LIMIT_PER_MIN`, default 120)
- Request size and graph size limits, request and header timeouts
- Graceful shutdown on `SIGTERM` (zero-downtime deploys on Render)
- Health check at `/api/health`, request logging, and CI on Node 20 and 22

## API

`POST /api/shortest-path` (CORS enabled)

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
  "target": "C",
  "trace": false
}
```

Response:

```json
{
  "path": ["A", "B", "C"],
  "distance": 5,
  "distances": { "A": 0, "B": 4, "C": 5 },
  "previous": { "A": null, "B": "A", "C": "B" },
  "settledCount": 3,
  "elapsedMicros": 41
}
```

- `target` is optional; omit it to get distances to every node.
- `trace` defaults to `true` and adds a `steps` array (init / visit / relax / done).
- Unreachable nodes have distance `null`. Negative weights are rejected with `400`.
- Limits: 5,000 nodes, 50,000 edges, 1 MB body. `GET /api` describes the API; `GET /api/health` is the liveness probe.

## Deploy on GitHub Pages

The playground needs no server, so it can also run as a static site that never sleeps.
`npm run build:pages` assembles `public/` and `src/dijkstra.js` into `dist/`, and the
[Pages workflow](.github/workflows/pages.yml) publishes it on every push to `main`
(set **Settings → Pages → Source** to **GitHub Actions** once).

GitHub Pages can't run the JSON API, so the static page links to the Render deployment for it.

## Deploy on Render

The repo includes `render.yaml`. In Render choose **New → Blueprint**, connect this repository
and apply. Render runs `npm install` / `npm start` and checks `/api/health`.

## How the algorithm works

1. Set `dist(source) = 0` and every other distance to infinity.
2. Pop the unsettled node `u` with the smallest tentative distance from a min-heap; its distance is
   now final, because all weights are non-negative.
3. For each neighbour `v` of `u`: if `dist(u) + w(u, v) < dist(v)`, update `dist(v)`, record `u` as
   its predecessor, and push `v` onto the heap.
4. Repeat until the target is settled or the heap is empty, then walk the predecessors back from
   the target to rebuild the path.

Complexity: `O((V + E) log V)` time, `O(V + E)` space.
