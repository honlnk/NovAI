import { notFound, normalizePath } from './errors'
import type { CopyOptions, Directory, DirectoryChange, MutationListener } from './types'

/**
 * 改动通知的派发（各实现共用）：同步逐个调用订阅者。
 * 改动已经落盘，订阅者抛出的异常不回头让这次动作失败，也不打断后面的订阅者，
 * 记一条错误日志了事。
 */
export function createNotifier() {
  const listeners = new Set<MutationListener>()
  return {
    subscribe(listener: MutationListener): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    notify(change: DirectoryChange): void {
      for (const listener of [...listeners]) {
        try {
          listener(change)
        } catch (error) {
          console.error('改动通知的订阅者出错', error)
        }
      }
    },
  }
}

/**
 * 复制一个文件或整棵子目录（各实现共用）。只依赖目录对象的公开动作，
 * 所以来源与目标可以是不同后端。
 *
 * 通知顺序：先目标目录的「建目录」，再按来源的列举顺序逐层深入，
 * 文件发「写入」、新目录发「建目录」。
 */
export async function copyEntries(
  target: Directory,
  source: Directory,
  from: string,
  to: string,
  options: CopyOptions = {},
): Promise<void> {
  const sourcePath = normalizePath(from)
  const targetPath = normalizePath(to)
  const info = await source.stat(sourcePath)
  if (!info) {
    throw notFound(sourcePath)
  }
  if (info.kind === 'file') {
    await target.writeBytes(targetPath, await source.readBytes(sourcePath))
    return
  }
  await target.ensureDirectory(targetPath)
  for (const entry of await source.list(sourcePath)) {
    const entryPath = sourcePath ? `${sourcePath}/${entry.name}` : entry.name
    if (options.skip?.(entryPath, entry)) {
      continue
    }
    await copyEntries(
      target,
      source,
      entryPath,
      targetPath ? `${targetPath}/${entry.name}` : entry.name,
      options,
    )
  }
}
