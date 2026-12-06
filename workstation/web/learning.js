import {mountStatements} from './learning_statements.js';

import {notes} from './learning_notes.js';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[c]);
const get = id => document.getElementById(id);
const basename = path => path.split('/').pop();
const fileTypes = {py:'Python 程序', cjs:'桌面端 JavaScript 程序', js:'页面 JavaScript 程序', json:'JSON 配置', md:'Markdown 文档'};
const statusLabel = code => window.WorkbenchLabels?.status(code) || code || '未知';
const timestamp = value => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? String(value) : date.toLocaleString('sv-SE', {timeZone:'Asia/Hong_Kong'});
};
const perPage = 60;
let root, catalogRequest, sourceRequest, modules = [], catalogOrigin, selected, fileId;
let readingOrder = [], electives = [];
let source, currentLine = 1, tab = 'modules', taskRows = null, taskId, taskPage = 0, taskFailure = '', lastRead;
let moduleFilter = '', taskFilter = '', statusFilter = '';
let openedModuleLink;

async function lessonData(path, snapshot, signal) {
  const options = {signal, cache:'no-store', credentials:'same-origin'};
  let response = await fetch('/api/workbench/learning' + path, options);
  let origin = '当前工作区';
  if (response.status === 404) {
    response = await fetch('/workbench/learning_snapshot/' + snapshot + '.json', options);
    origin = '版本快照';
  }
  if (!response.ok) throw Error('读取失败（HTTP ' + response.status + '）');
  return {data:await response.json(), origin};
}

function panel() {
  return `<section id="learning-root" class="learning">
    <header class="learning-heading"><div><h1>代码学习</h1><p>按顺序追踪行情、策略信号、历史回测和模拟账户，或选择专题阅读。</p></div></header>
    <nav class="learning-tabs" aria-label="学习视图"><button data-l-tab="modules">学习顺序与源码</button><button data-l-tab="strategies">策略源码库</button><button data-l-tab="runs">运行记录</button><button data-l-tab="files">本地文件</button></nav>
    <div id="learning-modules" class="learning-layout">
      <aside class="learning-index"><h2>学习目录</h2><input id="learning-module-filter" type="search" aria-label="筛选模块与文件" placeholder="查找模块或文件名">
        <div id="learning-module-list"></div></aside>
      <article id="learning-lesson" class="learning-article"></article></div>
    <div id="learning-runs" hidden><div class="learning-run-tools">
      <input id="learning-task-filter" type="search" aria-label="搜索工作台任务" placeholder="搜索任务名称、类型或 ID">
      <select id="learning-status-filter" aria-label="筛选任务状态"><option value="">全部状态</option></select>
      <span id="learning-last-read" class="learning-meta"></span></div>
      <div id="learning-run-list" class="learning-layout"></div></div>
    <div id="learning-strategies" hidden></div><div id="learning-local-files" hidden></div></section>`;
}

