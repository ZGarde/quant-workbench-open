function excerpt(lines, [start, column, end, endColumn]) {
  if (start === end) return lines[start - 1].slice(column, endColumn);
  return [lines[start - 1].slice(column), ...lines.slice(start, end - 1), lines[end - 1].slice(0, endColumn)].join('\n');
}

async function readStatementIndex(file, content) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const fileId = encodeURIComponent(file.id);
  const response = await fetch('/api/workbench/learning/statements/' + fileId, {cache:'no-store'});
  const index = response.ok ? await response.json() : null;
  if (index?.display_hash !== hash || !Array.isArray(index.rows) || !index.rows.length) {
    throw Error('这份源码的内容已变化，当前没有匹配的逐句索引。');
  }
  return index.rows;
}

export function mountStatements(host, {file, data, lines, steps = [], onLine, initialLine}) {
  if (!host || !/\.(py|js|cjs)$/.test(file.path)) return;
  host.innerHTML = `<details class="learning-statement-reader"><summary>逐句顺读整份文件</summary>
    <p>按源码书写顺序读声明、条件和函数调用。函数真正执行的时刻取决于谁调用它。</p>
    <div data-sr-status role="status"></div>
    <div data-sr-body hidden>
      <div class="learning-code-tools"><button type="button" class="button compact" data-sr-first>从文件第一句读</button>
        <button type="button" class="button compact" data-sr-prev>上一句</button>
        <span class="learning-meta" data-sr-position></span>
        <button type="button" class="button compact" data-sr-next>下一句</button></div>
      <div class="learning-guide-line"><pre><code data-sr-code></code></pre></div>
      <p data-sr-meaning aria-live="polite"></p>
      <dl class="learning-guide-notes" data-sr-design hidden><dt>所在段落的设计思路</dt><dd></dd></dl>
    </div></details>`;
  const control = name => host.querySelector('[data-sr-' + name + ']');
  const reader = host.firstElementChild;
  const design = control('design');
  let rows;
  let position = 0;
  let loading = false;
  let syncingSource = false;
  let activeLine = initialLine;

  function draw() {
    const row = rows[position];
    const [start, , end, , meaning] = row;
    const range = start === end ? start : start + '–' + end;
    control('position').textContent = '第 ' + (position + 1) + ' / ' + rows.length + ' 句 · 第 ' + range + ' 行';
    control('meaning').textContent = meaning;
    control('code').textContent = excerpt(lines, row);
    const section = steps.find(step => step.why && start >= step.line && end <= step.end);
    design.hidden = !section;
    design.querySelector('dd').textContent = section?.why || '';
    control('first').disabled = control('prev').disabled = position === 0;
    control('next').disabled = position === rows.length - 1;
  }

  host.selectSourceLine = line => {
    activeLine = line;
    if (!rows || syncingSource || !reader.open) return;
    // When statements share a line, start with the first. Next visits each statement.
    let index = rows.findIndex(([start]) => start === line);
    if (index < 0) index = rows.findLastIndex(([start, , end]) => start < line && end >= line);
    if (index < 0) index = rows.findIndex(([start]) => start > line);
    position = index < 0 ? rows.length - 1 : index;
    draw();
  };

  function move(index) {
    position = index;
    draw();
    syncingSource = true;
    try {
      onLine(rows[position][0]);
    } finally {
      syncingSource = false;
    }
  }

  control('first').onclick = () => move(0);
  control('prev').onclick = () => move(position - 1);
  control('next').onclick = () => move(position + 1);
  reader.ontoggle = async () => {
    if (!reader.open || loading) return;
    if (!rows) {
      loading = true;
      control('status').textContent = '正在对照当前源码…';
      try {
        rows = await readStatementIndex(file, data.content);
        if (!host.isConnected) return;
        control('status').textContent = '';
        control('body').hidden = false;
      } catch (error) {
        if (host.isConnected) control('status').textContent = error.message;
        return;
      } finally {
        loading = false;
      }
    }
    host.selectSourceLine(activeLine);
  };
}

