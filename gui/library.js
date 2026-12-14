export function setupLibrary({ dataset, request, onSelection, onRefresh }) {
  const el = id => document.getElementById(id);
  const family = el('library-family');
  const picker = el('library-dataset');
  const scale = el('dataset-scale');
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

  const group = row => row.family ?? row.label;
  function pickFamily(chosen) {
    const rows = items.filter(row => group(row) === family.value);
    picker.replaceChildren(...rows.map(row => new Option((row.scale ?? row.label)
      + (row.ready ? ' · 已下载' : row.status === 'downloading' ? ' · 下载中' : ''), row.id)));
    if (rows.some(row => row.id === chosen)) picker.value = chosen;
    el('library-scales').hidden = rows.length < 2;
    render();
    showError(item(picker.value)?.error ?? '');
  }

  function syncScale() {
    const current = item(dataset.value);
    el('scale-fields').hidden = !current?.family;
    if (!current?.family) return;
    scale.replaceChildren(...items.filter(row => row.family === current.family && row.ready)
      .map(row => new Option(row.scale, row.id)));
    scale.value = current.id;
  }

  function render() {
    const current = item(picker.value);
    el('library-info').hidden = !current;
    if (!current) return;
    const downloading = current.status === 'downloading';
    el('library-description').textContent = current.description;
    const lengths = current.lengths;
    const range = lengths?.length ? [...new Set([Math.min(...lengths), Math.max(...lengths)])]
      .map(n => n.toLocaleString()).join('–') : '';
    el('library-state').textContent = downloading ? '下载并整理对话中，可关闭此窗口…'
      : current.ready ? '已下载' + (current.cases ? ' · ' + current.cases + ' 段会话' : '')
        + (range ? ' · 每段 ' + range + ' 轮历史' : '')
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
      const families = [...new Set(items.map(group))];
      family.replaceChildren(...families.map(name => new Option(name, name)));
      if (item(chosen)) family.value = group(item(chosen));
      pickFamily(chosen);
      const previous = new Map([...dataset.querySelectorAll('[data-managed]')].map(opt => [opt.dataset.managed, opt.value]));
      dataset.querySelectorAll('[data-managed]').forEach(option => option.remove());
      for (const name of families) {
        const available = items.filter(row => row.ready && group(row) === name && row.id !== 'timlmembench');
        if (!available.length) continue;
        const current = available.find(row => row.id === previous.get(name)) ?? available[0];
        const option = new Option(name, current.id);
        option.dataset.managed = name;
        dataset.add(option);
        if (previous.get(name) === selected) dataset.value = current.id;
      }
      syncScale();
      const command = el('replay-launch');
      command.dataset.command = result.replayCommand;
      command.value = result.replayCommand.replace(/^dsh\b/, () => command.dataset.launcher || 'dsh');
      if (selected !== dataset.value) onSelection();
      render();
      onRefresh();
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
  family.addEventListener('change', () => pickFamily());
  scale.addEventListener('change', () => {
    dataset.selectedOptions[0].value = scale.value;
    onSelection();
  });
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
      const option = [...dataset.options].find(opt => opt.dataset.managed === family.value);
      option.disabled = false;
      option.value = picker.value;
      el('historyMode').value = 'recorded';
    }
    dataset.value = picker.value;
    onSelection();
    el('dataset-library').close();
    if (item(picker.value).switchReplay) scale.focus();
    else if (item(picker.value).exactReplay) el(el('service-start').disabled ? 'service-open' : 'service-start').focus();
    else dataset.focus();
  });
  el('more-scales').onclick = () => {
    family.value = group(item(dataset.value));
    pickFamily(dataset.value);
    el('open-library').click();
  };
  el('open-library').addEventListener('click', () => {
    el('dataset-library').showModal();
    void refresh();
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
  return { item, syncScale };
}
