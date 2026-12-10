// Shared building blocks for both playground modes.

export const fmt = (n) =>
  n === null || n === undefined || n === Infinity ? '∞' : String(+Number(n).toFixed(2));

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Plays back an algorithm trace. `apply(step, quiet)` renders one step;
 * quiet=true means "fast-forwarding, skip per-step UI work".
 */
export class Player {
  constructor({ apply, onFinish, onPlayChange }) {
    this.apply = apply;
    this.onFinish = onFinish;
    this.onPlayChange = onPlayChange;
    this.steps = null;
    this.i = 0;
    this.timer = null;
  }

  get loaded() {
    return this.steps !== null;
  }

  get finished() {
    return this.steps !== null && this.i >= this.steps.length;
  }

  get playing() {
    return this.timer !== null;
  }

  load(steps) {
    this.clear();
    this.steps = steps;
    this.i = 0;
  }

  #advance(quiet) {
    this.apply(this.steps[this.i++], quiet);
    if (this.finished) this.onFinish();
  }

  play(delayFn, batchFn) {
    if (this.playing || !this.loaded || this.finished) return;
    this.onPlayChange(true);
    const tick = () => {
      const n = batchFn();
      for (let k = 0; k < n && !this.finished; k++) this.#advance(false);
      if (this.finished) {
        this.timer = null;
        this.onPlayChange(false);
      } else {
        this.timer = setTimeout(tick, delayFn());
      }
    };
    this.timer = setTimeout(tick, 0);
  }

  pause() {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.onPlayChange(false);
  }

  stepOnce() {
    this.pause();
    if (this.loaded && !this.finished) this.#advance(false);
  }

  skipToEnd() {
    this.pause();
    while (this.loaded && !this.finished) this.#advance(true);
  }

  clear() {
    this.pause();
    this.steps = null;
    this.i = 0;
  }
}

/** Snapshot-based undo/redo. Call record() *before* each mutation. */
export class History {
  constructor(snapshot, restore, onChange, limit = 150) {
    this.snapshot = snapshot;
    this.restore = restore;
    this.onChange = onChange;
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  record() {
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
    this.onChange();
  }

  undo() {
    if (!this.canUndo) return false;
    this.redoStack.push(this.snapshot());
    this.restore(this.undoStack.pop());
    this.onChange();
    return true;
  }

  redo() {
    if (!this.canRedo) return false;
    this.undoStack.push(this.snapshot());
    this.restore(this.redoStack.pop());
    this.onChange();
    return true;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.onChange();
  }
}

/** Which pseudocode lines a trace step corresponds to. */
export function codeLinesFor(step, target) {
  switch (step.type) {
    case 'init':
      return [1, 2];
    case 'visit':
      return step.node === target ? [4, 5] : [4];
    case 'relax':
      return step.improved ? [7, 8, 9] : [6, 7];
    case 'done':
      return [10];
    default:
      return [];
  }
}

/** Animation delay for the speed slider (1 = slow, 10 = fast). */
export const delayForSpeed = (speed) => Math.round(1100 * Math.pow(0.675, speed - 1));

// ---------- share links & persistence ----------
export function encodeShare(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeShare(str) {
  try {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

export const storage = {
  get(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? null : JSON.parse(raw);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage full or disabled: autosave is best-effort */
    }
  },
};