function drawTabs() {
  root.querySelectorAll('.learning-tabs [data-l-tab]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.lTab === tab)));
  get('learning-modules').hidden = tab !== 'modules';
  get('learning-runs').hidden = tab !== 'runs';
  const strategies = get('learning-strategies');
  strategies.hidden = tab !== 'strategies';
  if (!strategies.hidden && !strategies.childElementCount) window.WorkbenchActions.mountLearningStrategySource(strategies, guidedFileId);
  const files = get('learning-local-files');
  files.hidden = tab !== 'files';
  if (!files.hidden && !files.childElementCount) window.LearningFiles.mount(files);
}

function guidedFileId(path) {
  if (typeof path !== 'string') return;
  const actual = '/' + path.replaceAll('\\', '/').toLowerCase();
  for (const module of modules) {
    for (const file of module.files) {
      const fullPath = file.path.startsWith('../') ? file.path.slice(3) : file.path.replace(/^\.\//, '');
      if (actual.endsWith('/' + fullPath.toLowerCase())) return file.id;
    }
  }
}

function drawIndex() {
  const q = moduleFilter.trim().toLowerCase();
  function group(title, items, numbered) {
    const rows = items.map((m, i) => {
      if (![m.title, m.summary, ...m.files.flatMap(f => [f.path, notes[f.id]?.title])].some(s => s?.toLowerCase().includes(q))) return '';
      const number = numbered ? `<span class="learning-step-number">${i+1}</span>` : '';
      return `<button data-l-module="${esc(m.id)}" aria-current="${selected === m.id}">${number}<span>${esc(m.title)}</span></button>`;
    }).join('');
    return rows ? `<div class="learning-index-group"><h3>${title}</h3>${rows}</div>` : '';
  }
  get('learning-module-list').innerHTML = (group('主线 · 按顺序学习', readingOrder, true)
    + group(readingOrder.length ? '选读专题' : '模块', electives, false))
    || '<p class="learning-meta">没有匹配的模块。</p>';
}

function moduleLinks(items) {
  return items.map(m => `<button class="learning-link" data-l-module="${esc(m.id)}">${esc(m.title)} ↗</button>`).join('');
}

function drawLesson(options = {}) {
  const m = modules.find(item => item.id === selected);
  if (!m) { get('learning-lesson').textContent = '目录中暂无模块。'; return; }
  const before = modules.filter(item => item.next.includes(m.id));
  const after = m.next.map(id => modules.find(item => item.id === id)).filter(Boolean);
  const file = m.files.find(f => f.id === fileId) || m.files[0];
  fileId = file?.id;
  const step = readingOrder.indexOf(m);
  const stepLabel = step >= 0 ? `主线 · 第 ${step+1} / ${readingOrder.length} 步` : (readingOrder.length ? '选读专题' : '模块设计');
  const previous = readingOrder[step-1], next = step >= 0 && readingOrder[step+1];
  const stepNav = step < 0 ? '' : `<nav class="learning-step-nav" aria-label="主线学习顺序">
    ${previous ? `<button class="button compact" data-l-module="${esc(previous.id)}" aria-label="上一步，${esc(previous.title)}">← 上一步</button>` : ''}
    ${next ? `<button class="button compact" data-l-module="${esc(next.id)}" aria-label="下一步，${esc(next.title)}">下一步 →</button>` : ''}</nav>`;
  get('learning-lesson').innerHTML = `<header><div class="learning-step-header"><small class="learning-meta">${stepLabel} · ${esc(catalogOrigin)}</small>${stepNav}</div>
    <h2>${esc(m.title)}</h2><p>${esc(m.summary)}</p></header>
    <div class="learning-flow"><div><h3>输入</h3><p>${esc(m.inputs)}</p></div><span aria-hidden="true">→</span>
      <div><h3>输出</h3><p>${esc(m.outputs)}</p></div></div>
    <div class="learning-connections">${before.length ? '<div>上游模块 '+moduleLinks(before)+'</div>' : ''}
      ${after.length ? '<div>下游模块 '+moduleLinks(after)+'</div>' : ''}</div>
    <section class="learning-source"><div class="learning-source-heading"><h3>源码阅读</h3>${m.id === 'backtest' || m.id === 'strategy' ? '<button class="learning-link" data-l-tab="strategies">查看策略源码库 ↗</button>' : ''}</div>
    ${m.id === 'workbench' ? '<p class="learning-workflow">打开软件时，桌面先检查后台服务，需要时再启动它。点击「运行回测」后，页面发送请求，后台检查参数、安排任务并保存结果。下面可以直接选文件阅读，无需启动回测。</p>' : ''}
    ${file ? `<select id="learning-file" aria-label="按用途选择源文件">
      ${m.files.map(f => `<option value="${esc(f.id)}" ${f.id === file.id ? 'selected' : ''}>${esc(notes[f.id]?.title || f.focus)} · ${esc(basename(f.path))}</option>`).join('')}</select>
      <p class="learning-focus" id="learning-focus"></p><div class="learning-source-path" id="learning-source-path"></div><div id="learning-reader"></div>` : '<p>此模块尚未登记源文件。</p>'}</section>
    ${m.exercise ? `<div class="learning-exercise"><h3>阅读练习</h3><p>${esc(m.exercise)}</p></div>` : ''}`;
  if (file) loadSource(file, options);
}

async function loadSource(file, options = {}) {
  sourceRequest?.abort();
  const req = sourceRequest = new AbortController();
  const reader = get('learning-reader');
  source = null;
  fileId = file.id;
  const note = notes[file.id];
  get('learning-focus').textContent = note?.purpose || file.focus || '';
  const type = fileTypes[file.path.split('.').pop()];
  get('learning-source-path').textContent = type ? type + ' · ' + file.path : file.path;
  reader.textContent = '正在读取源码…';
  try {
    const {data,origin} = await lessonData('/source/' + encodeURIComponent(file.id), encodeURIComponent(file.id), req.signal);
    if (!reader.isConnected || req !== sourceRequest) return;
    if (typeof data.content !== 'string') throw Error('此文件缺少源码正文。');
    const lines = data.content.split(/\r?\n/);
    if (lines.length > 1 && lines.at(-1) === '') lines.pop();
    const annotations = note?.steps || [];
    const steps = [];
    for (const [anchor, title, meaning, why, example, span = 1] of annotations) {
      const first = lines.findIndex(line => line.includes(anchor));
      if (first < 0 || lines.slice(first + 1).some(line => line.includes(anchor))) continue;
      steps.push({line:first + 1, end:Math.min(lines.length, first + span), title, meaning, why, example});
    }
    if (note?.order !== 'execution') steps.sort((a,b) => a.line - b.line);
    source = {lines, steps, focus:data.focus_line || 1, guideIndex:0};
    reader.innerHTML = `<section class="learning-guide" aria-label="按顺序阅读代码">
      <div class="learning-guide-heading"><h4>代码与思路</h4><small class="learning-meta" id="learning-guide-progress"></small></div>
      <label class="learning-step-select">${steps.length ? `<span>本文件讲解</span><select id="learning-guide-select" aria-label="选择本文件讲解">
        ${steps.map((s,i) => `<option value="${i}">${i+1}. ${esc(s.title)}</option>`).join('')}</select>` : ''}</label>
      ${steps.length < annotations.length ? '<p class="learning-meta">部分讲解与当前文件版本不匹配，只显示能核对原文的段落。</p>' : ''}
      <div id="learning-guide-detail" aria-live="polite"></div>
      <nav class="learning-guide-nav" aria-label="连续阅读"><button class="button compact" data-l-walk="-1"></button><button class="button primary compact" data-l-walk="1"></button></nav>
      </section><div id="learning-statements"></div>
      <div class="learning-source-evidence"><strong>完整源码</strong><span class="learning-meta" title="SHA-256 ${esc(data.sha256)}">${esc(origin)} · ${lines.length} 行 · SHA-256 ${esc(data.sha256?.slice(0,12))}${data.redacted ? ' · 已脱敏' : ''}</span></div>
      <div class="learning-code-tools"><button class="button compact" data-l-focus>阅读起点</button><label>跳至行 <input id="learning-line" type="number" min="1" max="${lines.length}" step="1"></label>
        <input id="learning-find" type="search" aria-label="源码中查找" placeholder="在此文件中查找">
        <button class="button compact" data-l-find>下一处</button></div>
      <span id="learning-find-status" class="learning-meta" role="status"></span>
      <div id="learning-code" role="region" tabindex="0" aria-label="源代码"></div>
      <div class="learning-code-page"><button class="button compact" data-l-lines="-1">上一段</button>
      <span id="learning-code-range"></span><button class="button compact" data-l-lines="1">下一段</button></div>`;
    showGuide(options.fromEnd ? steps.length - 1 : 0);
    mountStatements(get('learning-statements'), {file, data, lines, steps, onLine:goLine, initialLine:source.focus});
    get('learning-statements')?.selectSourceLine?.(currentLine);
    if (options.scroll) get('learning-guide-progress').closest('.learning-guide').scrollIntoView({block:'start'});
  } catch (err) {
    if (!req.signal.aborted && reader.isConnected) reader.textContent = err.message;
  }
}

function adjacentFile(direction) {
  const module = modules.find(m => m.id === selected);
  const index = module.files.findIndex(f => f.id === fileId);
  const file = module.files[index + direction];
  if (file) return {module, file};
  const moduleIndex = readingOrder.indexOf(module);
  const adjacent = moduleIndex >= 0 && readingOrder[moduleIndex + direction];
  if (adjacent?.files.length) return {module:adjacent, file:direction > 0 ? adjacent.files[0] : adjacent.files.at(-1)};
}

function showGuide(index) {
  if (!source) return;
  const {steps} = source;
  source.guideIndex = index;
  const step = steps[index];
  const module = modules.find(m => m.id === selected);
  const lesson = readingOrder.indexOf(module), file = module.files.findIndex(f => f.id === fileId);
  get('learning-guide-progress').textContent = [
    lesson >= 0 ? `主线 ${lesson+1}/${readingOrder.length}` : '专题',
    `文件 ${file+1}/${module.files.length}`, step && `讲解 ${index+1}/${steps.length}`
  ].filter(Boolean).join(' · ');
  const detail = get('learning-guide-detail');
  if (step) {
    get('learning-guide-select').value = String(index);
    const range = step.end === step.line ? step.line : `${step.line}–${step.end}`;
    const snippet = source.lines.slice(step.line-1, step.end);
    const indent = Math.min(...snippet.filter(line => line.trim()).map(line => line.search(/\S/)));
    detail.innerHTML = `<div class="learning-guide-line"><span>第 ${range} 行</span><pre><code>${esc(snippet.map(line => line.slice(indent)).join('\n'))}</code></pre></div>
      <dl class="learning-guide-notes"><dt>语句含义</dt><dd>${esc(step.meaning)}</dd>
      ${step.why ? '<dt>设计思路</dt><dd>'+esc(step.why)+'</dd>' : ''}
      ${step.example ? '<dt>举个例子</dt><dd>'+esc(step.example)+'</dd>' : ''}</dl>`;
    goLine(step.line);
  } else {
    detail.textContent = '此文件没有单独编写的重点讲解，可以继续阅读下方的源码。';
    goLine(source.focus);
  }
  for (const direction of [-1, 1]) {
    const button = root.querySelector(`[data-l-walk="${direction}"]`);
    const sameFile = Boolean(steps[index + direction]);
    const target = sameFile ? null : adjacentFile(direction);
    const prefix = direction < 0 ? '上一' : '下一';
    const label = sameFile ? prefix+'段' : target?.module === module ? prefix+'个文件' : target ? prefix+'课' : direction < 0 ? '已到开头' : '已到结尾';
    button.textContent = direction > 0 ? label+' →' : '← '+label;
    button.disabled = !sameFile && !target;
    button.title = sameFile ? steps[index + direction].title : target ? target.module.title+' · '+basename(target.file.path) : label;
  }
}

function walk(direction) {
  if (!source) return;
  const nextIndex = source.guideIndex + direction;
  if (source.steps[nextIndex]) {
    showGuide(nextIndex);
    return;
  }
  const target = adjacentFile(direction);
  if (target) selectModule(target.module.id, target.file.id, {fromEnd:direction < 0, scroll:true});
}

function goLine(value) {
  if (!source) return;
  currentLine = Math.min(source.lines.length, Math.max(1, Math.trunc(Number(value)) || 1));
  const start = Math.floor((currentLine - 1) / perPage) * perPage;
  const end = Math.min(start + perPage, source.lines.length);
  const code = get('learning-code');
  code.innerHTML = source.lines.slice(start, end).map((line, i) =>
    `<div class="learning-line" data-l-source-line="${start+i+1}" ${start+i+1 === currentLine ? 'aria-current="location"' : ''}><span aria-hidden="true">${start+i+1}</span><code>${esc(line) || ' '}</code></div>`).join('');
  const row = code.querySelector('[aria-current="location"]');
  code.scrollTop = row.offsetTop - code.clientHeight / 3;
  get('learning-line').value = currentLine;
  get('learning-code-range').textContent = `${start+1}–${end} / ${source.lines.length} 行`;
  root.querySelector('[data-l-lines="-1"]').disabled = start === 0;
  root.querySelector('[data-l-lines="1"]').disabled = end === source.lines.length;
  get('learning-statements')?.selectSourceLine?.(currentLine);
}

function findNext() {
  const query = get('learning-find').value.trim().toLowerCase();
  const label = get('learning-find-status');
  if (!query || !source) { label.textContent = ''; return; }
  for (let offset=0; offset<source.lines.length; offset++) {
    const i = (currentLine + offset) % source.lines.length;
    if (source.lines[i].toLowerCase().includes(query)) {
      goLine(i+1);
      label.textContent = '匹配到第 ' + (i+1) + ' 行';
      return;
    }
  }
  label.textContent = '此文件没有匹配内容。';
}

async function loadCatalog({openRequestedModule = false} = {}) {
  catalogRequest?.abort();
  const req = catalogRequest = new AbortController();
  if (!modules.length) get('learning-lesson').textContent = '正在读取模块目录…';
  try {
    let {data,origin} = await lessonData('', 'catalog', req.signal);
    if (origin === '当前工作区' && !data.learning_order?.includes('cleaning')) {
      // A running backend may still serve the catalog that predates ordered lessons.
      try {
        const response = await fetch('/workbench/learning_snapshot/catalog.json', {signal:req.signal, cache:'no-store'});
        if (response.ok) {
          const snapshot = await response.json();
          if (snapshot.learning_order?.includes('cleaning')) { data = snapshot; origin = '版本快照'; }
        }
      } catch (error) { if (req.signal.aborted) throw error; }
    }
    if (!root || req !== catalogRequest) return;
    if (!Array.isArray(data.modules)) throw Error('服务未返回模块目录。');
    modules = data.modules;
    const byId = new Map(modules.map(m => [m.id,m]));
    readingOrder = (data.learning_order || []).map(id => byId.get(id)).filter(Boolean);
    const orderedIds = new Set(data.learning_order || []);
    const remaining = new Set([...(data.electives || []), ...byId.keys()]);
    electives = [...remaining].filter(id => !orderedIds.has(id) && byId.has(id)).map(id => byId.get(id));
    catalogOrigin = origin;
    if (openRequestedModule && openModuleFromLink()) return;
    if (!byId.has(selected)) selected = readingOrder[0]?.id || modules[0]?.id;
    drawIndex();
    drawLesson();
    if (tab === 'runs') drawRuns();
  } catch (err) {
    if (!req.signal.aborted && root) {
      get('learning-lesson').textContent = err.message;
    }
  }
}

const pageSize = 10;
function drawRuns() {
  const view = get('learning-run-list');
  get('learning-last-read').textContent = [taskFailure, lastRead && ('最近读取 ' + timestamp(lastRead))].filter(Boolean).join(' · ');
  if (!taskRows) { view.textContent = taskFailure || '正在读取工作台任务…'; return; }
  const filter = get('learning-status-filter');
  const statuses = [...new Set(taskRows.map(task => task.status).filter(Boolean))].sort();
  filter.innerHTML = '<option value="">全部状态</option>' + statuses.map(s => `<option value="${esc(s)}">${esc(statusLabel(s))} · ${esc(s)}</option>`).join('');
  if (!statuses.includes(statusFilter)) statusFilter = '';
  filter.value = statusFilter;
  const q = taskFilter.trim().toLowerCase();
  const matches = taskRows.filter(t => (!statusFilter || t.status === statusFilter) && [t.title,t.kind,t.id].some(s => String(s || '').toLowerCase().includes(q)));
  if (!matches.length) { view.textContent = taskRows.length ? '没有匹配的任务。' : '工作台尚无任务记录。'; return; }
  taskPage = Math.min(taskPage, Math.ceil(matches.length/pageSize)-1);
  const visible = matches.slice(taskPage*pageSize, (taskPage+1)*pageSize);
  const task = matches.find(t => t.id === taskId) || visible[0];
  taskId = task.id;
  const exact = modules.find(m => m.kinds?.includes(task.kind));
  const dispatcher = exact || modules.find(m => m.id === 'workbench');
  const timeline = [['创建',task.created_at], ['开始',task.started_at], ['记录进度',task.progress?.updated_at], ['更新',task.updated_at], ['结束',task.finished_at || task.completed_at]]
    .filter(([,time]) => time).sort((a,b) => new Date(a[1]) - new Date(b[1]));
  const progress = [task.progress?.stage,task.progress?.phase,task.progress?.message].filter(Boolean).join(' · ');
  view.innerHTML = `<aside class="learning-index"><h2>工作台任务 <small>${matches.length}</small></h2>${visible.map(t =>
    `<button data-l-task="${esc(t.id)}" aria-current="${t.id === taskId}"><strong>${esc(t.title || t.kind || t.id)}</strong><small>${esc(statusLabel(t.status))} · ${esc(timestamp(t.created_at))}</small></button>`).join('')}
    <div class="learning-code-page"><button class="button compact" data-l-page="-1" ${taskPage===0?'disabled':''}>上一页</button>
    <span>${taskPage+1} / ${Math.ceil(matches.length/pageSize)}</span><button class="button compact" data-l-page="1" ${(taskPage+1)*pageSize>=matches.length?'disabled':''}>下一页</button></div></aside>
    <article class="learning-article"><header><small class="learning-meta">任务记录 · ${esc(task.id)}</small><h2>${esc(task.title || task.kind)}</h2>
      <p>${esc(task.kind)}</p></header><div class="learning-run-status"><span>任务状态</span> <strong>${esc(statusLabel(task.status))} · ${esc(task.status)}</strong></div>
    <h3>已记录的时间点</h3>${timeline.length ? `<ol class="learning-timeline">${timeline.map(([name,time]) =>
      `<li><strong>${name}</strong><time>${esc(timestamp(time))}</time></li>`).join('')}</ol>` : '<p>此任务缺少时间记录。</p>'}
    ${progress ? '<p>最近进度 · '+esc(progress)+'</p>' : ''}${task.error ? '<div class="notice error">'+esc(task.error)+'</div>' : ''}
    <button class="button compact" data-task="${esc(task.id)}">查看完整任务证据</button>
    ${dispatcher ? `<div class="learning-run-code"><h3>${exact ? '该任务类型的实现模块' : '通用任务调度入口'}</h3><p>${exact ? '按任务类型定位入口，可在源码中继续追踪调用。' : '该任务类型尚未关联专属模块，可从调度器查看创建与执行过程。'}</p>
    ${moduleLinks([dispatcher])}</div>` : ''}</article>`;
}
function updateTasks(rows) {
  if (!root || !Array.isArray(rows)) return;
  taskRows = rows;
  lastRead = new Date().toISOString();
  taskFailure = '';
  if (tab === 'runs') drawRuns();
}
function taskError(message) {
  if (!root) return;
  taskFailure = '任务读取失败：' + message;
  if (tab === 'runs') drawRuns();
}
async function loadTasks() {
  const mounted = root;
  try {
    const data = await window.WorkbenchRequests.request('/api/workbench/tasks?summary=true');
    if (mounted === root) updateTasks(data.tasks);
  } catch (error) { if (mounted === root) taskError(error.message); }
}
function selectModule(id, initialFile = null, options = {}) {
  selected = id;
  fileId = initialFile;
  tab = 'modules';
  drawTabs();
  drawIndex();
  drawLesson(options);
}
function onClick(e) {
  const b = e.target.closest('button');
  if (!b) {
    const row = e.target.closest('[data-l-source-line]');
    if (row && !getSelection()?.toString()) goLine(row.dataset.lSourceLine);
    return;
  }
  if (b.dataset.lTab) {
    tab = b.dataset.lTab;
    drawTabs();
    if (tab === 'runs') { drawRuns(); if (!taskRows || taskFailure) loadTasks(); }
  } else if (b.dataset.lModule) {
    selectModule(b.dataset.lModule);
    get('learning-lesson').scrollIntoView({block:'start'});
  } else if (b.dataset.lTask) {
    taskId = b.dataset.lTask; drawRuns();
  } else if (b.dataset.lPage) {
    taskPage += Number(b.dataset.lPage); taskId = null; drawRuns();
  } else if (b.dataset.lWalk) {
    walk(Number(b.dataset.lWalk));
  } else if (b.dataset.lLines) {
    goLine((Math.floor((currentLine-1)/perPage) + Number(b.dataset.lLines))*perPage+1);
  } else if (b.hasAttribute('data-l-focus')) {
    goLine(source.focus);
  } else if (b.hasAttribute('data-l-find')) findNext();
}
function openModuleFromLink() {
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('module');
  if (openedModuleLink === id) return false;
  if (!id) openedModuleLink = null;
  if (!id || !modules.some(module => module.id === id)) return false;
  openedModuleLink = id;
  selectModule(id);
  return true;
}
function followRoute() {
  if (!root || openModuleFromLink()) return;
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('task');
  if (!/^[a-f0-9]{32}$/.test(id)) return;
  taskId = taskFilter = id;
  statusFilter = '';
  taskPage = 0;
  tab = 'runs';
  get('learning-task-filter').value = id;
  drawTabs();
  drawRuns();
  if (!taskRows || taskFailure) loadTasks();
}
function mount() {
  root = get('learning-root');
  root.addEventListener('learning-open-source', e => {
    const id = e.detail?.fileId;
    const module = modules.find(m => m.files.some(f => f.id === id));
    if (module) {
      moduleFilter = get('learning-module-filter').value = '';
      selectModule(module.id, id);
      get('learning-file').focus();
    }
  });
  root.addEventListener('click', onClick);
  root.addEventListener('change', e => {
    if (e.target.id === 'learning-file') loadSource(modules.find(m => m.id === selected).files.find(f => f.id === e.target.value), {scroll:true});
    if (e.target.id === 'learning-guide-select') showGuide(Number(e.target.value));
    if (e.target.id === 'learning-line') goLine(e.target.value);
    if (e.target.id === 'learning-status-filter') { statusFilter = e.target.value; taskPage = 0; taskId = null; drawRuns(); }
  });
  root.addEventListener('input', e => {
    if (e.target.id === 'learning-module-filter') { moduleFilter = e.target.value; drawIndex(); }
    if (e.target.id === 'learning-task-filter') { taskFilter = e.target.value; taskPage = 0; taskId = null; drawRuns(); }
  });
  root.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.id === 'learning-find') findNext();
    if (e.key === 'Enter' && e.target.id === 'learning-line') goLine(e.target.value);
  });
  get('learning-module-filter').value = moduleFilter;
  get('learning-task-filter').value = taskFilter;
  drawTabs();
  loadCatalog({openRequestedModule:true});
  if (location.hash.includes('?task=')) followRoute();
  else if (tab === 'runs') { drawRuns(); loadTasks(); }
}
function unmount() {
  openedModuleLink = null;
  catalogRequest?.abort();
  sourceRequest?.abort();
  taskRows = null;
  taskFailure = '';
  lastRead = null;
  root = null;
}
async function refresh() {
  if (root) await Promise.all([loadCatalog(), tab === 'runs' && loadTasks()]);
}
export const page = {panel, mount, unmount, refresh, updateTasks, taskError, followRoute};

