// web/js/core/state.js
// Execution modes, snapshot persistence helpers, and initial node state factory.

export const MODE = Object.freeze({
  IDLE: 'IDLE',
  AUTO_RUNNING: 'AUTO_RUNNING',
  STOPPING: 'STOPPING',
  ABORTED: 'ABORTED',
});

export const SNAPSHOT_STATUS = Object.freeze({
  IDLE: 'IDLE',
  STOPPED: 'STOPPED',
  COMPLETED: 'COMPLETED',
});

const LS_LAST_DIR = 'ISeq.lastDir';
const LS_PROGRESS_PREFIX = 'ISeq.progress.';
const SNAPSHOT_VERSION = 1;

function toNonNegativeInt(value, fallback = 0) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function getWorkflowId(app) {
  try {
    if (app && app.graph) {
      const serialized = typeof app.graph.serialize === 'function' ? app.graph.serialize() : null;
      if (serialized && serialized.id != null) return String(serialized.id);
      if (app.graph.id != null) return String(app.graph.id);
    }
  } catch (_) {
    // Ignore graph serialization errors during early lifecycle stages.
  }
  return 'default';
}

function progressKey(app, nodeId) {
  return `${LS_PROGRESS_PREFIX}${getWorkflowId(app)}.${String(nodeId ?? 'unknown')}`;
}

export function readSnapshot(app, nodeId) {
  try {
    const raw = localStorage.getItem(progressKey(app, nodeId));
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    if (obj.version !== SNAPSHOT_VERSION) return null;

    const validStatus =
      obj.status === SNAPSHOT_STATUS.STOPPED || obj.status === SNAPSHOT_STATUS.COMPLETED
        ? obj.status
        : SNAPSHOT_STATUS.IDLE;

    return {
      version: SNAPSHOT_VERSION,
      dir: typeof obj.dir === 'string' ? obj.dir : '',
      index: toNonNegativeInt(obj.index, 0),
      total: toNonNegativeInt(obj.total, 0),
      status: validStatus,
      stoppedAt: toNonNegativeInt(obj.stoppedAt, 0),
      lastError: typeof obj.lastError === 'string' ? obj.lastError : '',
      filesSignature: typeof obj.filesSignature === 'string' ? obj.filesSignature : '',
    };
  } catch (_) {
    return null;
  }
}

export function writeSnapshot(app, nodeId, partial = {}) {
  const prev = readSnapshot(app, nodeId) || {};
  const next = {
    version: SNAPSHOT_VERSION,
    dir: partial.dir !== undefined ? String(partial.dir || '') : (prev.dir || ''),
    index: partial.index !== undefined ? toNonNegativeInt(partial.index, 0) : (prev.index || 0),
    total: partial.total !== undefined ? toNonNegativeInt(partial.total, 0) : (prev.total || 0),
    status: partial.status !== undefined ? partial.status : (prev.status || SNAPSHOT_STATUS.IDLE),
    stoppedAt:
      partial.stoppedAt !== undefined ? toNonNegativeInt(partial.stoppedAt, 0) : (prev.stoppedAt || 0),
    lastError:
      partial.lastError !== undefined ? String(partial.lastError || '') : (prev.lastError || ''),
    filesSignature:
      partial.filesSignature !== undefined
        ? String(partial.filesSignature || '')
        : (prev.filesSignature || ''),
  };

  try {
    localStorage.setItem(progressKey(app, nodeId), JSON.stringify(next));
  } catch (_) {
    // Ignore storage quota or privacy-mode errors.
  }
  return next;
}

export function clearSnapshot(app, nodeId) {
  try {
    localStorage.removeItem(progressKey(app, nodeId));
  } catch (_) {
    // Ignore storage errors.
  }
}

export function needsRecovery(snapshot) {
  return (
    !!snapshot &&
    snapshot.status === SNAPSHOT_STATUS.STOPPED &&
    snapshot.index > 0 &&
    snapshot.index < snapshot.total
  );
}

export function isCompletedSnapshot(snapshot) {
  return !!snapshot && snapshot.status === SNAPSHOT_STATUS.COMPLETED;
}

export function readLastDir() {
  try {
    return localStorage.getItem(LS_LAST_DIR) || '';
  } catch (_) {
    return '';
  }
}

export function writeLastDir(dir) {
  try {
    if (dir) localStorage.setItem(LS_LAST_DIR, String(dir));
    else localStorage.removeItem(LS_LAST_DIR);
  } catch (_) {
    // Ignore storage errors.
  }
}

export function createState(app, nodeId) {
  return {
    app,
    nodeId,
    mode: MODE.IDLE,
    index: 0,
    total: 0,
    lastError: '',
  };
}