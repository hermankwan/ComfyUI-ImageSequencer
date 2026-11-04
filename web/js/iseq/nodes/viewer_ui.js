import { app } from '/scripts/app.js';
import { thumbUrl } from '../core/api.js';

export function registerViewer(nodeType, nodeData) {
  const onNodeCreated = nodeType.prototype.onNodeCreated;
  nodeType.prototype.onNodeCreated = function () {
    const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
    const node = this;
    let currentIndex = 0;
    let files = [];
    let userLocked = false; // 用户手动切换锁

    if (!document.getElementById('iseq-viewer-style')) {
      const style = document.createElement('style');
      style.id = 'iseq-viewer-style';
      style.textContent = `
        .iseq-v-panel { display: flex; flex-direction: column; background: #111; border-radius: 4px; overflow: hidden; position: relative; }
        .iseq-v-main { position: relative; height: 240px; width: 100%; display: flex; align-items: center; justify-content: center; }
        .iseq-v-img { max-width: 100%; max-height: 100%; object-fit: contain; }
        .iseq-v-arrow { position: absolute; top: 50%; transform: translateY(-50%); background: rgba(0,0,0,0.5); color: white; border: none; width: 30px; height: 60px; font-size: 20px; cursor: pointer; opacity: 0; transition: opacity 0.2s; display: flex; align-items: center; justify-content: center; }
        .iseq-v-main:hover .iseq-v-arrow { opacity: 1; }
        .iseq-v-arrow:hover { background: rgba(0,0,0,0.8); }
        .iseq-v-prev { left: 0; border-radius: 0 4px 4px 0; }
        .iseq-v-next { right: 0; border-radius: 4px 0 0 4px; }
        .iseq-v-film { height: 48px; background: #1a1a1a; display: flex; overflow-x: auto; gap: 4px; padding: 4px; }
        .iseq-v-film::-webkit-scrollbar { height: 4px; }
        .iseq-v-film::-webkit-scrollbar-thumb { background: #444; border-radius: 2px; }
        .iseq-v-thumb { height: 100%; width: 44px; object-fit: cover; flex-shrink: 0; cursor: pointer; opacity: 0.5; border: 1px solid transparent; transition: all 0.2s; }
        .iseq-v-thumb:hover { opacity: 0.8; }
        .iseq-v-thumb.active { opacity: 1; border-color: #4a90d9; }
      `;
      document.head.appendChild(style);
    }

    const container = document.createElement('div');
    container.className = 'iseq-v-panel';

    const mainArea = document.createElement('div');
    mainArea.className = 'iseq-v-main';
    
    const img = document.createElement('img');
    img.className = 'iseq-v-img';
    img.src = "https://via.placeholder.com/400x240/222222/666666?text=Image+Preview";

    const btnPrev = document.createElement('button');
    btnPrev.className = 'iseq-v-arrow iseq-v-prev';
    btnPrev.innerHTML = '◀';
    btnPrev.addEventListener('click', () => { 
        if (currentIndex > 0) { 
            currentIndex--; 
            userLocked = true; // 锁住
            renderThumbs(); 
        } 
    });

    const btnNext = document.createElement('button');
    btnNext.className = 'iseq-v-arrow iseq-v-next';
    btnNext.innerHTML = '▶';
    btnNext.addEventListener('click', () => { 
        if (currentIndex < files.length - 1) { 
            currentIndex++; 
            userLocked = true; // 锁住
            renderThumbs(); 
        } 
    });

    mainArea.append(img, btnPrev, btnNext);

    const filmstrip = document.createElement('div');
    filmstrip.className = 'iseq-v-film';

    container.append(mainArea, filmstrip);

    const widget = node.addDOMWidget('viewer_panel', 'viewer_panel', container, {
      getValue() { return ''; },
      setValue() { /* noop */ }
    });
    if (widget) {
      widget.computeSize = (width) => [width, 310];
    }

    const renderThumbs = () => {
        if (files.length === 0) return;
        const currentPath = files[currentIndex];
        img.src = thumbUrl(currentPath, 768);

        filmstrip.innerHTML = '';
        files.forEach((path, i) => {
            const thumb = document.createElement('img');
            thumb.className = 'iseq-v-thumb' + (i === currentIndex ? ' active' : '');
            thumb.src = thumbUrl(path, 48);
            thumb.addEventListener('click', () => {
                currentIndex = i;
                userLocked = true; // 锁住
                renderThumbs();
            });
            filmstrip.appendChild(thumb);
        });

        if (filmstrip.children[currentIndex] && filmstrip.children[currentIndex].scrollIntoView) {
            filmstrip.children[currentIndex].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        }
    };

    // 监听 Queuer 广播的新数据，只有发起新一轮才解锁
    setInterval(() => {
        const data = app.iseqSharedData;
        if (data && data.files && data.files.length > 0) {
            // 如果队列变了，强制解锁并更新
            if (files.length !== data.files.length) {
                files = data.files;
                currentIndex = data.current_index || 0;
                userLocked = false;
                renderThumbs();
            } else if (!userLocked && data.current_index !== currentIndex) {
                // 只有没被锁住时，才自动跟随进度
                currentIndex = data.current_index || 0;
                renderThumbs();
            }
        }
    }, 500);

    return r;
  };
}