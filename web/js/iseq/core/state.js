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

function getWorkflowId(app) {
  try {
    if (app && app.graph) {
      const s = typeof app.graph.serialize === 'function' ? app.graph.serialize() : null;
      if (s && s.id) return String(s.id);
      if (app.graph.id != null) return String(app.graph.id);
    }
  } catch (_) { /* ignore */ }
  return 'default';
}

function progressKey(app, nodeId) {
  return `${LS_PROGRESS_PREFIX}${getWorkflowId(app)}.${nodeId}`;
}

export function readSnapshot(app, nodeId) {
  try {
    const raw = localStorage.getItem(progressKey(app, nodeId));
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    if (obj.version !== SNAPSHOT_VERSION) return null;
    return {
      version: SNAPSHOT_VERSION,
      dir: typeof obj.dir === 'string' ? obj.dir : '',
      index: Number.isFinite(obj.index) ? obj.index : 0,
      total: Number.isFinite(obj.total) ? obj.total : 0,
      status: obj.status === SNAPSHOT_STATUS.STOPPED || obj.status === SNAPSHOT_STATUS.COMPLETED ? obj.status : SNAPSHOT_STATUS.IDLE,
      stoppedAt: Number.isFinite(obj.stoppedAt) ? obj.stoppedAt : 0,
      lastError: typeof obj.lastError === 'string' ? obj.lastError : '',
      filesSignature: typeof obj.filesSignature === 'string' ? obj.filesSignature : '',
    };
  } catch (_) {
    return null;
  }
}

export function writeSnapshot(app, nodeId, partial) {
  const prev = readSnapshot(app, nodeId) || {};
  const next = {
    version: SNAPSHOT_VERSION,
    dir: partial.dir !== undefined ? partial.dir : (prev.dir || ''),
    index: partial.index !== undefined ? partial.index : (prev.index || 0),
    total: partial.total !== undefined ? partial.total : (prev.total || 0),
    status: partial.status !== undefined ? partial.status : (prev.status || SNAPSHOT_STATUS.IDLE),
    stoppedAt: partial.stoppedAt !== undefined ? partial.stoppedAt : (prev.stoppedAt || 0),
    lastError: partial.lastError !== undefined ? partial.lastError : (prev.lastError || ''),
    filesSignature: partial.filesSignature !== undefined ? partial.filesSignature : (prev.filesSignature || ''),
  };
  try {
    localStorage.setItem(progressKey(app, nodeId), JSON.stringify(next));
  } catch (_) { /* ignore */ }
  return next;
}

export function clearSnapshot(app, nodeId) {
  try {
    localStorage.removeItem(progressKey(app, nodeId));
  } catch (_) { /* ignore */ }
}

export function needsRecovery(snapshot) {
  return !!snapshot && snapshot.status === SNAPSHOT_STATUS.STOPPED && snapshot.index > 0 && snapshot.index < snapshot.total;
}

export function isCompletedSnapshot(snapshot) {
  return !!snapshot && snapshot.status === SNAPSHOT_STATUS.COMPLETED;
}

export function readLastDir() {
  try { return localStorage.getItem(LS_LAST_DIR) || ''; } catch (_) { return ''; }
}

export function writeLastDir(dir) {
  try {
    if (dir) localStorage.setItem(LS_LAST_DIR, dir);
    else localStorage.removeItem(LS_LAST_DIR);
  } catch (_) { /* ignore */ }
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