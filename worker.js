// Only public runtime files are requested from the mirror. Course and session data stay on site.
const packageURL = 'https://cdn.npmmirror.com/packages/pyodide/0.27.7/pyodide-0.27.7.tgz';
const packageIntegrity = 'sha512-RUSVJlhQdfWfgO9hVHCiXoG+nVZQRS5D9FzgpLJ/VcgGBLSAKoPL8kTiOikxbHQm1kRISeWUBdulEgO26qpSRA==';
const runtimeTypes = new Map([
  ['pyodide.asm.js', 'text/javascript'],
  ['pyodide.asm.wasm', 'application/wasm'],
  ['python_stdlib.zip', 'application/zip'],
  ['pyodide-lock.json', 'application/json']
]);

async function fetchRuntimeFiles() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(packageURL, {
      integrity: packageIntegrity, credentials: 'omit', referrerPolicy: 'no-referrer',
      cache: 'force-cache', signal: controller.signal
    });
    if (!response.ok) throw Error('运行库镜像暂时不可用');
    const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
    const tar = new Uint8Array(await new Response(stream).arrayBuffer());
    const decoder = new TextDecoder();
    const files = new Map();
    for (let offset = 0; offset + 512 <= tar.length;) {
      if (tar[offset] === 0) break;
      const name = decoder.decode(tar.subarray(offset, offset + 100)).split('\0')[0];
      const sizeField = decoder.decode(tar.subarray(offset + 124, offset + 136));
      const size = Number.parseInt(sizeField, 8);
      offset += 512;
      if (!Number.isSafeInteger(size) || size < 0 || offset + size > tar.length) {
        throw Error('运行库归档损坏');
      }
      const filename = name.slice('package/'.length);
      if (name.startsWith('package/') && runtimeTypes.has(filename)) {
        files.set(filename, new Blob([tar.subarray(offset, offset + size)], { type: runtimeTypes.get(filename) }));
      }
      offset += Math.ceil(size / 512) * 512;
    }
    if (files.size !== runtimeTypes.size) throw Error('运行库文件缺失');
    return files;
  } finally {
    clearTimeout(timeout);
  }
}

self.loadMirroredRuntime = async function (root) {
  let files;
  try {
    files = await fetchRuntimeFiles();
    const scriptURL = URL.createObjectURL(files.get('pyodide.asm.js'));
    try {
      importScripts(scriptURL);
    } finally {
      URL.revokeObjectURL(scriptURL);
    }
  } catch {
    return loadPyodide({ indexURL: root });
  }

  // Pyodide fetches additional runtime files by absolute URL during initialization.
  const mirror = new Map([...files].map(([name, file]) => [root + name, file]));
  const originalFetch = self.fetch;
  self.fetch = (input, options) => {
    const file = mirror.get(input instanceof Request ? input.url : String(input));
    return file ? Promise.resolve(new Response(file)) : originalFetch.call(self, input, options);
  };
  try {
    return await loadPyodide({ indexURL: root });
  } finally {
    self.fetch = originalFetch;
  }
};

importScripts('./runtime/pyodide.js');

function syncRecords(fs, populate) {
  return new Promise((resolve, reject) => {
    fs.syncfs(populate, (err) => err ? reject(err) : resolve());
  });
}
async function loadCourse() {
  const root = new URL('./runtime/', self.location.href).href;
  const [runtime, archive] = await Promise.all([
    self.loadMirroredRuntime ? self.loadMirroredRuntime(root) : loadPyodide({ indexURL: root }),
    fetch('./course.zip').then(response => {
      if (!response.ok) throw Error('课件下载失败，请刷新重试。');
      return response.arrayBuffer();
    })
  ]);
  runtime.unpackArchive(archive, 'zip', { extractDir: '/course' });
  const fs = runtime.FS;
  fs.mkdirTree('/study-records');
  fs.mount(fs.filesystems.IDBFS, {}, '/study-records');
  await syncRecords(fs, true);
  runtime.runPython(fs.readFile('/course/bridge.py', { encoding: 'utf8' }));
  return { execute: runtime.globals.get('course_request'), fs };
}
const ready = loadCourse();
let queue = Promise.resolve();
self.onmessage = ({ data: { id, path, body } }) => {
  queue = queue.then(async () => {
    try {
      const { execute, fs } = await ready;
      const response = JSON.parse(execute(path, body === undefined ? '' : JSON.stringify(body)));
      if (body !== undefined && response.status < 400) await syncRecords(fs, false);
      self.postMessage({ id, response });
    } catch (err) {
      console.error(err);
      self.postMessage({ id, error: '课程加载或运行失败。请刷新页面，并允许此站点保存学习记录。' });
    }
  });
};
