export function setupLibrary({ dataset, mode, request, onSelection }) {
  const el = id => document.getElementById(id);
  const picker = el('library-dataset');
  const install = el('library-install');
  const select = el('library-select');
  const remove = el('library-remove');
  const error = el('library-error');
  let items = [];
  let refreshing;
  let mutating = false;

  const item = id => items.find(entry => entry.id === id);
  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  function render() {
    const current = item(picker.value);
    el('library-info').hidden = !current;
    if (!current) return;
    const downloading = current.status === 'downloading';
    el('library-description').textContent = current.description;
    el('library-state').textContent = downloading ? '下载中…'
      : current.ready ? '已下载' + (current.cases ? ' · ' + current.cases + ' 段会话' : '')
        : current.status === 'error' ? '下载失败' : '未下载';
    el('library-source').href = current.source;
    install.hidden = current.ready;
    install.disabled = mutating || downloading;
    remove.disabled = mutating || downloading || !current.ready;
    select.disabled = mutating || downloading || !current.ready;
  }

  async function refresh() {
    clearTimeout(refreshing);
    try {
      const result = await request('/api/datasets');
      const chosen = picker.value;
      const selected = dataset.value;
      items = result.items;
      picker.replaceChildren(...items.map(row => new Option(row.label + (row.ready ? ' · 已下载' : ''), row.id)));
      if (item(chosen)) picker.value = chosen;
      const existing = new Map([...dataset.querySelectorAll('[data-managed]')].map(option => [option.value, option]));
      for (const row of items) {
        if (!row.ready) existing.get(row.id)?.remove();
        else if (row.id !== 'timlmembench' && !existing.has(row.id)) {
          const option = new Option(row.label, row.id);
          option.dataset.managed = 'true';
          option.disabled = mode.value !== 'web';
          dataset.add(option);
        }
      }
      el('replay-launch').value = result.replayCommand;
      if (selected !== dataset.value) onSelection();
      render();
      showError(item(picker.value)?.error ?? '');
      if (items.some(row => row.status === 'downloading')) refreshing = setTimeout(refresh, 900);
    } catch (failure) {
      showError(failure.message);
      if (items.some(row => row.status === 'downloading')) refreshing = setTimeout(refresh, 1800);
    }
  }

  async function mutate(method) {
    mutating = true;
    render();
    showError('');
    try {
      await request('/api/datasets/' + picker.value, { method });
      await refresh();
    } catch (failure) {
      showError(failure.message);
    } finally {
      mutating = false;
      render();
    }
  }
  picker.addEventListener('change', () => {
    render();
    showError(item(picker.value)?.error ?? '');
  });
  install.addEventListener('click', () => mutate('POST'));
  remove.addEventListener('click', () => {
    if (window.confirm('删除本地下载的 ' + item(picker.value).label + '？')) void mutate('DELETE');
  });
  select.addEventListener('click', () => {
    if (picker.value !== 'timlmembench') {
      mode.value = 'web';
      dataset.querySelector('[value="' + picker.value + '"]').disabled = false;
    }
    dataset.value = picker.value;
    onSelection();
    if (item(picker.value).exactReplay) el('replay-launch').focus();
    else dataset.focus();
  });
  el('dataset-library').addEventListener('toggle', () => {
    if (el('dataset-library').open) void refresh();
  });
  el('copy-replay').addEventListener('click', async () => {
    const input = el('replay-launch');
    input.select();
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(input.value);
      el('copy-replay').textContent = '已复制';
      setTimeout(() => { el('copy-replay').textContent = '复制命令'; }, 1200);
    } catch {
      input.select();
    }
  });
  void refresh();
  return { item };
}
