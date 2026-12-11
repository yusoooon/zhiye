(() => {
  const worker = new Worker(new URL('worker.js', document.currentScript.src));
  const pending = new Map();
  let serial = 0;
  let failure = '';
  worker.onmessage = ({data}) => {
    const item = pending.get(data.id);
    if (!item) return;
    pending.delete(data.id);
    if (data.error || data.response.status >= 400) {
      item.reject(Error(data.error || data.response.data.error || '请求失败'));
    } else {
      item.resolve(data.response.data);
    }
  };
  worker.onerror = () => {
    failure = '学习引擎未能启动。请使用新版浏览器，刷新后重试。';
    for (const item of pending.values()) item.reject(Error(failure));
    pending.clear();
  };
  window.courseBrowserRequest = (path, body) => new Promise((resolve, reject) => {
    if (failure) return reject(Error(failure));
    const id = ++serial;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, path, body });
  });
})();
