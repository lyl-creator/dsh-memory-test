const get = id => document.getElementById(id);

export function setupService(request, onChange) {
  let info = {};
  let timer;
  let pending;
  let sequence = 0;
  let openMessage = '';
  let running = false;
  const connected = () => info.state === 'ready';
  function draw() {
    const { state, busy, error } = info;
    const idle = ['stopped', 'failed'].includes(state);
    const locked = pending || busy || running;
    const input = get('webUrl');
    const web = get('mode').value === 'web';
    get('service-box').hidden = !web && (idle || !state);
    input.disabled = !web || !idle;
    get('service-start').disabled = !idle || locked;
    get('service-open').disabled = !connected() || Boolean(pending);
    get('service-open').textContent = pending === 'open' ? '打开中…' : '打开 DSH ↗';
    get('service-stop').disabled = !['starting','ready'].includes(state) || locked;
    get('service-stop').textContent = state === 'starting' ? '取消' : '停止';
    get('service-state').dataset.state = state;
    get('service-state').textContent = {
      starting: '正在启动…', ready: '已连接', stopping: '正在停止…', stopped: '未启动', failed: '已中断',
    }[state] || '检查中';
    get('service-tip').textContent = error || openMessage || (connected()
      ? '点击“打开 DSH”在默认浏览器中核对模型和插件。关闭评测程序会停止此服务。'
      : info.portable ? (state === 'starting' ? '正在启动本机外部 Harness…' : '启动已安装的外部 Harness，或手动连接本机服务。')
      : state === 'starting' ? '首次启动可能需要下载，请稍候。'
      : '优先使用本机版本，缺少时由 npm 下载兼容版本。');
    get('manual').hidden = !idle;
  }
  async function sync(action) {
    // A background status poll must not swallow a click or replace its result.
    if (pending) return;
    clearTimeout(timer);
    const requestId = ++sequence;
    pending = action;
    if (action) {
      openMessage = '';
      draw();
    }
    try {
      const result = await request('/api/harness' + (action ? '/' + action : ''), action ? { method: 'POST' } : {});
      if (requestId !== sequence) return;
      const changed = info.state !== result.state;
      if (changed) openMessage = '';
      if (action === 'open') openMessage = '已请求默认浏览器打开 DeepSeek Harness，请在浏览器中核对模型和插件。';
      info = result;
      if (changed && (connected() || info.state === 'starting')) get('webUrl').value = '';
      if (changed) onChange();
    } catch (error) {
      if (requestId !== sequence) return;
      if (action === 'open') openMessage = error.message;
      else info.error = error.message;
    } finally {
      if (requestId === sequence) {
        pending = undefined;
        draw();
        clearTimeout(timer);
        timer = setTimeout(sync, ['starting','stopping'].includes(info.state) ? 450 : 4000);
      }
    }
  }
  for (const action of ['start','stop','open']) get('service-' + action).onclick = () => sync(action);
  get('open-setup').onclick = async () => {
    get('setup').showModal();
    const status = get('tool-state');
    status.textContent = '正在检查本机环境…';
    try {
      const tools = await request('/api/environment');
      if (tools.portable) {
        status.textContent = 'Windows 便携版 · Bun ' + tools.engine + ' · ' + tools.python;
        get('commands').textContent = (tools.harness ? '已检测到外部 DSH。' : '未检测到外部 DSH。可手动连接已经运行的 Harness Web，或将 dsh.exe / dsh.cmd 的目录加入 PATH 后重启。')
          + '评测工具无需 Node.js。离线演示无需账号或 Harness。使用过的目录可能包含登录信息，请勿转发。';
        return;
      }
      const html = await (await fetch('/setup.html')).text();
      const guide = new DOMParser().parseFromString(html, 'text/html').querySelector('main');
      get('commands').replaceChildren(guide);
      for (const pre of guide.querySelectorAll('pre')) {
        const button = document.createElement('button');
        button.className = 'secondary';
        button.textContent = '复制命令';
        button.onclick = async () => {
          try {
            await navigator.clipboard.writeText(pre.textContent);
            button.textContent = '已复制';
          } catch {
            window.getSelection().selectAllChildren(pre);
            button.textContent = '请按 Ctrl+C';
          }
        };
        pre.after(button);
      }
      status.textContent = ['Node ' + tools.version, ...['npm','npx','pnpm','Python'].map(name =>
        name + ((name === 'Python' ? tools.py || tools.python : tools[name]) ? ' ✓' : ' 未找到'))].join('　');
    } catch (error) { status.textContent = error.message; }
  };
  void sync();
  return { connected, update(active) { running = active; draw(); } };
}
