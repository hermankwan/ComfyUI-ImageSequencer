// © 2026 Herman Kwan | Released under the MIT License
// web/imgseq_init.js
// Frontend extension entry point for ComfyUI-ImageSequencer.
// @layer entry
// @version v1.0.3.20261219.1 | @date 2026-12-17 | Stage 7 isolated per-node registration

import { app } from '/scripts/app.js';
import { registerLoaderLogic } from './js/nodes/loader_logic.js';
import { registerQueuerLogic } from './js/nodes/queuer_logic.js';
import { registerViewerLogic } from './js/nodes/viewer_logic.js';
import { registerTimerLogic } from './js/nodes/timer_logic.js';
import { registerSaverLogic } from './js/nodes/saver_logic.js';

// --- Registration Helpers ---

// One node failing to register must not block the remaining node types.
function safeRegister(registerFn, nodeType, nodeData, key) {
  if (typeof registerFn !== 'function' || !nodeType?.prototype) return false;
  const guardKey = `_iseqRegistered_${key}`;
  if (nodeType.prototype[guardKey]) return true;
  try {
    registerFn(nodeType, nodeData);
  } catch (err) {
    console.error(
      `[ImageSequencer] ${key} node registration failed; other nodes stay available.`,
      err,
    );
    return false;
  }
  nodeType.prototype[guardKey] = true;
  return true;
}

// --- Extension Registration ---

app.registerExtension({
  name: 'Comfy.ImageSeq.Init',
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (!nodeType || !nodeData?.name) return;

    switch (nodeData.name) {
      case 'ImageSeqLoader':
        safeRegister(registerLoaderLogic, nodeType, nodeData, 'loader');
        break;
      case 'ImageSeqQueuer':
        safeRegister(registerQueuerLogic, nodeType, nodeData, 'queuer');
        break;
      case 'ImageSeqViewer':
        safeRegister(registerViewerLogic, nodeType, nodeData, 'viewer');
        break;
      case 'ImageSeqTimer':
        safeRegister(registerTimerLogic, nodeType, nodeData, 'timer');
        break;
      case 'ImageSeqSaver':
        safeRegister(registerSaverLogic, nodeType, nodeData, 'saver');
        break;
      default:
        break;
    }
  },
});