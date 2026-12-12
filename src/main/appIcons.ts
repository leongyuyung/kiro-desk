import { app, nativeTheme } from 'electron'
import type { BrowserWindow } from 'electron'
import { join } from 'node:path'

/** Windows system surfaces can be light even when the application is forced dark. */
export function appIconPath(surface: 'window' | 'tray' = 'window'): string {
  const dark = process.platform === 'win32'
    ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
    : nativeTheme.shouldUseDarkColors
  const variant = dark ? 'dark' : 'light'
  const directory = app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'icons')
    : join(__dirname, '../../resources/icons')
  const name = surface === 'tray' ? 'kiro-desk-symbol' : 'kiro-desk-icon'
  const extension = surface === 'window' && process.platform === 'win32' ? 'ico' : 'png'
  return join(directory, `${name}-${variant}.${extension}`)
}

export function followSystemIcon(window: BrowserWindow): void {
  if (process.platform === 'darwin') return
  const update = (): void => {
    if (!window.isDestroyed()) window.setIcon(appIconPath())
  }
  update()
  nativeTheme.on('updated', update)
  window.once('closed', () => nativeTheme.removeListener('updated', update))
}
