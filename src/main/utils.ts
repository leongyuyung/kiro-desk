// 主进程通用小工具
import type { BrowserWindow } from 'electron'
import * as fs from 'fs/promises'
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import * as path from 'path'
import { randomUUID } from 'node:crypto'

/** 原子写的临时文件后缀，各处共用，残留时一眼能认出是本应用留下的 */
const ATOMIC_TMP_SUFFIX = '.kiro-manager.tmp'
const atomicWrites = new Map<string, Promise<void>>()

/**
 * 原子写：先写临时文件再 rename，避免外部程序（IDE、CLI 的 watcher）读到写入一半的内容。
 * 每次写入使用独立临时文件，避免并发写入同一个 inode。
 * Windows 短暂占用时重试 rename；失败保留原文件，不退回可能写出半份内容的覆盖写。
 * @param mode 临时文件的权限位；不传则沿用系统默认（受 umask 影响）
 */
export function writeFileAtomic(file: string, content: string, mode?: number): Promise<void> {
  const resolved = path.resolve(file)
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  const previous = atomicWrites.get(key) ?? Promise.resolve()
  const result = previous.catch(() => undefined).then(() => replaceFileAtomic(resolved, content, mode))
  atomicWrites.set(key, result)
  const release = (): void => {
    if (atomicWrites.get(key) === result) atomicWrites.delete(key)
  }
  void result.then(release, release)
  return result
}

async function replaceFileAtomic(file: string, content: string, mode?: number): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}${ATOMIC_TMP_SUFFIX}`
  try {
    await fs.writeFile(tmp, content, { encoding: 'utf-8', flag: 'wx', ...(mode === undefined ? {} : { mode }) })
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, file)
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (attempt >= 4 || !code || !['EACCES', 'EBUSY', 'EPERM'].includes(code)) throw error
        await sleep(20 * 2 ** attempt)
      }
    }
  } finally {
    await fs.unlink(tmp).catch(() => undefined)
  }
}

/** writeFileAtomic 的同步版：只给不能等 Promise 的退出路径（will-quit）用 */
export function writeFileAtomicSync(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}${ATOMIC_TMP_SUFFIX}`
  try {
    writeFileSync(tmp, content, { encoding: 'utf-8', flag: 'wx' })
    renameSync(tmp, file)
  } finally {
    try {
      unlinkSync(tmp)
    } catch {
      /* ignore */
    }
  }
}

/** 读文本文件；不存在返回 null，其它错误照常抛出 */
export async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** 延时 */
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 轮询等待条件成立。
 * @param check 每次检查，返回 true 即结束
 * @param attempts 最多检查几次
 * @param intervalMs 每次检查前的等待时间
 */
export async function waitUntil(
  check: () => Promise<boolean>,
  attempts: number,
  intervalMs: number
): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    await sleep(intervalMs)
    if (await check()) return true
  }
  return false
}

/** 本机当天日期 YYYY-MM-DD（本机时区），告诉模型今天是哪天 */
export function localDate(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** 往数组尾部追加，已存在则跳过（undefined 也算一个有效取值） */
export function pushUnique<T>(list: T[], value: T): void {
  if (!list.includes(value)) list.push(value)
}

/**
 * 给渲染进程发消息。
 * 页面还在加载时（冷启动经协议唤起、窗口刚创建）等加载完成再发，避免消息丢失。
 */
export function sendToRenderer(
  window: BrowserWindow | null,
  channel: string,
  payload?: unknown
): void {
  if (!window || window.isDestroyed()) return
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', () => {
      if (!window.isDestroyed()) window.webContents.send(channel, payload)
    })
  } else {
    window.webContents.send(channel, payload)
  }
}
