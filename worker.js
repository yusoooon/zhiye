importScripts('./runtime/pyodide.js');

function syncRecords(fs, populate) {
  return new Promise((resolve, reject) => {
    fs.syncfs(populate, (err) => err ? reject(err) : resolve());
  });
}
async function loadCourse() {
  const root = new URL('./runtime/', self.location.href).href;
  const runtime = await loadPyodide({ indexURL: root });
  const archive = await fetch('./course.zip');
  if (!archive.ok) throw Error('课件下载失败，请刷新重试。');
  runtime.unpackArchive(await archive.arrayBuffer(), 'zip', { extractDir: '/course' });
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
