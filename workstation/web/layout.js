/* Workspace layout only: preserve the mounted module, forms, reports and polling. */
(() => {
  'use strict';
  const key = 'alpha.workbench.module-layout.v1';
  const sidebar = document.getElementById('module-sidebar-toggle');
  const full = document.getElementById('module-fullscreen');
  const fullLabel = document.getElementById('module-fullscreen-label');
  const status = document.getElementById('module-layout-status');
  if (!sidebar || !full) return;
  let focused = false, collapsed = false, ownedFullscreen = false, enteringFullscreen = false, resizeFrame = 0;
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    focused = saved.focused === true;
    collapsed = focused || saved.collapsed === true;
  } catch (_) { /* Storage may be unavailable; the layout still works. */ }

  function apply(message = '') {
    document.body.classList.toggle('module-nav-collapsed', collapsed);
    document.body.classList.toggle('module-focused', focused);
    sidebar.setAttribute('aria-expanded', String(!collapsed));
    sidebar.setAttribute('aria-label', collapsed ? '展开模块栏' : '收起模块栏');
    sidebar.title = collapsed ? '展开模块栏并恢复布局' : '收起模块栏';
    sidebar.querySelector('.sidebar-toggle-label').textContent = collapsed ? '展开模块栏' : '收起模块栏';
    full.setAttribute('aria-pressed', String(focused));
    fullLabel.textContent = focused ? '退出模块全屏' : '模块全屏';
    full.title = focused ? '恢复模块栏与正常布局（Esc）' : '放大当前模块并收起模块栏；按 Esc 或点击展开按钮恢复';
    if (status && message) status.textContent = message;
    try { localStorage.setItem(key, JSON.stringify({ collapsed, focused })); } catch (_) {}
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new CustomEvent('workbench:layoutchange', { detail: { collapsed, focused } }));
      });
    });
  }

  function restore() {
    const exit = ownedFullscreen && document.fullscreenElement === document.documentElement;
    ownedFullscreen = false;
    focused = false;
    collapsed = false;
    apply('已恢复模块栏与正常布局。');
    if (exit && document.exitFullscreen) {
      Promise.resolve(document.exitFullscreen()).catch(() => {
        if (status) status.textContent = '已恢复模块栏；可按 Esc 退出屏幕全屏。';
      });
    }
  }

  sidebar.addEventListener('click', () => {
    if (collapsed) restore();
    else { collapsed = true; apply('模块栏已收起，点击左上角展开模块栏按钮恢复。'); }
  });
  full.addEventListener('click', () => {
    if (focused) { restore(); return; }
    focused = true;
    collapsed = true;
    apply('当前模块已放大，点击左上角展开模块栏按钮或按 Esc 恢复。');
    // Only this explicit user gesture may enter native full screen. Reloads never do.
    if (!enteringFullscreen && !document.fullscreenElement && document.documentElement.requestFullscreen) {
      ownedFullscreen = true;
      enteringFullscreen = true;
      try {
        Promise.resolve(document.documentElement.requestFullscreen()).then(() => {
          // A fast second click can restore the layout before the browser resolves.
          enteringFullscreen = false;
          ownedFullscreen = document.fullscreenElement === document.documentElement;
          if (!focused && ownedFullscreen) restore();
        }).catch(() => {
          enteringFullscreen = false;
          ownedFullscreen = false;
          if (status && focused) status.textContent = '当前模块已扩展；此环境不允许屏幕全屏，布局与图表仍可正常使用。';
        });
      } catch (_) { enteringFullscreen = false; ownedFullscreen = false; }
    }
  });
  document.addEventListener('fullscreenchange', () => {
    if (ownedFullscreen && !document.fullscreenElement) restore();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || (!focused && !collapsed)) return;
    // An open dialog/popover receives its first Escape normally.
    if (document.querySelector('dialog[open], [popover]:popover-open')) return;
    if (event.defaultPrevented) return;
    restore();
    full.focus({ preventScroll: true });
  });
  apply();
})();
