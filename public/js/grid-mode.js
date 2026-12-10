import { Player, History, codeLinesFor, fmt, clamp } from './lib.js';

const EMPTY = 0;
const WALL = 1;
const WEIGHT = 2;
const WEIGHT_COST = 5;

const A_NONE = 0;
const A_FRONTIER = 1;
const A_VISITED = 2;
const A_PATH = 3;

const MIN_DIM = 7;
const MAX_ROWS = 61;
const MAX_COLS = 91;
const BRUSHES = ['wall', 'weight', 'erase'];

const odd = (n) => (n % 2 ? n : n - 1);

export function createGridMode(ctx) {
  const $ = (sel) => document.querySelector(sel);
  const gridEl = $('#grid');
  const wrapEl = $('#grid-wrap');
  const diagBox = $('#diagonal');
  const brushButtons = [...document.querySelectorAll('[data-brush]')];

  let rows = 0;
  let cols = 0;
  let cells = null; // Uint8Array of EMPTY/WALL/WEIGHT
  let start = 0;
  let end = 0;
  let diagonal = false;
  let brush = 'wall';

  let animState = null; // Uint8Array of A_*
  let cellEls = [];
  let initialized = false;
  let live = false;
  let result = null;
  let lastSummary = null;
  let pathTimers = [];
  let visitedCount = 0;

  const player = new Player({
    apply: applyStep,
    onFinish: () => {
      live = true;
    },
    onPlayChange: (p) => ctx.setPlaying(p),
  });

  const history = new History(
    () => JSON.stringify(serialize()),
    (snap) => {
      applyData(JSON.parse(snap));
      afterEdit();
    },
    () => ctx.historyChanged()
  );

  const idx = (r, c) => r * cols + c;
  const rc = (i) => [Math.floor(i / cols), i % cols];

  // ---------- board setup ----------
  function defaultDims() {
    const r = wrapEl.getBoundingClientRect();
    const target = r.width < 700 ? 22 : 26;
    return {
      cols: odd(clamp(Math.floor(r.width / target), MIN_DIM, MAX_COLS)),
      rows: odd(clamp(Math.floor(r.height / target), MIN_DIM, MAX_ROWS)),
    };
  }

  function setDims(r, c) {
    rows = r;
    cols = c;
    cells = new Uint8Array(rows * cols);
    animState = new Uint8Array(rows * cols);
    buildDom();
  }

  function defaultEndpoints() {
    const mid = Math.max(1, odd(Math.floor(rows / 2)));
    start = idx(mid, Math.max(1, odd(Math.floor(cols / 5))));
    end = idx(mid, odd(cols - 1 - Math.floor(cols / 5)));
  }

  function buildDom() {
    const frag = document.createDocumentFragment();
    cellEls = new Array(rows * cols);
    for (let i = 0; i < rows * cols; i++) {
      const d = document.createElement('div');
      d.className = 'cell';
      cellEls[i] = d;
      frag.appendChild(d);
    }
    gridEl.replaceChildren(frag);
    gridEl.style.setProperty('--cols', cols);
    gridEl.setAttribute('aria-label', `Grid of ${rows} by ${cols} cells`);
    fitCells();
  }

  function fitCells() {
    const r = wrapEl.getBoundingClientRect();
    if (!r.width || !cols) return;
    const size = Math.floor(Math.min((r.width - cols) / cols, (r.height - rows) / rows));
    gridEl.style.setProperty('--cell', `${clamp(size, 6, 44)}px`);
  }

  function paint(i) {
    let cls = 'cell';
    if (i === start) cls += ' start';
    else if (i === end) cls += ' end';
    else if (cells[i] === WALL) cls += ' wall';
    else if (cells[i] === WEIGHT) cls += ' weight';
    const a = animState[i];
    if (a === A_PATH) cls += ' path';
    else if (a === A_VISITED) cls += ' visited';
    else if (a === A_FRONTIER) cls += ' frontier';
    const elm = cellEls[i];
    if (elm.className !== cls) elm.className = cls;
  }

  function paintAll() {
    for (let i = 0; i < cellEls.length; i++) paint(i);
  }

  // ---------- serialization ----------
  const CODE = ['e', 'w', 'm'];
  function rle(arr) {
    let out = '';
    for (let i = 0; i < arr.length; ) {
      let j = i;
      while (j < arr.length && arr[j] === arr[i]) j++;
      out += CODE[arr[i]] + (j - i);
      i = j;
    }
    return out;
  }
  function unrle(str, length) {
    const out = new Uint8Array(length);
    let pos = 0;
    for (const [, ch, count] of str.matchAll(/([ewm])(\d+)/g)) {
      const n = Number(count);
      if (pos + n > length) throw new Error('Grid data is too long.');
      out.fill(CODE.indexOf(ch), pos, pos + n);
      pos += n;
    }
    if (pos !== length) throw new Error('Grid data is incomplete.');
    return out;
  }

  function serialize() {
    return { v: 1, r: rows, c: cols, g: rle(cells), s: start, e: end, d: diagonal };
  }

  function applyData(data) {
    if (!data || typeof data !== 'object') throw new Error('Not a grid.');
    const r = data.r;
    const c = data.c;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < MIN_DIM || c < MIN_DIM || r > MAX_ROWS || c > MAX_COLS) {
      throw new Error('Grid size out of range.');
    }
    if (typeof data.g !== 'string') throw new Error('Missing grid data.');
    const decoded = unrle(data.g, r * c);
    const s = data.s;
    const e = data.e;
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e < 0 || s >= r * c || e >= r * c || s === e) {
      throw new Error('Invalid start or end.');
    }
    if (r !== rows || c !== cols) setDims(r, c);
    cells = decoded;
    cells[s] = EMPTY;
    cells[e] = EMPTY;
    start = s;
    end = e;
    diagonal = data.d === true;
    diagBox.checked = diagonal;
  }

  function tryLoad(data) {
    try {
      applyData(data);
      return true;
    } catch {
      return false;
    }
  }

  // ---------- algorithm ----------
  function toGraph() {
    const nodes = [];
    const edges = [];
    const orth = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    const diag = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    const open = (r, c) => r >= 0 && c >= 0 && r < rows && c < cols && cells[idx(r, c)] !== WALL;
    const cost = (i) => (cells[i] === WEIGHT && i !== end ? WEIGHT_COST : 1);

    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === WALL) continue;
      nodes.push(String(i));
      const [r, c] = rc(i);
      for (const [dr, dc] of orth) {
        if (open(r + dr, c + dc)) {
          const j = idx(r + dr, c + dc);
          edges.push({ from: String(i), to: String(j), weight: cost(j) });
        }
      }
      if (!diagonal) continue;
      for (const [dr, dc] of diag) {
        // No corner-cutting: both orthogonal neighbours must be open.
        if (open(r + dr, c + dc) && open(r + dr, c) && open(r, c + dc)) {
          const j = idx(r + dr, c + dc);
          edges.push({ from: String(i), to: String(j), weight: cost(j) * Math.SQRT2 });
        }
      }
    }
    return { directed: true, nodes, edges };
  }

  function clearRunVisuals() {
    player.clear();
    pathTimers.forEach(clearTimeout);
    pathTimers = [];
    animState.fill(A_NONE);
    result = null;
    visitedCount = 0;
    lastSummary = null;
    ctx.setResult(null);
    ctx.code(null);
  }

  function compute() {
    clearRunVisuals();
    const t0 = performance.now();
    try {
      result = window.Dijkstra.dijkstra(toGraph(), String(start), String(end));
    } catch (err) {
      ctx.setStatus(err.message, true);
      return false;
    }
    result.elapsedMs = performance.now() - t0;
    player.load(result.steps);
    return true;
  }

  function recomputeInstant() {
    if (!compute()) return;
    player.skipToEnd();
    paintAll();
  }

  function applyStep(step, quiet) {
    switch (step.type) {
      case 'init':
        animState[Number(step.node)] = A_FRONTIER;
        if (!quiet) {
          paint(Number(step.node));
          ctx.setStatus('Exploring outward from the start, always expanding the cheapest cell first…');
        }
        break;
      case 'visit': {
        const i = Number(step.node);
        animState[i] = A_VISITED;
        visitedCount++;
        if (!quiet) paint(i);
        break;
      }
      case 'relax':
        if (step.improved) {
          const j = Number(step.to);
          if (animState[j] === A_NONE) {
            animState[j] = A_FRONTIER;
            if (!quiet) paint(j);
          }
        }
        break;
      case 'done': {
        const path = step.path.map(Number);
        if (quiet) {
          for (const i of path) animState[i] = A_PATH;
        } else {
          path.forEach((i, k) =>
            pathTimers.push(
              setTimeout(() => {
                animState[i] = A_PATH;
                paint(i);
              }, k * 22)
            )
          );
        }
        if (path.length) {
          ctx.setStatus(`Shortest path costs ${fmt(step.distance)}. Drag the start or end, or paint walls, to re-route live.`);
        } else {
          ctx.setStatus('No path: the end is walled off. Erase some walls (or undo) and the path appears live.', true);
        }
        lastSummary = {
          value: path.length ? fmt(step.distance) : 'No path',
          route: path.length ? `${path.length} cells from start to end` : 'The end is unreachable',
          meta: `${visitedCount} cells explored · ${result.steps.length} steps · ${result.elapsedMs.toFixed(1)} ms`,
        };
        ctx.setResult(lastSummary);
        ctx.code([10]);
        return;
      }
    }
    if (!quiet) ctx.code(codeLinesFor(step, String(end)));
  }

  function delay() {
    const s = ctx.speed();
    return s <= 3 ? [90, 55, 30][s - 1] : 16;
  }
  function batch() {
    const s = ctx.speed();
    return s <= 3 ? 1 : Math.round(Math.pow(1.75, s - 3));
  }

  function togglePlay() {
    if (player.playing) return player.pause();
    if (!player.loaded || player.finished) {
      if (!compute()) return;
      live = false;
      paintAll();
    }
    player.play(delay, batch);
  }

  function stepOnce() {
    player.pause();
    if (!player.loaded || player.finished) {
      if (!compute()) return;
      live = false;
      paintAll();
    }
    // A single raw step is tiny on a grid; advance until the next cell is settled.
    do {
      player.stepOnce();
    } while (player.loaded && !player.finished && player.steps[player.i - 1].type !== 'visit');
  }

  function resetRun() {
    live = false;
    clearRunVisuals();
    paintAll();
    ctx.setStatus('Run cleared. Press Run to start again.');
  }

  /** Call after any board change. */
  function afterEdit() {
    if (live) recomputeInstant();
    else {
      clearRunVisuals();
      paintAll();
    }
    ctx.save();
  }

  // ---------- painting & dragging ----------
  let gesture = null;
  let livePending = false;

  function scheduleLive() {
    if (!live || livePending) return;
    livePending = true;
    requestAnimationFrame(() => {
      livePending = false;
      recomputeInstant();
    });
  }

  function beginEdit() {
    if (!gesture.recorded) {
      history.record();
      gesture.recorded = true;
      if (!live) {
        clearRunVisuals();
        paintAll();
      }
    }
  }

  function cellAt(evt) {
    const r = gridEl.getBoundingClientRect();
    const c = Math.floor(((evt.clientX - r.left) / r.width) * cols);
    const row = Math.floor(((evt.clientY - r.top) / r.height) * rows);
    if (c < 0 || row < 0 || c >= cols || row >= rows) return -1;
    return idx(row, c);
  }

  function lineCells(a, b) {
    // Bresenham, so fast strokes don't leave gaps.
    let [r0, c0] = rc(a);
    const [r1, c1] = rc(b);
    const out = [];
    const dr = Math.abs(r1 - r0);
    const dc = Math.abs(c1 - c0);
    const sr = r0 < r1 ? 1 : -1;
    const sc = c0 < c1 ? 1 : -1;
    let err = dc - dr;
    for (;;) {
      out.push(idx(r0, c0));
      if (r0 === r1 && c0 === c1) break;
      const e2 = 2 * err;
      if (e2 > -dr) {
        err -= dr;
        c0 += sc;
      }
      if (e2 < dc) {
        err += dc;
        r0 += sr;
      }
    }
    return out;
  }

  function paintAt(i) {
    if (i === start || i === end || cells[i] === gesture.value) return;
    beginEdit();
    cells[i] = gesture.value;
    paint(i);
    scheduleLive();
  }

  function moveEndpoint(i) {
    const other = gesture.kind === 'start' ? end : start;
    if (i === other || cells[i] === WALL) return;
    beginEdit();
    const old = gesture.kind === 'start' ? start : end;
    if (gesture.kind === 'start') start = i;
    else end = i;
    paint(old);
    paint(i);
    scheduleLive();
  }

  gridEl.addEventListener('pointerdown', (evt) => {
    if (evt.button !== 0) return;
    const i = cellAt(evt);
    if (i < 0) return;
    evt.preventDefault();
    if (player.playing) player.pause();
    if (i === start || i === end) {
      gesture = { kind: i === start ? 'start' : 'end', last: i, recorded: false };
      gridEl.classList.add('dragging');
    } else {
      const value =
        brush === 'erase' ? EMPTY : brush === 'wall' ? (cells[i] === WALL ? EMPTY : WALL) : cells[i] === WEIGHT ? EMPTY : WEIGHT;
      gesture = { kind: 'paint', value, last: i, recorded: false };
      paintAt(i);
    }
    gridEl.setPointerCapture(evt.pointerId);
  });

  gridEl.addEventListener('pointermove', (evt) => {
    if (!gesture) return;
    const i = cellAt(evt);
    if (i < 0 || i === gesture.last) return;
    if (gesture.kind === 'paint') {
      for (const j of lineCells(gesture.last, i)) paintAt(j);
    } else {
      moveEndpoint(i);
    }
    gesture.last = i;
  });

  const endGesture = () => {
    if (!gesture) return;
    if (gesture.recorded) ctx.save();
    gesture = null;
    gridEl.classList.remove('dragging');
  };
  gridEl.addEventListener('pointerup', endGesture);
  gridEl.addEventListener('pointercancel', endGesture);
  gridEl.addEventListener('contextmenu', (evt) => evt.preventDefault());

  function setBrush(b) {
    if (!BRUSHES.includes(b)) return;
    brush = b;
    brushButtons.forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.brush === b)));
    const hints = {
      wall: 'Wall brush: click or drag to draw walls the path must go around.',
      weight: `Mud brush: mud cells cost ${WEIGHT_COST}× to cross, so the path avoids them when it can.`,
      erase: 'Eraser: drag to clear walls and mud.',
    };
    ctx.setStatus(hints[b]);
  }
  brushButtons.forEach((btn) => btn.addEventListener('click', () => setBrush(btn.dataset.brush)));

  diagBox.addEventListener('change', () => {
    history.record();
    diagonal = diagBox.checked;
    afterEdit();
  });

  // ---------- generators ----------
  function boardAction(fn, message) {
    player.pause();
    history.record();
    fn();
    cells[start] = EMPTY;
    cells[end] = EMPTY;
    afterEdit();
    if (message && !live) ctx.setStatus(message);
  }

  function generateMaze() {
    cells.fill(WALL);
    const maxR = rows % 2 ? rows - 2 : rows - 3;
    const maxC = cols % 2 ? cols - 2 : cols - 3;
    const stack = [[1, 1]];
    cells[idx(1, 1)] = EMPTY;
    while (stack.length) {
      const [r, c] = stack[stack.length - 1];
      const options = [[r - 2, c], [r + 2, c], [r, c - 2], [r, c + 2]].filter(
        ([nr, nc]) => nr >= 1 && nr <= maxR && nc >= 1 && nc <= maxC && cells[idx(nr, nc)] === WALL
      );
      if (!options.length) {
        stack.pop();
        continue;
      }
      const [nr, nc] = options[Math.floor(Math.random() * options.length)];
      cells[idx((r + nr) / 2, (c + nc) / 2)] = EMPTY;
      cells[idx(nr, nc)] = EMPTY;
      stack.push([nr, nc]);
    }
    // Knock out a few walls so there are loops, giving Dijkstra real choices to make.
    for (let r = 1; r <= maxR; r++) {
      for (let c = 1; c <= maxC; c++) {
        if ((r + c) % 2 === 1 && cells[idx(r, c)] === WALL && Math.random() < 0.08) cells[idx(r, c)] = EMPTY;
      }
    }
    start = idx(1, 1);
    end = idx(maxR, maxC);
  }

  const actions = {
    maze: () => boardAction(generateMaze, 'Maze generated. Press Run to solve it.'),
    walls: () =>
      boardAction(() => {
        for (let i = 0; i < cells.length; i++) {
          if (cells[i] === WALL) cells[i] = EMPTY;
          if (cells[i] === EMPTY && Math.random() < 0.27) cells[i] = WALL;
        }
      }, 'Random walls scattered.'),
    mud: () =>
      boardAction(() => {
        for (let i = 0; i < cells.length; i++) {
          if (cells[i] === WEIGHT) cells[i] = EMPTY;
          if (cells[i] === EMPTY && Math.random() < 0.22) cells[i] = WEIGHT;
        }
      }, `Mud scattered. Each mud cell costs ${WEIGHT_COST} to enter instead of 1.`),
    clearPath: () => resetRun(),
    clearBoard: () => boardAction(() => cells.fill(EMPTY), 'Board cleared. Draw some walls!'),
  };
  document.querySelectorAll('[data-grid-action]').forEach((btn) =>
    btn.addEventListener('click', () => actions[btn.dataset.gridAction]())
  );

  // ---------- mode lifecycle ----------
  return {
    history,
    activate(saved) {
      ctx.setRunnable(true);
      if (!initialized) {
        initialized = true;
        if (!(saved && tryLoad(saved))) {
          const d = defaultDims();
          setDims(d.rows, d.cols);
          defaultEndpoints();
          generateMaze();
        }
        paintAll();
        history.clear();
        ctx.setStatus('Draw walls by dragging, drag the ▶ start or ◎ end, then press Run.');
      } else {
        fitCells();
        if (lastSummary) ctx.setResult(lastSummary);
      }
    },
    deactivate() {
      player.pause();
    },
    load(data) {
      if (!initialized) {
        initialized = true;
        const d = defaultDims();
        setDims(d.rows, d.cols);
        defaultEndpoints();
      }
      if (!tryLoad(data)) return false;
      live = false;
      clearRunVisuals();
      paintAll();
      history.clear();
      return true;
    },
    serialize,
    togglePlay,
    stepOnce,
    resetRun,
    onResize: fitCells,
    onKey(evt) {
      const k = evt.key.toLowerCase();
      if (k === 'w') setBrush('wall');
      else if (k === 'm') setBrush('weight');
      else if (k === 'x') setBrush('erase');
      else if (k === 'g') actions.maze();
      else return false;
      return true;
    },
  };
}
