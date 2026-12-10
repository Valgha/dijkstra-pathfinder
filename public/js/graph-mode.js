import { Player, History, codeLinesFor, delayForSpeed, fmt, clamp } from './lib.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const NODE_R = 20;
const MAX_NODES = 150;
const MAX_EDGES = 800;
const MAX_WEIGHT = 1e6;
const TOOLS = ['build', 'start', 'end', 'erase'];

export function createGraphMode(ctx) {
  const $ = (sel) => document.querySelector(sel);
  const svg = $('#canvas');
  const edgesLayer = $('#edges');
  const nodesLayer = $('#nodes');
  const sourceSel = $('#source');
  const targetSel = $('#target');
  const directedBox = $('#directed');
  const tableBody = $('#table tbody');
  const logEl = $('#log');
  const pqEl = $('#pq');
  const weightEditor = $('#weight-editor');
  const importInput = $('#import-file');
  const toolButtons = [...document.querySelectorAll('[data-tool]')];

  const state = {
    nodes: [], // {id, fx, fy}  positions are fractions of the canvas, so layouts survive resizing/sharing
    edges: [], // {id, from, to, weight}
    directed: false,
    source: null,
    target: null,
    selected: null,
    tool: 'build',
    nextEdgeId: 1,
  };

  let anim = emptyAnim();
  let live = false; // after a finished run, edits re-solve instantly
  let initialized = false;
  let lastSummary = null;
  let W = 1;
  let H = 1;
  let logFrag = document.createDocumentFragment();

  const player = new Player({
    apply: applyStep,
    onFinish: () => {
      live = true;
      flushLog();
    },
    onPlayChange: (p) => ctx.setPlaying(p),
  });

  const history = new History(
    () => JSON.stringify(serialize()),
    (snap) => loadData(JSON.parse(snap)),
    () => ctx.historyChanged()
  );

  function emptyAnim() {
    return { result: null, dist: {}, prev: {}, visited: new Set(), current: null, relaxing: null, path: [] };
  }

  // ---------- geometry ----------
  function measure() {
    const r = svg.getBoundingClientRect();
    W = Math.max(r.width, 1);
    H = Math.max(r.height, 1);
  }
  const px = (n) => ({ x: n.fx * W, y: n.fy * H });
  function svgPoint(evt) {
    const r = svg.getBoundingClientRect();
    return { x: evt.clientX - r.left, y: evt.clientY - r.top };
  }

  const el = (tag, attrs, parent) => {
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

  const edgeKey = (a, b) => (state.directed ? `${a}->${b}` : [a, b].sort().join('--'));

  function autoWeight(a, b) {
    const pa = px(a);
    const pb = px(b);
    return Math.max(1, Math.round(Math.hypot(pa.x - pb.x, pa.y - pb.y) / 30));
  }

  // ---------- mutations ----------
  function addNode(x, y) {
    if (state.nodes.length >= MAX_NODES) {
      ctx.toast(`The playground supports up to ${MAX_NODES} nodes.`, 'error');
      return null;
    }
    const id = nextNodeName();
    state.nodes.push({ id, fx: clamp(x, NODE_R, W - NODE_R) / W, fy: clamp(y, NODE_R, H - NODE_R) / H });
    return id;
  }

  function addEdge(from, to, weight) {
    if (from === to) return null;
    const key = edgeKey(from, to);
    const existing = state.edges.find((e) => edgeKey(e.from, e.to) === key);
    if (existing) {
      existing.weight = weight;
      return existing;
    }
    if (state.edges.length >= MAX_EDGES) {
      ctx.toast(`The playground supports up to ${MAX_EDGES} edges.`, 'error');
      return null;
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

  /** Record undo history, apply a change, then refresh everything. */
  function mutate(fn) {
    history.record();
    fn();
    graphChanged();
  }

  function graphChanged() {
    refreshSelectors();
    if (live && state.source && state.target) {
      recomputeInstant();
    } else {
      live = false;
      clearRunVisuals();
      render();
    }
    ctx.save();
  }

  // ---------- serialization (undo, autosave, share links, export) ----------
  function serialize() {
    return {
      v: 1,
      d: state.directed,
      s: state.source,
      t: state.target,
      n: state.nodes.map((n) => [n.id, +n.fx.toFixed(4), +n.fy.toFixed(4)]),
      e: state.edges.map((e) => [e.from, e.to, e.weight]),
    };
  }

  /** Validate untrusted data (share link, localStorage, import). Throws on bad input. */
  function parseData(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.n) || !Array.isArray(data.e)) {
      throw new Error('Not a playground graph.');
    }
    if (data.n.length > MAX_NODES) throw new Error(`Too many nodes (max ${MAX_NODES}).`);
    if (data.e.length > MAX_EDGES) throw new Error(`Too many edges (max ${MAX_EDGES}).`);
    const ids = new Set();
    const nodes = data.n.map((row) => {
      const [id, fx, fy] = Array.isArray(row) ? row : [];
      if (typeof id !== 'string' || !id || id.length > 16 || ids.has(id)) throw new Error('Invalid or duplicate node id.');
      if (!Number.isFinite(fx) || !Number.isFinite(fy)) throw new Error(`Node ${id} has no position.`);
      ids.add(id);
      return { id, fx: clamp(fx, 0.02, 0.98), fy: clamp(fy, 0.02, 0.98) };
    });
    const edges = data.e.map((row, i) => {
      const [from, to, weight] = Array.isArray(row) ? row : [];
      if (!ids.has(from) || !ids.has(to) || from === to) throw new Error('An edge references an unknown node.');
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > MAX_WEIGHT) {
        throw new Error(`Edge ${from}–${to} needs a weight between 0 and ${MAX_WEIGHT}.`);
      }
      return { id: `e${i + 1}`, from, to, weight };
    });
    return {
      nodes,
      edges,
      directed: data.d === true,
      source: ids.has(data.s) ? data.s : null,
      target: ids.has(data.t) ? data.t : null,
    };
  }

  function loadData(data) {
    const parsed = parseData(data);
    Object.assign(state, parsed, { selected: null, nextEdgeId: parsed.edges.length + 1 });
    directedBox.checked = state.directed;
    graphChanged();
  }

  function tryLoad(data) {
    try {
      loadData(data);
      return true;
    } catch {
      return false;
    }
  }

  /** Replace the graph as a single undoable action (presets, import). */
  function replaceGraph(data) {
    history.record();
    live = false;
    loadData(data);
  }

  // ---------- running the algorithm ----------
  function graphPayload() {
    return {
      directed: state.directed,
      nodes: state.nodes.map((n) => n.id),
      edges: state.edges.map(({ from, to, weight }) => ({ from, to, weight })),
    };
  }

  function compute() {
    if (!state.source || !state.target) {
      ctx.setStatus('Choose a start and an end node first.', true);
      return false;
    }
    try {
      const t0 = performance.now();
      const result = window.Dijkstra.dijkstra(graphPayload(), state.source, state.target);
      result.elapsedMs = performance.now() - t0;
      clearRunVisuals();
      anim.result = result;
      player.load(result.steps);
      return true;
    } catch (err) {
      ctx.setStatus(err.message, true);
      return false;
    }
  }

  function recomputeInstant() {
    if (!compute()) {
      live = false;
      render();
      return;
    }
    player.skipToEnd();
    render();
  }

  function clearRunVisuals() {
    player.clear();
    anim = emptyAnim();
    logFrag = document.createDocumentFragment();
    logEl.replaceChildren();
    lastSummary = null;
    ctx.setResult(null);
    ctx.code(null);
  }

  function log(text, cls) {
    const li = document.createElement('li');
    li.textContent = text;
    if (cls) li.className = cls;
    logFrag.appendChild(li);
  }

  function flushLog() {
    logEl.appendChild(logFrag);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function applyStep(step, quiet) {
    anim.relaxing = null;
    let msg = '';
    switch (step.type) {
      case 'init':
        anim.dist[step.node] = 0;
        log(`Start at ${step.node}: dist = 0, all others ∞.`);
        msg = `Initialise: dist(${step.node}) = 0 and every other node is ∞. Push ${step.node} into the priority queue.`;
        break;
      case 'visit':
        anim.current = step.node;
        anim.visited.add(step.node);
        log(`Settle ${step.node} (dist ${fmt(step.distance)}).`, 'visit');
        msg = `Pop ${step.node}, the closest unsettled node. Its distance ${fmt(step.distance)} is now final.`;
        break;
      case 'relax':
        anim.relaxing = step;
        if (step.improved) {
          anim.dist[step.to] = step.candidate;
          anim.prev[step.to] = step.from;
          log(`${step.from}→${step.to}: ${fmt(step.previous)} → ${fmt(step.candidate)}`, 'improved');
          msg = `Relax ${step.from}→${step.to}: ${fmt(step.candidate)} beats ${fmt(step.previous)}, so update ${step.to}.`;
        } else {
          log(`${step.from}→${step.to}: ${fmt(step.candidate)} ≥ ${fmt(step.previous)}, keep`);
          msg = `Relax ${step.from}→${step.to}: ${fmt(step.candidate)} is not shorter than ${fmt(step.previous)}.`;
        }
        break;
      case 'done': {
        anim.current = null;
        anim.path = step.path;
        const r = anim.result;
        if (step.path.length) {
          log(`Shortest path: ${step.path.join(' → ')} = ${fmt(step.distance)}`, 'done');
          ctx.setStatus(`Shortest path ${step.path.join(' → ')} costs ${fmt(step.distance)}. Edit the graph to re-route live.`);
        } else {
          log(`${state.target} is unreachable from ${state.source}.`, 'done');
          ctx.setStatus(`There is no path from ${state.source} to ${state.target}.`, true);
        }
        lastSummary = {
          value: step.path.length ? fmt(step.distance) : 'No path',
          route: step.path.length ? step.path.join(' → ') : `${state.target} is unreachable`,
          meta: `${r.settledCount} of ${state.nodes.length} nodes settled · ${r.steps.length} steps · ${r.elapsedMs.toFixed(2)} ms`,
        };
        ctx.setResult(lastSummary);
        ctx.code(codeLinesFor(step, state.target));
        break;
      }
    }
    if (!quiet) {
      if (step.type !== 'done') {
        ctx.setStatus(msg);
        ctx.code(codeLinesFor(step, state.target));
      }
      flushLog();
      render();
    }
  }

  function togglePlay() {
    if (player.playing) return player.pause();
    if (!player.loaded || player.finished) {
      if (!compute()) return;
      live = false;
      render();
    }
    player.play(() => delayForSpeed(ctx.speed()), () => 1);
  }

  function stepOnce() {
    player.pause();
    if (!player.loaded || player.finished) {
      if (!compute()) return;
      live = false;
    }
    player.stepOnce();
  }

  function resetRun() {
    live = false;
    clearRunVisuals();
    render();
    ctx.setStatus('Run cleared. Press Run to start again.');
  }

  // ---------- rendering ----------
  function render() {
    measure();
    svg.dataset.tool = state.tool;
    renderEdges();
    renderNodes();
    renderTable();
    renderQueue();
  }

  function renderEdges() {
    edgesLayer.replaceChildren();
    const pathEdges = new Set();
    for (let i = 0; i + 1 < anim.path.length; i++) {
      pathEdges.add(`${anim.path[i]}->${anim.path[i + 1]}`);
      if (!state.directed) pathEdges.add(`${anim.path[i + 1]}->${anim.path[i]}`);
    }
    const r = anim.relaxing;

    for (const e of state.edges) {
      const na = nodeById(e.from);
      const nb = nodeById(e.to);
      if (!na || !nb) continue;
      const a = px(na);
      const b = px(nb);
      const g = el('g', { class: 'edge' }, edgesLayer);

      const onPath = pathEdges.has(`${e.from}->${e.to}`);
      const isRelax =
        r && ((r.from === e.from && r.to === e.to) || (!state.directed && r.from === e.to && r.to === e.from));
      const isTree = anim.prev[e.to] === e.from || (!state.directed && anim.prev[e.from] === e.to);
      if (onPath) g.classList.add('path');
      else if (isRelax) g.classList.add(r.improved ? 'relax' : 'relax-no');
      else if (isTree) g.classList.add('tree');

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const pad = state.directed ? NODE_R + 3 : 0;

      el('line', { class: 'hit', x1: a.x, y1: a.y, x2: b.x, y2: b.y }, g);
      const line = el('line', { class: 'vis', x1: a.x, y1: a.y, x2: b.x - ux * pad, y2: b.y - uy * pad }, g);
      if (state.directed) line.setAttribute('marker-end', onPath ? 'url(#arrow-path)' : 'url(#arrow)');

      const mx = (a.x + b.x) / 2 - uy * 13;
      const my = (a.y + b.y) / 2 + ux * 13;
      const label = el('g', { class: 'label', tabindex: '0', role: 'button', 'aria-label': `Edge ${e.from} to ${e.to}, weight ${fmt(e.weight)}` }, g);
      const text = fmt(e.weight);
      const w = Math.max(24, text.length * 7.5 + 12);
      el('rect', { class: 'weight-bg', x: mx - w / 2, y: my - 11, width: w, height: 22, rx: 7 }, label);
      el('text', { class: 'weight', x: mx, y: my }, label).textContent = text;

      label.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      const activate = (evt) => {
        evt.stopPropagation();
        if (state.tool === 'erase') return mutate(() => removeEdge(e.id));
        openWeightEditor(e, mx, my);
      };
      label.addEventListener('click', activate);
      label.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') activate(evt);
      });
      g.addEventListener('click', (evt) => {
        evt.stopPropagation();
        if (state.tool === 'erase') mutate(() => removeEdge(e.id));
      });
      g.addEventListener('contextmenu', (evt) => {
        evt.preventDefault();
        mutate(() => removeEdge(e.id));
        ctx.setStatus(`Removed edge ${e.from}–${e.to}.`);
      });
    }
  }

  function renderNodes() {
    nodesLayer.replaceChildren();
    const pathSet = new Set(anim.path);
    for (const n of state.nodes) {
      const p = px(n);
      const g = el('g', { class: 'node', transform: `translate(${p.x},${p.y})` }, nodesLayer);
      const d = anim.dist[n.id];
      if (pathSet.has(n.id)) g.classList.add('onpath');
      else if (anim.visited.has(n.id)) g.classList.add('visited');
      else if (d !== undefined) g.classList.add('frontier');
      if (anim.current === n.id) g.classList.add('current');
      if (state.selected === n.id) g.classList.add('selected');
      if (state.source === n.id) g.classList.add('source');
      if (state.target === n.id) g.classList.add('target');

      el('circle', { class: 'body', r: NODE_R }, g);
      el('text', { class: 'name' }, g).textContent = n.id;
      if (state.source === n.id || state.target === n.id) {
        el('text', { class: 'tag', y: -NODE_R - 8 }, g).textContent = state.source === n.id ? 'START' : 'END';
      }
      if (anim.result) {
        el('text', { class: 'dist', y: NODE_R + 15 }, g).textContent = fmt(d === undefined ? null : d);
      }
      attachNodeHandlers(g, n);
    }
  }

  function renderTable() {
    tableBody.replaceChildren();
    const pathSet = new Set(anim.path);
    const ids = state.nodes.map((n) => n.id);
    ids.sort((a, b) => (anim.dist[a] ?? Infinity) - (anim.dist[b] ?? Infinity) || a.localeCompare(b, undefined, { numeric: true }));
    for (const id of ids) {
      const tr = document.createElement('tr');
      if (pathSet.has(id)) tr.className = 'onpath';
      else if (anim.visited.has(id)) tr.className = 'visited';
      const cells = [id, anim.result ? fmt(anim.dist[id] ?? null) : '—', anim.prev[id] ?? '—'];
      for (const v of cells) {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      }
      tableBody.appendChild(tr);
    }
  }

  function renderQueue() {
    pqEl.replaceChildren();
    if (!anim.result) {
      pqEl.textContent = 'Press Run to watch the queue.';
      return;
    }
    const items = Object.entries(anim.dist)
      .filter(([id]) => !anim.visited.has(id))
      .sort((a, b) => a[1] - b[1]);
    if (!items.length) {
      pqEl.textContent = 'Empty';
      return;
    }
    items.slice(0, 12).forEach(([id, d], i) => {
      const chip = document.createElement('span');
      chip.className = i === 0 ? 'chip min' : 'chip';
      chip.textContent = `${id} · ${fmt(d)}`;
      pqEl.appendChild(chip);
    });
    if (items.length > 12) {
      const more = document.createElement('span');
      more.className = 'chip more';
      more.textContent = `+${items.length - 12}`;
      pqEl.appendChild(more);
    }
  }

  function refreshSelectors() {
    const ids = state.nodes.map((n) => n.id);
    for (const [sel, key] of [
      [sourceSel, 'source'],
      [targetSel, 'target'],
    ]) {
      sel.replaceChildren(new Option('—', ''));
      for (const id of ids) sel.add(new Option(id, id));
      sel.value = state[key] ?? '';
    }
    ctx.setRunnable(Boolean(state.source && state.target));
  }

  // ---------- interaction ----------
  let drag = null;

  function attachNodeHandlers(g, n) {
    g.addEventListener('pointerdown', (evt) => {
      if (evt.button !== 0) return;
      evt.stopPropagation();
      const p = svgPoint(evt);
      const np = px(n);
      drag = { n, g, dx: p.x - np.x, dy: p.y - np.y, sx: p.x, sy: p.y, moved: false };
      g.setPointerCapture(evt.pointerId);
    });
    g.addEventListener('pointermove', (evt) => {
      if (!drag || drag.n !== n) return;
      const p = svgPoint(evt);
      if (!drag.moved) {
        if (Math.hypot(p.x - drag.sx, p.y - drag.sy) < 5 || state.tool === 'erase') return;
        drag.moved = true;
        history.record();
        g.classList.add('dragging');
      }
      n.fx = clamp(p.x - drag.dx, NODE_R, W - NODE_R) / W;
      n.fy = clamp(p.y - drag.dy, NODE_R, H - NODE_R) / H;
      g.setAttribute('transform', `translate(${n.fx * W},${n.fy * H})`);
      renderEdges();
    });
    const end = (evt) => {
      if (!drag || drag.n !== n) return;
      const moved = drag.moved;
      drag = null;
      if (moved) {
        ctx.save();
        render();
        return;
      }
      if (evt.type === 'pointerup') {
        evt.stopPropagation();
        onNodeClick(n);
      }
    };
    g.addEventListener('pointerup', end);
    g.addEventListener('pointercancel', end);
    g.addEventListener('click', (evt) => evt.stopPropagation());
    g.addEventListener('contextmenu', (evt) => {
      evt.preventDefault();
      mutate(() => removeNode(n.id));
      ctx.setStatus(`Removed node ${n.id}.`);
    });
  }

  function onNodeClick(n) {
    switch (state.tool) {
      case 'erase':
        mutate(() => removeNode(n.id));
        ctx.setStatus(`Removed node ${n.id}.`);
        return;
      case 'start':
      case 'end': {
        const key = state.tool === 'start' ? 'source' : 'target';
        const other = key === 'source' ? 'target' : 'source';
        mutate(() => {
          if (state[other] === n.id) state[other] = state[key];
          state[key] = n.id;
        });
        ctx.setStatus(`${key === 'source' ? 'Start' : 'End'} set to ${n.id}.`);
        setTool('build');
        return;
      }
      default:
        if (state.selected === null) {
          state.selected = n.id;
          ctx.setStatus(`Selected ${n.id}. Click another node to connect it, or empty space to cancel.`);
        } else if (state.selected === n.id) {
          state.selected = null;
          ctx.setStatus('Selection cleared.');
        } else {
          const from = nodeById(state.selected);
          state.selected = null;
          let edge = null;
          mutate(() => {
            edge = addEdge(from.id, n.id, autoWeight(from, n));
          });
          if (edge) ctx.setStatus(`Connected ${edge.from} → ${edge.to} with weight ${fmt(edge.weight)}. Click the weight to change it.`);
          return;
        }
        render();
    }
  }

  svg.addEventListener('click', (evt) => {
    if (evt.target !== svg) return;
    if (state.selected) {
      state.selected = null;
      ctx.setStatus('Selection cleared.');
      return render();
    }
    if (state.tool === 'start' || state.tool === 'end') return ctx.setStatus('Click a node to make it the ' + state.tool + '.');
    if (state.tool !== 'build') return;
    measure();
    const p = svgPoint(evt);
    let id = null;
    mutate(() => {
      id = addNode(p.x, p.y);
      if (id && !state.source) state.source = id;
      else if (id && !state.target) state.target = id;
    });
    if (id) ctx.setStatus(`Added node ${id}. Click it, then another node, to connect them.`);
  });
  svg.addEventListener('contextmenu', (evt) => evt.preventDefault());

  // Inline weight editor
  let editingEdge = null;
  function openWeightEditor(edge, x, y) {
    editingEdge = edge;
    weightEditor.hidden = false;
    weightEditor.value = edge.weight;
    weightEditor.style.left = `${x - 38}px`;
    weightEditor.style.top = `${y - 15}px`;
    weightEditor.focus();
    weightEditor.select();
  }
  function commitWeight() {
    const edge = editingEdge;
    if (!edge) return;
    editingEdge = null;
    weightEditor.hidden = true;
    const raw = weightEditor.value.trim();
    const v = Number(raw);
    if (raw === '' || !Number.isFinite(v) || v < 0 || v > MAX_WEIGHT) {
      ctx.setStatus("Weights must be non-negative numbers. Dijkstra's algorithm can't handle negative edges.", true);
      return;
    }
    if (v === edge.weight) return;
    mutate(() => {
      const target = state.edges.find((e) => e.id === edge.id);
      if (target) target.weight = v;
    });
    ctx.setStatus(`Edge ${edge.from}–${edge.to} now has weight ${fmt(v)}.`);
  }
  weightEditor.addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter') commitWeight();
    if (evt.key === 'Escape') {
      editingEdge = null;
      weightEditor.hidden = true;
    }
  });
  weightEditor.addEventListener('blur', commitWeight);

  sourceSel.addEventListener('change', () => mutate(() => (state.source = sourceSel.value || null)));
  targetSel.addEventListener('change', () => mutate(() => (state.target = targetSel.value || null)));
  directedBox.addEventListener('change', () => mutate(() => (state.directed = directedBox.checked)));

  function setTool(tool) {
    if (!TOOLS.includes(tool)) return;
    state.tool = tool;
    state.selected = null;
    toolButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    const hints = {
      build: 'Build: click empty space for a node, click two nodes to connect them, drag to move.',
      start: 'Click a node to make it the start.',
      end: 'Click a node to make it the end.',
      erase: 'Erase: click a node or an edge to delete it.',
    };
    ctx.setStatus(hints[tool]);
    render();
  }
  toolButtons.forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

  // ---------- presets ----------
  const presets = {
    classic: () => ({
      v: 1,
      d: false,
      s: 'A',
      t: 'E',
      n: [['A', 0.1, 0.55], ['B', 0.3, 0.2], ['C', 0.38, 0.55], ['D', 0.68, 0.25], ['E', 0.88, 0.6], ['F', 0.55, 0.82]],
      e: [['A', 'B', 7], ['A', 'C', 9], ['A', 'F', 14], ['B', 'C', 10], ['B', 'D', 15], ['C', 'D', 11], ['C', 'F', 2], ['D', 'E', 6], ['E', 'F', 9]],
    }),
    city() {
      const cols = 6;
      const rows = 4;
      const id = (r, c) => `${String.fromCharCode(65 + r)}${c + 1}`;
      const n = [];
      const e = [];
      const jitter = () => (Math.random() - 0.5) * 0.03;
      const rnd = () => 1 + Math.floor(Math.random() * 9);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          n.push([id(r, c), 0.08 + (0.84 * c) / (cols - 1) + jitter(), 0.16 + (0.66 * r) / (rows - 1) + jitter()]);
          if (c + 1 < cols && Math.random() > 0.1) e.push([id(r, c), id(r, c + 1), rnd()]);
          if (r + 1 < rows && Math.random() > 0.1) e.push([id(r, c), id(r + 1, c), rnd()]);
          if (r + 1 < rows && c + 1 < cols && Math.random() > 0.8) e.push([id(r, c), id(r + 1, c + 1), rnd()]);
        }
      }
      return { v: 1, d: false, s: id(0, 0), t: id(rows - 1, cols - 1), n, e };
    },
    random() {
      measure();
      const count = 10 + Math.floor(Math.random() * 5);
      const pts = [];
      for (let guard = 0; pts.length < count && guard < 3000; guard++) {
        const x = 50 + Math.random() * (W - 100);
        const y = 60 + Math.random() * (H - 130);
        if (pts.every((p) => Math.hypot(p.x - x, p.y - y) > 90)) pts.push({ id: String.fromCharCode(65 + pts.length), x, y });
      }
      const e = [];
      const seen = new Set();
      for (const a of pts) {
        const near = pts
          .filter((b) => b !== a)
          .sort((p, q) => Math.hypot(p.x - a.x, p.y - a.y) - Math.hypot(q.x - a.x, q.y - a.y))
          .slice(0, 2 + Math.floor(Math.random() * 2));
        for (const b of near) {
          const k = [a.id, b.id].sort().join();
          if (seen.has(k)) continue;
          seen.add(k);
          e.push([a.id, b.id, Math.max(1, Math.round(Math.hypot(a.x - b.x, a.y - b.y) / 30))]);
        }
      }
      const byX = [...pts].sort((p, q) => p.x - q.x);
      return { v: 1, d: false, s: byX[0].id, t: byX.at(-1).id, n: pts.map((p) => [p.id, p.x / W, p.y / H]), e };
    },
  };

  const presetMessages = {
    classic: 'The classic 6-node textbook graph. Press Run (or Space).',
    city: 'City grid: intersections joined by streets with random travel times.',
    random: 'Random graph: weights follow the distance between nodes.',
  };

  document.querySelectorAll('[data-preset]').forEach((btn) =>
    btn.addEventListener('click', () => {
      replaceGraph(presets[btn.dataset.preset]());
      ctx.setStatus(presetMessages[btn.dataset.preset]);
    })
  );
  $('#clear').addEventListener('click', () => {
    replaceGraph({ v: 1, d: state.directed, s: null, t: null, n: [], e: [] });
    ctx.setStatus('Canvas cleared. Click anywhere to add nodes.');
  });

  // ---------- import / export ----------
  $('#export').addEventListener('click', () => {
    const data = {
      directed: state.directed,
      source: state.source,
      target: state.target,
      nodes: state.nodes.map((n) => ({ id: n.id, x: +n.fx.toFixed(4), y: +n.fy.toFixed(4) })),
      edges: state.edges.map(({ from, to, weight }) => ({ from, to, weight })),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dijkstra-graph.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    ctx.toast('Graph exported as dijkstra-graph.json');
  });

  $('#import').addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', async () => {
    const file = importInput.files[0];
    importInput.value = '';
    if (!file) return;
    try {
      if (file.size > 512 * 1024) throw new Error('File is too large.');
      replaceGraph(fromExternal(JSON.parse(await file.text())));
      ctx.toast(`Imported ${state.nodes.length} nodes and ${state.edges.length} edges`);
    } catch (err) {
      ctx.toast(`Import failed: ${err.message}`, 'error');
    }
  });

  /** Accept the export format, or the plain API format (string node ids, no positions). */
  function fromExternal(obj) {
    const graph = obj && obj.graph ? obj.graph : obj;
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new Error('Expected "nodes" and "edges" arrays.');
    const count = graph.nodes.length;
    const n = graph.nodes.map((node, i) => {
      const id = typeof node === 'string' ? node : node && node.id;
      const angle = (2 * Math.PI * i) / Math.max(count, 1) - Math.PI / 2;
      const hasPos = node && Number.isFinite(node.x) && Number.isFinite(node.y) && node.x <= 1 && node.y <= 1;
      return [String(id), hasPos ? node.x : 0.5 + 0.38 * Math.cos(angle), hasPos ? node.y : 0.5 + 0.38 * Math.sin(angle)];
    });
    const e = graph.edges.map((edge) => [String(edge.from), String(edge.to), Number(edge.weight)]);
    const src = obj.source ?? graph.source;
    const tgt = obj.target ?? graph.target;
    const data = { v: 1, d: graph.directed === true || obj.directed === true, s: src, t: tgt, n, e };
    parseData(data); // throws with a helpful message if invalid
    return data;
  }

  // ---------- mode lifecycle ----------
  return {
    history,
    activate(saved) {
      measure();
      if (!initialized) {
        initialized = true;
        if (!(saved && tryLoad(saved))) tryLoad(presets.classic());
        history.clear();
        ctx.setStatus('Pick a start and end, then press Run. Click empty space to add nodes.');
      } else {
        refreshSelectors();
        render();
        if (lastSummary) ctx.setResult(lastSummary);
      }
    },
    deactivate() {
      player.pause();
    },
    load(data) {
      if (!tryLoad(data)) return false;
      live = false;
      clearRunVisuals();
      render();
      history.clear();
      return true;
    },
    serialize,
    togglePlay,
    stepOnce,
    resetRun,
    onResize: render,
    onKey(evt) {
      const k = evt.key.toLowerCase();
      if (k === 'b') setTool('build');
      else if (k === 's') setTool('start');
      else if (k === 'e') setTool('end');
      else if (k === 'x') setTool('erase');
      else if ((evt.key === 'Delete' || evt.key === 'Backspace') && state.selected) {
        const id = state.selected;
        mutate(() => removeNode(id));
        ctx.setStatus(`Removed node ${id}.`);
      } else if (evt.key === 'Escape' && state.selected) {
        state.selected = null;
        render();
      } else return false;
      return true;
    },
  };
}
