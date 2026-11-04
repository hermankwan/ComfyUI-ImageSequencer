import { app } from '/scripts/app.js';
import { MODE } from '../core/state.js';

export function registerQueuer(nodeType, nodeData) {
  const onNodeCreated = nodeType.prototype.onNodeCreated;
  nodeType.prototype.onNodeCreated = function () {
    const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
    const node = this;
    node._iseqMode = MODE.IDLE;
    node._iseqTotal = 0;
    node._iseqFiles = [];

    if (!document.getElementById('iseq-queuer-style')) {
      const style = document.createElement('style');
      style.id = 'iseq-queuer-style';
      style.textContent = `
        .iseq-q-panel { display: flex; flex-direction: column; gap: 6px; padding: 8px; background: #1e1e1e; border-radius: 4px; font-size: 12px; border: 1px solid #333; }
        .iseq-q-status { display: flex; justify-content: space-between; align-items: center; color: #bbb; font-weight: 500; }
        .iseq-q-bar { height: 6px; background: #333; border-radius: 3px; overflow: hidden; }
        .iseq-q-bar-fill { height: 100%; background: #4a90d9; width: 0%; transition: width 0.2s; }
        .iseq-q-btns { display: flex; gap: 6px; margin-top: 4px; }
        .iseq-q-btn { flex: 1; padding: 4px; background: #2a2a2a; border: 1px solid #555; color: #ccc; border-radius: 3px; cursor: pointer; text-align: center; }
        .iseq-q-btn:hover:not(:disabled) { background: #3a3a3a; }
        .iseq-q-btn:disabled { opacity: 0.4; cursor: not-allowed; }
      `;
      document.head.appendChild(style);
    }

    const container = document.createElement('div');
    container.className = 'iseq-q-panel';

    const statusRow = document.createElement('div');
    statusRow.className = 'iseq-q-status';
    const statusText = document.createElement('span');
    statusText.textContent = '就绪 (IDLE)';
    statusRow.appendChild(statusText);

    const barWrap = document.createElement('div');
    barWrap.className = 'iseq-q-bar';
    const barFill = document.createElement('div');
    barFill.className = 'iseq-q-bar-fill';
    barWrap.appendChild(barFill);

    const btnRow = document.createElement('div');
    btnRow.className = 'iseq-q-btns';
    
    const btnQueue = document.createElement('button');
    btnQueue.className = 'iseq-q-btn';
    btnQueue.textContent = 'Queue all';

    const btnStop = document.createElement('button');
    btnStop.className = 'iseq-q-btn';
    btnStop.textContent = 'Stop';
    btnStop.disabled = true;

    btnRow.append(btnQueue, btnStop);
    container.append(statusRow, barWrap, btnRow);

    const widget = node.addDOMWidget('queuer_panel', 'queuer_panel', container, {
      getValue() { return ''; },
      setValue() { /* noop */ }
    });
    if (widget) {
      widget.computeSize = (width) => [width, 95];
    }

    const updateUI = () => {
      const idxW = node.widgets.find(w => w.name === 'index');
      let current = (idxW && idxW.value) ? Number(idxW.value) : 0;
      const total = node._iseqTotal;

      const pct = total > 0 ? Math.min(100, (current / total) * 100) : 0;
      barFill.style.width = `${pct}%`;

      if (node._iseqMode === MODE.IDLE) {
        statusText.textContent = `就绪 (${current} / ${total})`;
        btnQueue.disabled = false;
        btnStop.disabled = true;
      } else if (node._iseqMode === MODE.AUTO_RUNNING) {
        statusText.textContent = `运行中... (${current} / ${total})`;
        btnQueue.disabled = true;
        btnStop.disabled = false;
      }
    };

    const triggerNext = () => {
      if (node._iseqMode !== MODE.AUTO_RUNNING) return;
      
      const idxW = node.widgets.find(w => w.name === 'index');
      let current = (idxW && idxW.value) ? Number(idxW.value) : 0;
      
      if (node._iseqTotal > 0 && current >= node._iseqTotal - 1) {
          // 强制把 index 归位到 0，这样下次点 Queue all 必然从头开始
          if (idxW) idxW.value = 0;
          node._iseqMode = MODE.IDLE;
          updateUI();
          return;
      }

      if (idxW) {
          idxW.value = current + 1;
          if (idxW.callback) idxW.callback(idxW.value);
      }
      updateUI();
      
      setTimeout(() => {
          if (node._iseqMode === MODE.AUTO_RUNNING) {
              app.queuePrompt(0, 1);
          }
      }, 100);
    };

    btnQueue.addEventListener('click', () => {
      const idxW = node.widgets.find(w => w.name === 'index');
      if (idxW) idxW.value = 0;
      
      // 启动新一轮时，清空共享数据并强制 Viewer 解锁
      app.iseqSharedData = { files: [], current_index: 0 };
      
      node._iseqMode = MODE.AUTO_RUNNING;
      updateUI();
      app.queuePrompt(0, 1);
    });

    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function(message) {
      const rExec = onExecuted ? onExecuted.apply(this, arguments) : undefined;
      
      if (message && message.total_images && message.total_images.length > 0) {
        node._iseqTotal = message.total_images[0];
      }

      if (message && message.files && message.files.length > 0) {
        node._iseqFiles = message.files[0];
        app.iseqSharedData = {
            files: message.files[0],
            current_index: message.current_index ? message.current_index[0] : 0
        };
      }

      if (node._iseqMode === MODE.AUTO_RUNNING) {
        triggerNext();
      }
      
      updateUI();
      return rExec;
    };

    // 👇 新增：拦截工作流加载，强制把 index 归零 👇
    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      const rConf = onConfigure ? onConfigure.apply(this, arguments) : undefined;
      // 延迟一点点，等 ComfyUI 把所有的 widget 值都灌入后，强制重置
      setTimeout(() => {
        const idxW = node.widgets.find(w => w.name === 'index');
        if (idxW) {
            idxW.value = 0;
            if (idxW.callback) idxW.callback(0);
        }
        node._iseqMode = MODE.IDLE;
        updateUI();
      }, 50);
      return rConf;
    };

    updateUI();
    return r;
  };
}