import { app } from '/scripts/app.js';
import { listImages } from '../core/api.js';

export function registerLoader(nodeType, nodeData) {
  const onNodeCreated = nodeType.prototype.onNodeCreated;
  nodeType.prototype.onNodeCreated = function () {
    const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    const container = document.createElement('div');
    container.style.cssText = `
      display: flex; flex-direction: column; gap: 4px;
      padding: 6px; background: #222; border-radius: 4px;
      font-size: 11px; color: #bbb; border: 1px solid #333;
    `;

    const label = document.createElement('div');
    label.style.cssText = "overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #4a90d9;";
    
    const btnRow = document.createElement('div');
    btnRow.style.cssText = "display: flex; gap: 4px;";

    const btnPickDir = document.createElement('button');
    btnPickDir.textContent = "Browse";
    btnPickDir.className = "iseq-btn";
    btnPickDir.style.cssText = "padding: 2px 6px; font-size: 11px; cursor: pointer; flex: 1;";

    const btnRescan = document.createElement('button');
    btnRescan.textContent = "Rescan";
    btnRescan.className = "iseq-btn";
    btnRescan.style.cssText = "padding: 2px 6px; font-size: 11px; cursor: pointer;";

    btnRow.append(btnPickDir, btnRescan);
    container.append(label, btnRow);

    const widget = node.addDOMWidget('loader_panel', 'loader_panel', container, {
      getValue() { return ''; },
      setValue() { /* noop */ }
    });
    if (widget) {
      widget.computeSize = (width) => [width, 70];
    }

    const syncDataAndUI = async () => {
      const sourceWidget = node.widgets.find(w => w.name === 'source');
      const subfoldersWidget = node.widgets.find(w => w.name === 'include_subfolders');
      const fileTypesWidget = node.widgets.find(w => w.name === 'file_types');
      const sortWidget = node.widgets.find(w => w.name === 'sort_order');

      const sourceVal = sourceWidget ? sourceWidget.value : "";
      const subfoldersVal = subfoldersWidget ? subfoldersWidget.value : false;
      const fileTypesVal = fileTypesWidget ? fileTypesWidget.value : "all";
      const sortVal = sortWidget ? sortWidget.value : "natural";
      
      if (!sourceVal) {
        label.textContent = "No folder selected";
        return;
      }

      try {
        const res = await listImages({ 
            dir: sourceVal, 
            types: fileTypesVal, 
            subdirs: subfoldersVal, 
            sort: sortVal 
        });
        label.textContent = `📁 ${res.dir} (${res.total} images)`;
      } catch (e) {
        label.textContent = `⚠️ Error loading folder`;
      }
    };

    btnRescan.addEventListener('click', () => syncDataAndUI());

    // 监听所有相关参数的变化，立即刷新 UI
    const sourceWidget = node.widgets.find(w => w.name === 'source');
    if (sourceWidget) {
      const origCallback = sourceWidget.callback;
      sourceWidget.callback = (value) => {
        if (origCallback) origCallback(value);
        syncDataAndUI();
      };
    }

    // 监听 subfolders 的开关
    const subfoldersWidget = node.widgets.find(w => w.name === 'include_subfolders');
    if (subfoldersWidget) {
        const origCallback = subfoldersWidget.callback;
        subfoldersWidget.callback = (value) => {
            if (origCallback) origCallback(value);
            syncDataAndUI();
        };
    }

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      const rConf = onConfigure ? onConfigure.apply(this, arguments) : undefined;
      setTimeout(syncDataAndUI, 100);
      return rConf;
    };

    setTimeout(syncDataAndUI, 100);
    return r;
  };
}