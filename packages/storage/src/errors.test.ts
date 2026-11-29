import { describe, expect, it } from 'vitest'

import {
  StorageError,
  createMemoryDirectory,
  createStorage,
  isStorageError,
} from './index'
import { splitEntryPath, splitPath } from './errors'

describe('StorageError', () => {
  it('带错误码；name 取平台上的对应名称；cause 原样保留', () => {
    const cause = new TypeError('底层炸了')
    const error = new StorageError('not-found', '文件不存在', { cause })

    expect(error).toBeInstanceOf(Error)
    expect(isStorageError(error)).toBe(true)
    expect(error.code).toBe('not-found')
    expect(error.name).toBe('NotFoundError')
    expect(error.message).toBe('文件不存在')
    expect(error.cause).toBe(cause)
  })

  it('由平台错误转换而来时沿用它的名称；没有平台名称的错误码叫 StorageError', () => {
    expect(new StorageError('permission', 'x', { name: 'SecurityError' }).name).toBe('SecurityError')
    expect(new StorageError('invalid-path', 'x').name).toBe('StorageError')
    expect(new StorageError('unknown', 'x').name).toBe('StorageError')
    expect(new StorageError('cancelled', 'x').name).toBe('AbortError')
    expect(new StorageError('unsupported', 'x').name).toBe('NotSupportedError')
    expect(new StorageError('type-mismatch', 'x').name).toBe('TypeMismatchError')
  })

  it('不是 StorageError 的东西不会被认成它', () => {
    expect(isStorageError(new Error('x'))).toBe(false)
    expect(isStorageError(new DOMException('x', 'NotFoundError'))).toBe(false)
    expect(isStorageError(null)).toBe(false)
  })
})

describe('路径切分', () => {
  it('按 / 切，忽略空段与 . 段', () => {
    expect(splitPath('')).toEqual([])
    expect(splitPath('a/b/c')).toEqual(['a', 'b', 'c'])
    expect(splitPath('a//b/./c/')).toEqual(['a', 'b', 'c'])
  })

  it('含 .. 或绝对路径报 invalid-path', () => {
    for (const path of ['..', 'a/../b', '../a', '/abs', '//a']) {
      expect(() => splitPath(path), path).toThrow(StorageError)
      try {
        splitPath(path)
      } catch (error) {
        expect((error as StorageError).code).toBe('invalid-path')
      }
    }
    expect(() => splitPath(undefined as unknown as string)).toThrow(StorageError)
    expect(() => splitPath(1 as unknown as string)).toThrow(StorageError)
  })

  it('指不到条目的动作不接受空路径', () => {
    expect(splitEntryPath('a')).toEqual(['a'])
    expect(() => splitEntryPath('')).toThrow(StorageError)
    expect(() => splitEntryPath('/')).toThrow(StorageError)
  })
})

describe('createStorage', () => {
  it('没有可用后端的环境：自检报不支持，动作一律抛 unsupported', async () => {
    const storage = createStorage()

    expect(storage.checkAvailability()).toEqual({ usable: false, reason: 'unsupported' })
    for (const action of [
      storage.pickDirectory(),
      storage.listProjects(),
      storage.forgetProject('k'),
      storage.rememberProject({ key: 'k', projectId: 'p', fields: {} }, createMemoryDirectory()),
      storage.openProject({ key: 'k', projectId: 'p', fields: {} }, { requestAccess: true }),
    ]) {
      let caught: unknown
      try {
        await action
      } catch (error) {
        caught = error
      }
      expect(isStorageError(caught)).toBe(true)
      expect((caught as StorageError).code).toBe('unsupported')
    }
  })
})
