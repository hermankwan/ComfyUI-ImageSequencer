// web/imgseq_init.js
// Frontend extension entry point for ComfyUI-ImageSequencer.

import { app } from '/scripts/app.js';
import { registerLoaderLogic } from './js/nodes/loader_logic.js';
import { registerQueuerLogic } from './js/nodes/queuer_logic.js';
import { registerViewerLogic } from './js/nodes/viewer_logic.js';
import { registerTimerLogic } from './js/nodes/timer_logic.js';
import { registerSaverLogic } from './js/nodes/saver_logic.js';

// --- Registration Helpers ---

function safeRegister(registerFn, nodeType, nodeData, key) {
  if (typeof registerFn !== 'function' || !nodeType?.prototype) return;
  const guardKey = `_iseqRegistered_${key}`;
  if (nodeType.prototype[guardKey]) return;
  nodeType.prototype[guardKey] = true;
  registerFn(nodeType, nodeData);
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