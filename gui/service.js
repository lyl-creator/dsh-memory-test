const get = id => document.getElementById(id);
const label = item => item.source + ' · ' + (item.version || '版本待检测');

function renderInstallations({ items, choice, selectedId, preferred, missing }) {
  const menu = get('harness-choice');
  const automatic = items.find(item => item.id === preferred);
  const current = items.find(item => item.id === selectedId);
  menu.replaceChildren(new Option(automatic ? '自动 · ' + label(automatic) : '自动 · 未找到安装', 'auto'));
  if (choice !== 'auto' && !current) menu.add(new Option('原安装已失效，请重新选择', choice));
  const group = document.createElement('optgroup');
  group.label = '固定使用所选安装';
  const list = get('installation-list');
  list.replaceChildren();
  for (const item of items) {
    const title = label(item);
    const duplicate = items.filter(other => label(other) === title).length > 1;
    const option = new Option(duplicate ? title + ' · ' + item.path : title, item.id);
    option.title = item.path;
    group.append(option);
    const row = document.createElement('div');
    const active = item === current;
    row.classList.toggle('selected', active);
    const heading = document.createElement('strong');
    heading.textContent = title + (active ? choice === 'auto' ? '　自动选用' : '　已选用' : '');
    const path = document.createElement('p');
    path.className = 'hint';
    path.textContent = item.path;
    row.append(heading, path);
    list.append(row);
  }
  if (items.length) menu.append(group);
  menu.value = choice;
  menu.title = current?.path || missing;
  get('installation-help').textContent = missing || '在运行设置中选择版本。自动模式优先使用指定的环境变量，其次是官网桌面版、PATH 和项目本地版。';
  const command = get('replay-launch');
  command.dataset.launcher = current ? "& '" + current.path.replaceAll("'", "''") + "'" : 'dsh';
  if (command.dataset.command) command.value = command.dataset.command.replace(/^dsh\b/, () => command.dataset.launcher);
}

export function setupService(request, onChange) {
  let info = {};
  let timer;
  let pending;
  let sequence = 0;
  let openMessage = '';
  let running = false;
  let rendered;
  const menu = get('harness-choice');
  const connected = () => info.state === 'ready';
  const selected = () => info.installations?.items.find(item => item.id === info.installations.selectedId);
  function draw() {
    const { state, busy, error, installations, plugins } = info;
    const idle = ['stopped', 'failed'].includes(state);
    const locked = pending || busy || running;
    const signature = JSON.stringify(installations);
    if (installations && signature !== rendered) {
      renderInstallations(installations);
      rendered = signature;
    }
    if (installations) menu.value = installations.choice;
    menu.disabled = !idle || locked || !installations?.items.length;
    get('scan-harness').disabled = !idle || locked;
    get('scan-harness').textContent = pending === 'refresh' ? '检测中…' : '重新检测';
    get('plugin-check').hidden = !idle;
    get('plugin-check').disabled = !idle || locked || !selected();
    get('plugin-state').textContent = state === 'checking' ? '正在检查 Web 插件…'
      : plugins?.warning ? '有插件不兼容或加载时被跳过，请在 Harness 中核对。'
      : plugins?.checked ? 'Harness 未报告插件兼容性问题' : error || '启动时检查插件兼容性';
    const input = get('webUrl');
    input.disabled = !idle;
    get('service-start').disabled = !idle || locked || !selected();
    get('service-open').disabled = !connected() || Boolean(pending);
    get('service-open').textContent = pending === 'open' ? '打开中…' : '打开 DSH ↗';
    get('service-stop').disabled = !['starting','checking','ready'].includes(state) || locked;
    get('service-stop').textContent = ['starting','checking'].includes(state) ? '取消' : '停止';
    get('service-state').dataset.state = state;
    get('service-state').textContent = {
      checking: '检查中', starting: '正在启动…', ready: '已连接', stopping: '正在停止…', stopped: '未启动', failed: '已中断',
    }[state] || '检查中';
    get('service-tip').textContent = error || openMessage || installations?.missing || (connected()
      ? '点击“打开 DSH”在默认浏览器中核对模型和插件。关闭评测程序会停止此服务。'
      : state === 'starting' ? '正在启动本机 Harness…'
      : '模型、账号和插件均在 Harness 中设置。');
    get('manual').hidden = !idle;
  }
  async function sync(action, id) {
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
      const options = action ? { method: 'POST' } : {};
      if (action === 'select') Object.assign(options, {
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
      });
      const result = await request('/api/harness' + (action ? '/' + action : ''), options);
      if (requestId !== sequence) return;
      const changed = info.state !== result.state || JSON.stringify(result.installations) !== rendered;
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
        timer = setTimeout(sync, ['starting','stopping','checking'].includes(info.state) ? 450 : 4000);
      }
    }
  }
  for (const action of ['start','stop','open']) get('service-' + action).onclick = () => sync(action);
  menu.onchange = () => sync('select', menu.value);
  get('scan-harness').onclick = () => sync('refresh');
  get('plugin-check').onclick = () => sync('check');
  get('harness-details').onclick = () => get('open-setup').click();
  get('open-setup').onclick = async () => {
    get('setup').showModal();
    const status = get('tool-state');
    status.textContent = '正在检查本机环境…';
    try {
      const tools = await request('/api/environment');
      if (tools.portable) {
        status.textContent = 'Windows 便携版 · Bun ' + tools.engine + ' · ' + tools.python;
        get('commands').textContent = '评测工具无需 Node.js。请在 Harness 中管理账号、模型和插件。兼容性检查依据所选 Web 配置的启动诊断，不能确认插件已启用或正常写入记忆。';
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
  return { connected, selected, state: () => info.state, update(active) { running = active; draw(); } };
}
