import { createDirectoryFromHandle, isStorageError } from './storage'

/**
 * 删除非空目录（带回退）。
 *
 * 逻辑在存储层的浏览器后端：先让浏览器一次性递归删除，桌面 Chrome 正常；手机版 Chrome 对非空
 * 目录会报类型不匹配，这时回退为逐项清空再删。需要删除非空目录的两处调用（删除技能、
 * 移除项目并删除本地目录）共用。第 2 期随句柄一起删除。
 */

/** 带 `remove()` 的目录句柄：`remove()` 并非所有环境都有，恒为可选。 */
export type RemovableDirectoryHandle = FileSystemDirectoryHandle & {
  remove?: (options?: { recursive?: boolean }) => Promise<void>
}

/** 删除父目录下的某个子目录及其全部内容。 */
export async function removeDirectoryEntry(
  parent: FileSystemDirectoryHandle,
  name: string,
): Promise<void> {
  await createDirectoryFromHandle(parent).remove(name, { recursive: true })
}

/** 删除一个已经拿到句柄的目录及其全部内容（拿不到父目录时使用）。 */
export async function removeDirectoryTree(directory: FileSystemDirectoryHandle): Promise<void> {
  try {
    await createDirectoryFromHandle(directory).removeSelf()
  } catch (error) {
    if (isStorageError(error) && error.code === 'unsupported') {
      throw new Error('当前浏览器不支持直接删除这个目录，请在系统文件管理器中手动删除。')
    }
    throw error
  }
}
