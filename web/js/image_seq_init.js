import { app } from '/scripts/app.js';
import { registerLoader } from './iseq/nodes/loader_ui.js';
import { registerQueuer } from './iseq/nodes/queuer_ui.js';
import { registerViewer } from './iseq/nodes/viewer_ui.js';
import { registerTimer } from './iseq/nodes/timer_ui.js';

app.registerExtension({
  name: 'Comfy.ImageSeq.Init',
  
  async beforeRegisterNodeDef(nodeType, nodeData) {
    // 根据节点名称，将各自的 UI 注册逻辑分发到对应的模块
    switch (nodeData.name) {
      case 'ImageSeqLoader':
        registerLoader(nodeType, nodeData);
        break;
      case 'ImageSeqQueuer':
        registerQueuer(nodeType, nodeData);
        break;
      case 'ImageSeqViewer':
        registerViewer(nodeType, nodeData);
        break;
      case 'ImageSeqTimer':
        registerTimer(nodeType, nodeData);
        break;
    }
  }
});