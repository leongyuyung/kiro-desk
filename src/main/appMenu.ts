// The macOS application menu adds navigation, Kiro IDE actions, and an About dialog.
//
// 只在 darwin 生效：Windows / Linux 的窗口菜单走 autoHideMenuBar 的默认行为。
import { app, clipboard, dialog, Menu } from 'electron'
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron'
import { release, type as osType } from 'os'
import { closeKiroIde, openKiroIde } from './kiroProcess'
import { sendToRenderer } from './utils'

const APP_DISPLAY_NAME = 'Kiro Desk'

const IDE_ACTION_MESSAGES: Record<string, string> = {
  'Kiro IDE 已切换到前台': 'Kiro IDE is now in front.',
  'Kiro IDE 已启动': 'Kiro IDE opened.',
  '没找到 Kiro IDE 可执行文件，请手动打开': 'Could not find Kiro IDE. Open it manually.',
  'Kiro IDE 当前没有在运行': 'Kiro IDE is already closed.',
  'Kiro IDE 已关闭': 'Kiro IDE closed.',
  '未能关闭 Kiro IDE，请手动退出': 'Could not close Kiro IDE. Quit it manually.'
}

interface AppMenuDeps {
  /** 把主窗口带到前台（隐藏到托盘时也能唤回） */
  focusWindow: () => void
  getWindow: () => BrowserWindow | null
}

/** 拿一个可用的父窗口，供原生弹窗挂载；窗口不可用时返回 null 走无主窗弹窗 */
function parentWindow(deps: AppMenuDeps): BrowserWindow | null {
  const win = deps.getWindow()
  return win && !win.isDestroyed() ? win : null
}

/** 统一的原生提示弹窗 */
function alert(deps: AppMenuDeps, message: string, ok = true): void {
  const options = { type: ok ? ('info' as const) : ('warning' as const), buttons: ['OK'], message }
  const parent = parentWindow(deps)
  if (parent) void dialog.showMessageBox(parent, options)
  else void dialog.showMessageBox(options)
}

// ============ 关于弹窗 ============

/** 运行环境明细，与 Kiro IDE 的关于面板同样的字段顺序 */
function aboutDetail(): string {
  const { electron, chrome, node, v8 } = process.versions
  return [
    `Version ${app.getVersion()}`,
    `Electron: ${electron}`,
    `Chromium: ${chrome}`,
    `Node.js: ${node}`,
    `V8: ${v8}`,
    `OS: ${osType()} ${process.arch} ${release()}`
  ].join('\n')
}

/** The native About dialog includes a control to copy version details. */
async function showAbout(deps: AppMenuDeps): Promise<void> {
  const detail = aboutDetail()
  const options = {
    type: 'info' as const,
    title: `About ${APP_DISPLAY_NAME}`,
    message: APP_DISPLAY_NAME,
    detail,
    buttons: ['OK', 'Copy'],
    defaultId: 1,
    cancelId: 0,
    noLink: true
  }
  const parent = parentWindow(deps)
  const { response } = parent
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options)
  // writeText 自 Electron 44 起返回 Promise；这里不等它，失败也不该影响菜单
  if (response === 1) void clipboard.writeText(`${APP_DISPLAY_NAME}\n${detail}`).catch(() => undefined)
}

// ============ 菜单项 ============

/** 跳转到指定路由：先唤起窗口，再复用协议唤起那条 app:navigate 通道 */
function navItem(
  deps: AppMenuDeps,
  label: string,
  route: string,
  accelerator: string
): MenuItemConstructorOptions {
  return {
    label,
    accelerator,
    click: () => {
      deps.focusWindow()
      sendToRenderer(deps.getWindow(), 'app:navigate', route)
    }
  }
}

/** 打开 / 关闭 Kiro IDE，结果用原生弹窗回执 */
function ideItem(deps: AppMenuDeps, label: string, open: boolean): MenuItemConstructorOptions {
  return {
    label,
    click: async () => {
      const res = open ? await openKiroIde() : await closeKiroIde()
      alert(deps, IDE_ACTION_MESSAGES[res.message] ?? res.message, res.ok)
    }
  }
}

function buildTemplate(deps: AppMenuDeps): MenuItemConstructorOptions[] {
  return [
    {
      label: APP_DISPLAY_NAME,
      submenu: [
        { label: `About ${APP_DISPLAY_NAME}`, click: () => void showAbout(deps) },
        { type: 'separator' },
        navItem(deps, 'Settings…', 'settings', 'Command+,'),
        { type: 'separator' },
        { label: 'Services', role: 'services' },
        { type: 'separator' },
        { label: `Hide ${APP_DISPLAY_NAME}`, role: 'hide' },
        { label: 'Hide Others', role: 'hideOthers' },
        { label: 'Show All', role: 'unhide' },
        { type: 'separator' },
        { label: `Quit ${APP_DISPLAY_NAME}`, role: 'quit' }
      ]
    },
    {
      label: 'Actions',
      submenu: [
        navItem(deps, 'Overview', 'home', 'Command+1'),
        navItem(deps, 'Accounts', 'accounts', 'Command+2'),
        navItem(deps, 'Settings', 'settings', 'Command+3'),
        navItem(deps, 'About', 'about', 'Command+4'),
        { type: 'separator' },
        ideItem(deps, 'Open Kiro IDE', true),
        ideItem(deps, 'Quit Kiro IDE', false)
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', role: 'undo' },
        { label: 'Redo', role: 'redo' },
        { type: 'separator' },
        { label: 'Cut', role: 'cut' },
        { label: 'Copy', role: 'copy' },
        { label: 'Paste', role: 'paste' },
        { label: 'Select All', role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', role: 'reload' },
        { label: 'Force Reload', role: 'forceReload' },
        { label: 'Developer Tools', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: 'Actual Size', role: 'resetZoom' },
        { label: 'Zoom In', role: 'zoomIn' },
        { label: 'Zoom Out', role: 'zoomOut' },
        { type: 'separator' },
        { label: 'Toggle Full Screen', role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { label: 'Minimize', role: 'minimize' },
        { label: 'Zoom', role: 'zoom' },
        { label: 'Close Window', role: 'close' },
        { type: 'separator' },
        { label: 'Bring All to Front', role: 'front' }
      ]
    }
  ]
}

/** 安装应用菜单；非 macOS 保持系统默认，不做改动 */
export function setupAppMenu(deps: AppMenuDeps): void {
  if (process.platform !== 'darwin') return
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildTemplate(deps)))
}
