/**
 * 测试辅助（《存储层抽离施工计划》第 2 期「包一层」）：过渡期专用，第 4 期随旧测试一起删除。
 *
 * 引擎源码只认目录对象。还在自己伪造浏览器句柄的旧测试靠这里把句柄包成目录对象，
 * 再把原先挂在项目文件层上的几个读写小函数接着用。同一个句柄总是包出同一个目录对象
 * （留用的句柄、计时与改动订阅才能跨调用延续，与源码原先的用法一致）。
 */

import { createDirectoryFromHandle } from '@novai/storage'
import type { Directory } from './storage'

type FakeHandle = Parameters<typeof createDirectoryFromHandle>[0]

/** 把测试自己伪造的句柄包成目录对象，交给只认目录对象的引擎代码。 */
export function toTestDirectory(fakeHandle: FakeHandle): Directory {
  return createDirectoryFromHandle(fakeHandle)
}

export async function readProjectTextFile(fs: Directory, path: string): Promise<string> {
  return fs.readText(path)
}

export async function writeProjectTextFile(fs: Directory, path: string, content: string): Promise<void> {
  await fs.writeText(path, content)
}

export async function removeProjectFile(fs: Directory, path: string): Promise<void> {
  await fs.remove(path)
}
