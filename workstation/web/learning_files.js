(() => {
  'use strict';
  const extensions = ['py', 'js', 'cjs', 'mjs', 'ts', 'tsx', 'jsx', 'css', 'html'];
  const pageSize = 60;

  // This is an outline of common one-line declarations, not a language parser.
  function declaration(line, ext) {
    if (ext === 'py') return line.match(/^\s*(?:async\s+)?(?:def|class)\s+([^\s(:\[]+)/u)?.[1];
    if (['css', 'html'].includes(ext)) return;
    const prefix = line.trimStart().replace(/^(?:export\s+(?:default\s+)?)?/, '');
    const named = prefix.match(/^(?:async\s+)?(?:function\s*\*?\s*|class\s+|interface\s+)([\w$]+)/);
    const arrow = prefix.match(/^(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/);
    return (named || arrow)?.[1];
  }

  function mount(host) {
    if (!host || host.querySelector('.learning-local-reader')) return;
    const view = document.createElement('article');
    view.className = 'learning-article learning-local-reader';
    view.innerHTML = `
      <h2>阅读本地源码</h2>
      <p>选择项目里的一个或多个源码文件，在本窗口阅读。</p>
      <label>打开文件 <input type="file" multiple data-field="picker"></label>
      <p class="learning-meta" role="status" data-field="message"></p>
      <div class="learning-code-tools" data-field="fileTools" hidden>
        <label>当前文件 <select data-field="files"></select></label></div>
      <section data-field="reader" hidden>
        <div class="learning-code-tools"><label>跳到定义 <select data-field="outline"></select></label>
          <label>查找 <input type="search" placeholder="文件内文字" data-field="query"></label>
          <button type="button" class="button compact" data-field="prevHit">上一处</button>
          <button type="button" class="button compact" data-field="nextHit">下一处</button>
          <span class="learning-meta" role="status" data-field="hits"></span>
          <label>跳至行 <input type="number" min="1" step="1" data-field="line"></label></div>
        <div class="learning-local-code" role="region" tabindex="0" aria-label="本地源码"></div>
        <div class="learning-code-page"><button type="button" class="button compact" data-field="prevPage">上一段</button>
          <span data-field="range"></span><button type="button" class="button compact" data-field="nextPage">下一段</button></div>
      </section>`;
    host.replaceChildren(view);
    const ui = Object.fromEntries(Array.from(view.querySelectorAll('[data-field]'), el => [el.dataset.field, el]));
    const code = view.querySelector('.learning-local-code');
    let files = [], lines = [], matches = [], active = 0, readVersion = 0;
    ui.picker.accept = extensions.map(ext => '.' + ext).join(',');

    function go(index) {
      if (!Number.isFinite(index) || !lines.length) return;
      active = Math.max(0, Math.min(lines.length - 1, Math.trunc(index)));
      const start = active - active % pageSize;
      const end = Math.min(start + pageSize, lines.length);
      const rows = document.createDocumentFragment();
      let activeRow;
      for (let i = start; i < end; i++) {
        const row = document.createElement('div');
        row.className = 'learning-line';
        const number = document.createElement('span');
        number.setAttribute('aria-hidden', 'true');
        number.textContent = String(i + 1);
        const content = document.createElement('code');
        content.textContent = lines[i] || ' ';
        row.append(number, content);
        if (i === active) {
          row.setAttribute('aria-current', 'location');
          activeRow = row;
        }
        rows.append(row);
      }
      code.replaceChildren(rows);
      const offset = activeRow.getBoundingClientRect().top - code.getBoundingClientRect().top;
      if (offset < 0 || offset + activeRow.offsetHeight > code.clientHeight) {
        code.scrollTop += offset - code.clientHeight / 3;
      }
      ui.line.value = String(active + 1);
      ui.range.textContent = `${start + 1}–${end} / ${lines.length} 行`;
      ui.prevPage.disabled = start === 0;
      ui.nextPage.disabled = end === lines.length;
      const rank = matches.indexOf(active);
      ui.hits.textContent = ui.query.value ? (rank < 0 ? `${matches.length} 个匹配行` : `${rank + 1} / ${matches.length} 个匹配行`) : '';
    }

    function find() {
      const q = ui.query.value.toLowerCase();
      matches = [];
      if (q) lines.forEach((line, i) => { if (line.toLowerCase().includes(q)) matches.push(i); });
      ui.prevHit.disabled = ui.nextHit.disabled = !matches.length;
      go(matches.length ? matches[0] : active);
    }

    async function open(file) {
      const version = ++readVersion;
      ui.reader.hidden = true;
      ui.message.textContent = '正在打开 ' + file.name;
      try {
        const text = await file.text();
        if (version !== readVersion || !host.isConnected) return;
        lines = text.split(/\r\n|\r|\n/);
        if (lines.length > 1 && !lines.at(-1)) lines.pop();
        const ext = file.name.split('.').at(-1).toLowerCase();
        const definitions = document.createDocumentFragment();
        for (let i = 0; i < lines.length; i++) {
          const name = declaration(lines[i], ext);
          if (name) definitions.append(new Option(name + ' · ' + (i + 1), String(i)));
        }
        const hasOutline = definitions.childElementCount > 0;
        ui.outline.replaceChildren(new Option(hasOutline ? '选择函数或类' : '未识别到定义', ''), definitions);
        ui.outline.disabled = !hasOutline;
        ui.query.value = '';
        active = 0;
        ui.line.max = String(lines.length);
        ui.reader.hidden = false;
        ui.message.textContent = file.name + ' · ' + lines.length + ' 行';
        find();
      } catch {
        if (version === readVersion) ui.message.textContent = file.name + ' 读取失败，请重新选择文件。';
      }
    }

    ui.picker.addEventListener('change', () => {
      if (!ui.picker.files.length) return;
      ++readVersion;
      files = Array.from(ui.picker.files).filter(file => extensions.includes(file.name.split('.').at(-1).toLowerCase()));
      ui.files.replaceChildren(...files.map((file, i) => new Option(file.name, String(i))));
      ui.fileTools.hidden = files.length < 2;
      ui.picker.value = '';
      if (files.length) open(files[0]);
      else {
        ui.reader.hidden = true;
        ui.message.textContent = '请选择源码文件（' + extensions.join('、') + '）。';
      }
    });
    ui.files.addEventListener('change', () => open(files[Number(ui.files.value)]));
    ui.outline.addEventListener('change', () => { if (ui.outline.value) go(Number(ui.outline.value)); });
    ui.line.addEventListener('change', () => go(ui.line.valueAsNumber - 1));
    ui.line.addEventListener('keydown', e => { if (e.key === 'Enter') go(ui.line.valueAsNumber - 1); });
    ui.query.addEventListener('input', find);
    ui.prevHit.onclick = () => go(matches.findLast(index => index < active) ?? matches.at(-1));
    ui.nextHit.onclick = () => go(matches.find(index => index > active) ?? matches[0]);
    ui.query.addEventListener('keydown', e => { if (e.key === 'Enter') (e.shiftKey ? ui.prevHit : ui.nextHit).click(); });
    ui.prevPage.onclick = () => go(active - active % pageSize - pageSize);
    ui.nextPage.onclick = () => go(active - active % pageSize + pageSize);
  }

  window.LearningFiles = {mount};
})();
