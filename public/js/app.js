import { createGraphMode } from './graph-mode.js';
import { createGridMode } from './grid-mode.js';
import { encodeShare, decodeShare, storage } from './lib.js';

const $ = (sel) => document.querySelector(sel);
const statusEl = $('#status');
const summaryEl = $('#summary');
const runBtn = $('#run');
const stepBtn = $('#step');
const resetBtn = $('#reset');
const speedInput = $('#speed');
const undoBtn = $('#undo');
const redoBtn = $('#redo');
const shareBtn = $('#share');
const toastsEl = $('#toasts');
const codeLines = [...document.querySelectorAll('#code li')];
const tabs = [...document.querySelectorAll('[data-mode-tab]')];

function setStatus(msg, isError = false) {
  statusEl.textContent = msg;
  statusEl.classList.toggle('error', isError);
}

function toast(msg, kind = 'info') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  t.textContent = msg;
  toastsEl.appendChild(t);
  setTimeout(() => t.classList.add('out'), 2600);
  setTimeout(() => t.remove(), 3000);
}

function setResult(r) {
  summaryEl.replaceChildren();
  if (!r) {
    summaryEl.textContent = 'Run the algorithm to see the shortest path.';
    summaryEl.classList.add('empty');
    return;
  }
  summaryEl.classList.remove('empty');
  for (const [cls, text] of [['big', r.value], ['route', r.route], ['meta', r.meta]]) {
    const d = document.createElement('div');
    d.className = cls;
    d.textContent = text;
    summaryEl.appendChild(d);
  }
}

function code(lines) {
  for (const li of codeLines) li.classList.toggle('active', Boolean(lines && lines.includes(Number(li.dataset.line))));
}

function setPlaying(playing) {
  runBtn.textContent = playing ? '❚❚ Pause' : '▶ Run';
  runBtn.setAttribute('aria-pressed', String(playing));
}

function setRunnable(ok) {
  runBtn.disabled = !ok;
  stepBtn.disabled = !ok;
}

let modeName = null;
let current = null;
let saveTimer = null;

function save() {
  const name = modeName;
  const mode = current;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => storage.set(`dp:${name}`, mode.serialize()), 250);
}

function historyChanged() {
  if (!current) return;
  undoBtn.disabled = !current.history.canUndo;
  redoBtn.disabled = !current.history.canRedo;
}

const ctx = { speed: () => Number(speedInput.value), setStatus, toast, setResult, code, setPlaying, setRunnable, save, historyChanged };

if (!window.Dijkstra) {
  setStatus('Failed to load the algorithm. Please refresh the page.', true);
  throw new Error('Dijkstra library missing');
}

const modes = { graph: createGraphMode(ctx), grid: createGridMode(ctx) };

function switchMode(name) {
  if (!(name in modes) || name === modeName) return;
  if (current) current.deactivate();
  modeName = name;
  current = modes[name];
  document.body.dataset.mode = name;
  for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.modeTab === name));
  storage.set('dp:mode', name);
  setResult(null);
  code(null);
  setPlaying(false);
  current.activate(storage.get(`dp:${name}`));
  historyChanged();
}

tabs.forEach((t) => t.addEventListener('click', () => switchMode(t.dataset.modeTab)));

runBtn.addEventListener('click', () => current.togglePlay());
stepBtn.addEventListener('click', () => current.stepOnce());
resetBtn.addEventListener('click', () => current.resetRun());
undoBtn.addEventListener('click', () => current.history.undo());
redoBtn.addEventListener('click', () => current.history.redo());

shareBtn.addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}#s=${encodeShare({ m: modeName, d: current.serialize() })}`;
  try {
    await navigator.clipboard.writeText(url);
    toast('Share link copied to clipboard');
  } catch {
    window.prompt('Copy this link to share your playground:', url);
  }
});

document.addEventListener('keydown', (evt) => {
  const t = evt.target;
  if (t instanceof Element && t.closest('input, select, textarea, [contenteditable]')) return;
  const mod = evt.ctrlKey || evt.metaKey;
  const key = evt.key.toLowerCase();
  if (mod && key === 'z') {
    evt.preventDefault();
    if (evt.shiftKey) current.history.redo();
    else current.history.undo();
    return;
  }
  if (mod && key === 'y') {
    evt.preventDefault();
    current.history.redo();
    return;
  }
  if (mod || evt.altKey) return;
  if (evt.key === ' ') {
    if (t instanceof Element && t.closest('button')) return; // the button handles its own Space
    evt.preventDefault();
    if (!runBtn.disabled) runBtn.click();
  } else if (evt.key === 'ArrowRight') {
    if (!stepBtn.disabled) stepBtn.click();
  } else if (key === 'r') {
    resetBtn.click();
  } else if (evt.key === '1') {
    switchMode('graph');
  } else if (evt.key === '2') {
    switchMode('grid');
  } else if (current.onKey(evt)) {
    evt.preventDefault();
  }
});

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => current.onResize(), 80);
});

// ---------- boot ----------
const hash = location.hash.slice(1);
const shared = hash.startsWith('s=') ? decodeShare(hash.slice(2)) : null;
const savedMode = storage.get('dp:mode');
const initialMode = shared && shared.m in modes ? shared.m : typeof savedMode === 'string' && savedMode in modes ? savedMode : 'graph';

switchMode(initialMode);
if (hash.startsWith('s=')) {
  if (shared && current.load(shared.d)) {
    toast('Loaded a shared playground');
    current.resetRun();
    setStatus('Shared playground loaded. Press Run!');
    save();
  } else {
    toast('That share link is invalid or damaged', 'error');
  }
  history.replaceState(null, '', location.pathname);
}
