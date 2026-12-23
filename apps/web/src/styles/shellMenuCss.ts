/**
 * 外壳的三段全局样式（角标脉冲 / 铃铛摇铃 / 侧边栏子菜单透明背景）。
 *
 * 从 layouts/AppLayout.tsx 原样搬出：id、keyframes 名称、CSS 文本逐字保留，
 * 仍然只在**第一次**注入（已有同 id 的 <style> 就跳过），避免热更新重复追加。
 */
export function installShellMenuCss(): void {
  // Badge pulse animation
  if (!document.getElementById('badge-pulse-css')) {
    const s = document.createElement('style');
    s.id = 'badge-pulse-css';
    s.textContent =
      '@keyframes badge-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.15)}}.pulse-badge{animation:badge-pulse 0.6s ease-in-out infinite;display:inline-block}';
    document.head.appendChild(s);
  }

  // Bell pulse animation
  if (!document.getElementById('bell-pulse-css')) {
    const s2 = document.createElement('style');
    s2.id = 'bell-pulse-css';
    s2.textContent =
      '@keyframes bell-ring{0%,100%{transform:rotate(0deg)}10%{transform:rotate(8deg)}20%{transform:rotate(-8deg)}30%{transform:rotate(6deg)}40%{transform:rotate(-6deg)}50%{transform:rotate(3deg)}60%{transform:rotate(-3deg)}70%{transform:rotate(0deg)}}.bell-animate{animation:bell-ring 0.8s ease-in-out;display:inline-block}';
    document.head.appendChild(s2);
  }

  // 侧边栏子菜单展开后保持透明，避免出现白色背景
  if (!document.getElementById('menu-sub-bg-css')) {
    const s3 = document.createElement('style');
    s3.id = 'menu-sub-bg-css';
    s3.textContent =
      '.ant-layout-sider .ant-menu, .ant-layout-sider .ant-menu-item, .ant-menu-sub .ant-menu-item, .ant-layout-sider .ant-menu-submenu-title, .ant-layout-sider .ant-menu-item:hover, .ant-layout-sider .ant-menu-item-active, .ant-layout-sider .ant-menu-item-selected, .ant-layout-sider .ant-menu-submenu-selected > .ant-menu-submenu-title, .ant-layout-sider .ant-menu-submenu-title:hover { background: transparent !important; background-color: transparent !important; } ' +
      '.ant-layout-sider .ant-menu-sub, .ant-layout-sider .ant-menu-submenu > .ant-menu, .ant-layout-sider .ant-menu-inline .ant-menu-sub, .ant-menu-dark .ant-menu-sub, .ant-menu-dark .ant-menu-submenu-popup, .ant-menu-dark .ant-menu-submenu > .ant-menu { background: var(--color-bg-sider) !important; background-color: var(--color-bg-sider) !important; }';
    document.head.appendChild(s3);
  }

  // 浅色侧栏：圆角菜单项 + 选中态
  if (!document.getElementById('light-sider-menu-css')) {
    const s4 = document.createElement('style');
    s4.id = 'light-sider-menu-css';
    s4.textContent =
      '.ant-layout-sider .ant-menu-light .ant-menu-item, .ant-layout-sider .ant-menu-light .ant-menu-submenu-title {' +
      ' margin: 2px 4px !important; width: calc(100% - 8px) !important; height: 38px !important; line-height: 38px !important;' +
      ' padding-inline: 12px !important; border-radius: 9px !important; color: #5c6476 !important; font-size: 13px !important; }' +
      '.ant-layout-sider .ant-menu-light .ant-menu-item:hover, .ant-layout-sider .ant-menu-light .ant-menu-submenu-title:hover {' +
      ' background: #f5f5fb !important; color: #3c3f52 !important; }' +
      '.ant-layout-sider .ant-menu-light .ant-menu-item-selected {' +
      ' background: #f0edff !important; color: #5b4bdb !important; font-weight: 650 !important; }' +
      '.ant-layout-sider .ant-menu-light .ant-menu-submenu-selected > .ant-menu-submenu-title {' +
      ' color: #5b4bdb !important; font-weight: 650 !important; }' +
      '.ant-layout-sider .ant-menu-light .ant-menu-sub {' +
      ' background: transparent !important; }' +
      '.ant-layout-sider .ant-menu-light .ant-menu-item .ant-menu-item-icon, .ant-layout-sider .ant-menu-light .ant-menu-submenu-title .ant-menu-item-icon {' +
      ' color: #8d94a8 !important; }' +
      '.ant-layout-sider .ant-menu-light .ant-menu-item-selected .ant-menu-item-icon {' +
      ' color: #5b4bdb !important; }' +
      // 全局浅色主题里还残留着旧深色侧栏的「选中文字用白色 + 选中前蓝色竖条」规则，
      // 在浅色菜单上会把选中项文字盖成白色（实际就是一块空白药丸），这里强制改回来。
      '.ant-layout-sider .ant-menu-light .ant-menu-item-selected .ant-menu-title-content,' +
      '.ant-layout-sider .ant-menu-light .ant-menu-submenu-selected > .ant-menu-submenu-title .ant-menu-title-content {' +
      ' color: #5b4bdb !important; }' +
      '.ant-layout-sider .ant-menu-light .ant-menu-item-selected::before,' +
      '.ant-layout-sider .ant-menu-light .ant-menu-submenu-selected > .ant-menu-submenu-title::before {' +
      ' display: none !important; }';
    document.head.appendChild(s4);
  }
}
