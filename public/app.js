'use strict';

(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const NODE_R = 20;

  const $ = (sel) => document.querySelector(sel);
  const svg = $('#canvas');
  const edgesLayer = $('#edges');
  const nodesLayer = $('#nodes');
  const sourceSel = $('#source');
  const targetSel = $('#target');
  const directedBox = $('#directed');
  const runBtn = $('#run');
  const stepBtn = $('#step');
  const resetBtn = $('#reset');
  const speedInput = $('#speed');
  const statusEl = $('#status');
  const summaryEl = $('#summary');
  const tableBody = $('#table tbody');
  const logEl = $('#log');
  const weightEditor = $('#weight-editor');

  /** Graph state */
  const state = {
    nodes: [], // {id, x, y}
    edges: [], // {id, from, to, weight}
    directed: false,
    source: null,
    target: null,
    selected: null, // node id awaiting a second click to form an edge
    nextEdgeId: 1,
  };

  /** Animation state */
  const anim = {
    result: null,
    index: 0,
    timer: null,
    dist: {},
    prev: {},
    visited: new Set(),
    current: null,
    relaxing: null,
    path: [],
  };

  // ---------- helpers ----------
  const el = (tag, attrs = {}, parent) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (parent) parent.appendChild(node);
    return node;
  };

  const nodeById = (id) => state.nodes.find((n) => n.id === id);

  function nextNodeName() {
    const taken = new Set(state.nodes.map((n) => n.id));
    for (let i = 0; ; i++) {
      let name = '';
      let k = i;
      do {
        name = String.fromCharCode(65 + (k % 26)) + name;
        k = Math.floor(k / 26) - 1;
      } while (k >= 0);
      if (!taken.has(name)) return name;
    }
  }

  function svgPoint(evt) {
    const rect = svg.getBoundingClientRect();
    return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
  }

  function setStatus(msg, isError = false) {
    statusEl.textContent = msg;
    statusEl.classList.toggle('error', isError);
  }

  const fmt = (n) => (n === null || n === undefined || n === Infinity ? '∞' : +n.toFixed(2) + '');

  function edgeKey(a, b) {
    return state.directed ? `${a}->${b}` : [a, b].sort().join('--');
  }

  // ---------- graph mutation ----------
  function addNode(x, y, id = nextNodeName()) {
    state.nodes.push({ id, x, y });
    return id;
  }

  function addEdge(from, to, weight) {
    if (from === to) return;
    const key = edgeKey(from, to);
    const existing = state.edges.find((e) => edgeKey(e.from, e.to) === key);
    if (existing) {
      existing.weight = weight;
      return existing;
    }
    const edge = { id: `e${state.nextEdgeId++}`, from, to, weight };
    state.edges.push(edge);
    return edge;
  }

  function removeNode(id) {
    state.nodes = state.nodes.filter((n) => n.id !== id);
    state.edges = state.edges.filter((e) => e.from !== id && e.to !== id);
    if (state.source === id) state.source = null;
    if (state.target === id) state.target = null;
    if (state.selected === id) state.selected = null;
  }

  function removeEdge(id) {
    state.edges = state.edges.filter((e) => e.id !== id);
  }

  function autoWeight(a, b) {
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    return Math.max(1, Math.round(d / 30));
  }

  function graphChanged() {
    stopAnimation();
    clearAnimation();
    refreshSelectors();
    render();
  }

  // ---------- rendering ----------
  function render() {
    renderEdges();
    renderNodes();
    renderTable();
  }

  function renderEdges() {
    edgesLayer.replaceChildren();
    const pathEdges = new Set();
    for (let i = 0; i + 1 < anim.path.length; i++) {
      pathEdges.add(`${anim.path[i]}->${anim.path[i + 1]}`);
      if (!state.directed) pathEdges.add(`${anim.path[i + 1]}->${anim.path[i]}`);
    }

    for (const e of state.edges) {
      const a = nodeById(e.from);
      const b = nodeById(e.to);
      if (!a || !b) continue;
      const g = el('g', { class: 'edge', 'data-id': e.id }, edgesLayer);

      const onPath = pathEdges.has(`${e.from}->${e.to}`);
      const isTree =
        anim.prev[e.to] === e.from || (!state.directed && anim.prev[e.from] === e.to);
      const r = anim.relaxing;
      const isRelax = r && ((r.from === e.from && r.to === e.to) || (!state.directed && r.from === e.to && r.to === e.from));
      if (onPath) g.classList.add('path');
      else if (isRelax) g.classList.add('relax');
      else if (isTree) g.classList.add('tree');

      // Shorten line so arrowheads meet the circle boundary.
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const pad = state.directed ? NODE_R + 3 : 0;
      const x2 = b.x - ux * pad;
      const y2 = b.y - uy * pad;

      el('line', { class: 'hit', x1: a.x, y1: a.y, x2: b.x, y2: b.y }, g);
      const line = el('line', { class: 'vis', x1: a.x, y1: a.y, x2, y2 }, g);
      if (state.directed) line.setAttribute('marker-end', onPath ? 'url(#arrow-path)' : 'url(#arrow)');

      // Weight label, nudged off the line so it doesn't sit on top of it.
      const mx = (a.x + b.x) / 2 - uy * 12;
      const my = (a.y + b.y) / 2 + ux * 12;
      const label = el('g', { class: 'label' }, g);
      const text = String(fmt(e.weight));
      const w = Math.max(22, text.length * 7.5 + 10);
      el('rect', { class: 'weight-bg', x: mx - w / 2, y: my - 10, width: w, height: 20, rx: 6 }, label);
      const t = el('text', { class: 'weight', x: mx, y: my }, label);
      t.textContent = text;
      label.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      label.addEventListener('click', (evt) => {
        evt.stopPropagation();
        openWeightEditor(e, mx, my);
      });
      g.addEventListener('contextmenu', (evt) => {
        evt.preventDefault();
        removeEdge(e.id);
        graphChanged();
        setStatus(`Removed edge ${e.from}–${e.to}.`);
      });
    }
  }

  function renderNodes() {
    nodesLayer.replaceChildren();
    const pathSet = new Set(anim.path);
    for (const n of state.nodes) {
      const g = el('g', { class: 'node', 'data-id': n.id, transform: `translate(${n.x},${n.y})` }, nodesLayer);
      const d = anim.dist[n.id];
      if (pathSet.has(n.id)) g.classList.add('onpath');
      else if (anim.visited.has(n.id)) g.classList.add('visited');
      else if (d !== undefined && d !== null) g.classList.add('frontier');
      if (anim.current === n.id) g.classList.add('current');
      if (state.selected === n.id) g.classList.add('selected');
      if (state.source === n.id) g.classList.add('source');
      if (state.target === n.id) g.classList.add('target');

      el('circle', { class: 'body', r: NODE_R }, g);
      const name = el('text', { class: 'name' }, g);
      name.textContent = n.id;
      if (anim.result) {
        const dist = el('text', { class: 'dist', y: NODE_R + 15 }, g);
        dist.textContent = fmt(d === undefined ? null : d);
      }
      attachNodeHandlers(g, n);
    }
  }

  function renderTable() {
    tableBody.replaceChildren();
    const pathSet = new Set(anim.path);
    const ids = state.nodes.map((n) => n.id);
    ids.sort((a, b) => {
      const da = anim.dist[a] ?? Infinity;
      const db = anim.dist[b] ?? Infinity;
      return da - db || a.localeCompare(b, undefined, { numeric: true });
    });
    for (const id of ids) {
      const tr = document.createElement('tr');
      if (pathSet.has(id)) tr.className = 'onpath';
      else if (anim.visited.has(id)) tr.className = 'visited';
      const dist = anim.result ? fmt(anim.dist[id] ?? null) : '—';
      const via = anim.prev[id] ?? '—';
      for (const v of [id, dist, via]) {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      }
      tableBody.appendChild(tr);
    }
  }

  function refreshSelectors() {
    const ids = state.nodes.map((n) => n.id);
    for (const [sel, key] of [[sourceSel, 'source'], [targetSel, 'target']]) {
      sel.replaceChildren();
      const blank = new Option('—', '');
      sel.add(blank);
      for (const id of ids) sel.add(new Option(id, id));
      sel.value = state[key] ?? '';
    }
    runBtn.disabled = stepBtn.disabled = !(state.source && state.target);
  }

  // ---------- interaction ----------
  let drag = null;

  function attachNodeHandlers(g, n) {
    g.addEventListener('pointerdown', (evt) => {
      if (evt.button !== 0) return;
      evt.stopPropagation();
      const p = svgPoint(evt);
      drag = { node: n, g, dx: p.x - n.x, dy: p.y - n.y, moved: false, startX: p.x, startY: p.y };
      g.setPointerCapture(evt.pointerId);
    });
    g.addEventListener('pointermove', (evt) => {
      if (!drag || drag.node !== n) return;
      const p = svgPoint(evt);
      if (!drag.moved && Math.hypot(p.x - drag.startX, p.y - drag.startY) < 4) return;
      drag.moved = true;
      g.classList.add('dragging');
      const rect = svg.getBoundingClientRect();
      n.x = Math.min(rect.width - NODE_R, Math.max(NODE_R, p.x - drag.dx));
      n.y = Math.min(rect.height - NODE_R, Math.max(NODE_R, p.y - drag.dy));
      renderEdges();
      g.setAttribute('transform', `translate(${n.x},${n.y})`);
    });
    g.addEventListener('pointerup', (evt) => {
      if (!drag || drag.node !== n) return;
      const wasDrag = drag.moved;
      drag = null;
      g.classList.remove('dragging');
      if (wasDrag) return render();
      evt.stopPropagation();
      onNodeClick(n);
    });
    g.addEventListener('contextmenu', (evt) => {
      evt.preventDefault();
      removeNode(n.id);
      graphChanged();
      setStatus(`Removed node ${n.id}.`);
    });
  }

  function onNodeClick(n) {
    if (state.selected === null) {
      state.selected = n.id;
      setStatus(`Selected ${n.id}. Click another node to connect, or empty space to cancel.`);
      return render();
    }
    if (state.selected === n.id) {
      state.selected = null;
      setStatus('Selection cleared.');
      return render();
    }
    const from = nodeById(state.selected);
    const edge = addEdge(from.id, n.id, autoWeight(from, n));
    state.selected = null;
    graphChanged();
    setStatus(`Connected ${edge.from} → ${edge.to} (weight ${fmt(edge.weight)}). Click the weight to edit it.`);
  }

  svg.addEventListener('click', (evt) => {
    if (evt.target !== svg) return;
    if (state.selected) {
      state.selected = null;
      setStatus('Selection cleared.');
      return render();
    }
    const p = svgPoint(evt);
    const id = addNode(p.x, p.y);
    if (!state.source) state.source = id;
    else if (!state.target) state.target = id;
    graphChanged();
    setStatus(`Added node ${id}.`);
  });
  svg.addEventListener('contextmenu', (evt) => evt.preventDefault());

  let editingEdge = null;
  function openWeightEditor(edge, x, y) {
    editingEdge = edge;
    weightEditor.hidden = false;
    weightEditor.value = edge.weight;
    weightEditor.style.left = `${x - 36}px`;
    weightEditor.style.top = `${y - 14}px`;
    weightEditor.focus();
    weightEditor.select();
  }
  function commitWeight() {
    if (!editingEdge) return;
    const v = Number(weightEditor.value);
    if (weightEditor.value.trim() === '' || !Number.isFinite(v) || v < 0) {
      setStatus('Weights must be non-negative numbers — Dijkstra cannot handle negative edges.', true);
    } else {
      editingEdge.weight = v;
      setStatus(`Edge ${editingEdge.from}–${editingEdge.to} weight set to ${fmt(v)}.`);
    }
    editingEdge = null;
    weightEditor.hidden = true;
    graphChanged();
  }
  weightEditor.addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter') commitWeight();
    if (evt.key === 'Escape') {
      editingEdge = null;
      weightEditor.hidden = true;
    }
  });
  weightEditor.addEventListener('blur', commitWeight);

  sourceSel.addEventListener('change', () => {
    state.source = sourceSel.value || null;
    graphChanged();
  });
  targetSel.addEventListener('change', () => {
    state.target = targetSel.value || null;
    graphChanged();
  });
  directedBox.addEventListener('change', () => {
    state.directed = directedBox.checked;
    graphChanged();
  });

  // ---------- algorithm run + animation ----------
  function payload() {
    return {
      graph: {
        directed: state.directed,
        nodes: state.nodes.map((n) => n.id),
        edges: state.edges.map(({ from, to, weight }) => ({ from, to, weight })),
      },
      source: state.source,
      target: state.target,
    };
  }

  async function fetchResult() {
    const res = await fetch('/api/shortest-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload()),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    return body;
  }

  function clearAnimation() {
    anim.result = null;
    anim.index = 0;
    anim.dist = {};
    anim.prev = {};
    anim.visited = new Set();
    anim.current = null;
    anim.relaxing = null;
    anim.path = [];
    logEl.replaceChildren();
    summaryEl.textContent = '—';
  }

  function stopAnimation() {
    clearTimeout(anim.timer);
    anim.timer = null;
    runBtn.textContent = '▶ Run';
  }

  function delay() {
    // speed 1 → 1100ms, speed 10 → 40ms
    const s = Number(speedInput.value);
    return Math.round(1100 * Math.pow(0.675, s - 1));
  }

  async function ensureResult() {
    if (anim.result) return true;
    if (!state.source || !state.target) {
      setStatus('Choose a start and end node first.', true);
      return false;
    }
    try {
      setStatus('Computing…');
      clearAnimation();
      anim.result = await fetchResult();
      return true;
    } catch (err) {
      setStatus(err.message, true);
      return false;
    }
  }

  function log(text, cls) {
    const li = document.createElement('li');
    li.textContent = text;
    if (cls) li.className = cls;
    logEl.appendChild(li);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function applyStep(step) {
    anim.relaxing = null;
    switch (step.type) {
      case 'init':
        anim.dist[step.node] = 0;
        log(`Start at ${step.node} with distance 0.`);
        setStatus(`Initialised: dist(${step.node}) = 0, every other node = ∞.`);
        break;
      case 'visit':
        anim.current = step.node;
        anim.visited.add(step.node);
        log(`Settle ${step.node} (dist ${fmt(step.distance)}).`, 'visit');
        setStatus(`Settled ${step.node}: its shortest distance is final at ${fmt(step.distance)}.`);
        break;
      case 'relax':
        anim.relaxing = step;
        if (step.improved) {
          anim.dist[step.to] = step.candidate;
          anim.prev[step.to] = step.from;
          log(`${step.from}→${step.to}: ${fmt(step.previous)} → ${fmt(step.candidate)}`, 'improved');
          setStatus(`Relax ${step.from}→${step.to}: ${fmt(step.candidate)} beats ${fmt(step.previous)}, update.`);
        } else {
          log(`${step.from}→${step.to}: ${fmt(step.candidate)} ≥ ${fmt(step.previous)}, keep`);
          setStatus(`Relax ${step.from}→${step.to}: ${fmt(step.candidate)} is no better than ${fmt(step.previous)}.`);
        }
        break;
      case 'done':
        anim.current = null;
        anim.path = step.path;
        if (step.path.length) {
          log(`Shortest path: ${step.path.join(' → ')} = ${fmt(step.distance)}`, 'done');
          setStatus(`Done. Shortest path ${step.path.join(' → ')} costs ${fmt(step.distance)}.`);
        } else {
          log(`${state.target} is unreachable from ${state.source}.`, 'done');
          setStatus(`No path from ${state.source} to ${state.target}.`, true);
        }
        renderSummary();
        break;
    }
    render();
  }

  function renderSummary() {
    const r = anim.result;
    summaryEl.replaceChildren();
    const big = document.createElement('div');
    big.className = 'big';
    big.textContent = r.path.length ? fmt(r.distance) : 'No path';
    const route = document.createElement('div');
    route.className = 'route';
    route.textContent = r.path.length ? r.path.join(' → ') : `${state.target} is unreachable`;
    const meta = document.createElement('div');
    meta.className = 'meta';
    const settled = r.steps.filter((s) => s.type === 'visit').length;
    meta.textContent = `${settled} of ${state.nodes.length} nodes settled · ${r.steps.length} steps · ${r.elapsedMicros}µs on server`;
    summaryEl.append(big, route, meta);
  }

  function stepOnce() {
    const steps = anim.result.steps;
    if (anim.index >= steps.length) return false;
    applyStep(steps[anim.index++]);
    return anim.index < steps.length;
  }

  runBtn.addEventListener('click', async () => {
    if (anim.timer) return stopAnimation(); // acts as pause
    if (anim.result && anim.index >= anim.result.steps.length) clearAnimation();
    if (!(await ensureResult())) return;
    runBtn.textContent = '❚❚ Pause';
    const tick = () => {
      if (!stepOnce()) return stopAnimation();
      anim.timer = setTimeout(tick, delay());
    };
    anim.timer = setTimeout(tick, 0);
  });
  stepBtn.addEventListener('click', async () => {
    stopAnimation();
    if (anim.result && anim.index >= anim.result.steps.length) clearAnimation();
    if (!(await ensureResult())) return;
    stepOnce();
  });

  resetBtn.addEventListener('click', () => {
    stopAnimation();
    clearAnimation();
    render();
    setStatus('Animation cleared.');
  });

  // ---------- presets ----------
  function canvasSize() {
    const r = svg.getBoundingClientRect();
    return { w: Math.max(r.width, 400), h: Math.max(r.height, 360) };
  }

  function loadGraph(nodes, edges, source, target, directed = false) {
    state.nodes = nodes;
    state.edges = [];
    state.nextEdgeId = 1;
    state.directed = directed;
    directedBox.checked = directed;
    for (const [a, b, w] of edges) addEdge(a, b, w);
    state.source = source;
    state.target = target;
    state.selected = null;
    graphChanged();
  }

  const presets = {
    classic() {
      const { w, h } = canvasSize();
      const P = (fx, fy) => ({ x: Math.round(w * fx), y: Math.round(h * fy) });
      const nodes = [
        { id: 'A', ...P(0.1, 0.55) },
        { id: 'B', ...P(0.3, 0.2) },
        { id: 'C', ...P(0.38, 0.55) },
        { id: 'D', ...P(0.68, 0.25) },
        { id: 'E', ...P(0.88, 0.6) },
        { id: 'F', ...P(0.55, 0.82) },
      ];
      const edges = [
        ['A', 'B', 7], ['A', 'C', 9], ['A', 'F', 14], ['B', 'C', 10], ['B', 'D', 15],
        ['C', 'D', 11], ['C', 'F', 2], ['D', 'E', 6], ['E', 'F', 9],
      ];
      loadGraph(nodes, edges, 'A', 'E');
      setStatus('Classic 6-node example loaded. Press Run.');
    },
    city() {
      const { w, h } = canvasSize();
      const cols = 6;
      const rows = 4;
      const nodes = [];
      const id = (r, c) => `${String.fromCharCode(65 + r)}${c + 1}`;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          nodes.push({
            id: id(r, c),
            x: Math.round(w * (0.08 + (0.84 * c) / (cols - 1)) + (Math.random() - 0.5) * 20),
            y: Math.round(h * (0.14 + (0.68 * r) / (rows - 1)) + (Math.random() - 0.5) * 20),
          });
        }
      }
      const edges = [];
      const rnd = () => 1 + Math.floor(Math.random() * 9);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (c + 1 < cols && Math.random() > 0.1) edges.push([id(r, c), id(r, c + 1), rnd()]);
          if (r + 1 < rows && Math.random() > 0.1) edges.push([id(r, c), id(r + 1, c), rnd()]);
          if (r + 1 < rows && c + 1 < cols && Math.random() > 0.8) edges.push([id(r, c), id(r + 1, c + 1), rnd()]);
        }
      }
      loadGraph(nodes, edges, id(0, 0), id(rows - 1, cols - 1));
      setStatus('City grid loaded: streets with random travel times.');
    },
    random() {
      const { w, h } = canvasSize();
      const n = 10 + Math.floor(Math.random() * 5);
      const nodes = [];
      let guard = 0;
      while (nodes.length < n && guard++ < 2000) {
        const x = Math.round(40 + Math.random() * (w - 80));
        const y = Math.round(50 + Math.random() * (h - 110));
        if (nodes.every((p) => Math.hypot(p.x - x, p.y - y) > 85)) {
          nodes.push({ id: String.fromCharCode(65 + nodes.length), x, y });
        }
      }
      // Connect each node to its 2–3 nearest neighbours for a planar-ish graph.
      const edges = [];
      const seen = new Set();
      for (const a of nodes) {
        const near = nodes
          .filter((b) => b !== a)
          .sort((p, q) => Math.hypot(p.x - a.x, p.y - a.y) - Math.hypot(q.x - a.x, q.y - a.y))
          .slice(0, 2 + Math.floor(Math.random() * 2));
        for (const b of near) {
          const k = [a.id, b.id].sort().join();
          if (seen.has(k)) continue;
          seen.add(k);
          edges.push([a.id, b.id, autoWeight(a, b)]);
        }
      }
      const sorted = [...nodes].sort((p, q) => p.x - q.x);
      loadGraph(nodes, edges, sorted[0].id, sorted.at(-1).id);
      setStatus(`Random graph with ${nodes.length} nodes; weights follow distance.`);
    },
  };

  document.querySelectorAll('[data-preset]').forEach((btn) =>
    btn.addEventListener('click', () => presets[btn.dataset.preset]())
  );
  $('#clear').addEventListener('click', () => {
    loadGraph([], [], null, null, state.directed);
    setStatus('Canvas cleared. Click anywhere to add nodes.');
  });

  document.addEventListener('keydown', (evt) => {
    if (evt.target instanceof HTMLInputElement || evt.target instanceof HTMLSelectElement) return;
    if ((evt.key === 'Delete' || evt.key === 'Backspace') && state.selected) {
      const id = state.selected;
      removeNode(id);
      graphChanged();
      setStatus(`Removed node ${id}.`);
    }
    if (evt.key === ' ') {
      evt.preventDefault();
      runBtn.click();
    }
  });

  // Start with the classic example once layout has a size.
  requestAnimationFrame(() => presets.classic());
})();
