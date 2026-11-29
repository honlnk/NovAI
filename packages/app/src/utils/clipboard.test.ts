// @vitest-environment happy-dom
/**
 * writeClipboard（移动端 UI 适配计划 §2.5）：剪贴板接口可用时直接写入；接口缺失（手机经 http
 * 地址访问）或写入被拒时退到旧的复制命令；两条路都不通时如实返回 false，不装作成功。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { writeClipboard } from './clipboard'

/** happy-dom 不带剪贴板：按需挂到 navigator 上（configurable，逐用例覆盖/清除） */
function stubClipboard(writeText?: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText ? { writeText } : undefined,
    configurable: true,
  })
}

/** 旧的复制命令同样按需挂到 document 上；happy-dom 没有可靠实现，一律自己桩 */
function stubExecCommand(execCommand?: ReturnType<typeof vi.fn>) {
  Object.defineProperty(document, 'execCommand', {
    value: execCommand,
    configurable: true,
    writable: true,
  })
}

describe('writeClipboard', () => {
  afterEach(() => {
    stubClipboard()
    stubExecCommand()
  })

  it('剪贴板接口可用：直接写入并返回成功，不惊动旧的复制命令', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const execCommand = vi.fn()
    stubClipboard(writeText)
    stubExecCommand(execCommand)
    await expect(writeClipboard('const a = 1')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith('const a = 1')
    expect(execCommand).not.toHaveBeenCalled()
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
  })

  it('接口缺失：退到旧的复制命令，命令成功才算成功', async () => {
    stubClipboard()
    let copied = ''
    stubExecCommand(
      vi.fn(() => {
        const field = document.querySelector('textarea')
        copied = field?.value ?? ''
        return true
      }),
    )
    await expect(writeClipboard('name: x')).resolves.toBe(true)
    expect(document.execCommand).toHaveBeenCalledWith('copy')
    expect(copied).toBe('name: x')
    // 用完即清：文本域不留在页面里
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('写入被拒（权限等）：同样退到旧的复制命令', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError')))
    stubExecCommand(vi.fn().mockReturnValue(true))
    await expect(writeClipboard('detail')).resolves.toBe(true)
    expect(document.execCommand).toHaveBeenCalledWith('copy')
  })

  it('接口缺失且命令也返回失败：如实返回 false', async () => {
    stubClipboard()
    stubExecCommand(vi.fn().mockReturnValue(false))
    await expect(writeClipboard('x')).resolves.toBe(false)
  })

  it('两条路都没有：返回 false，不抛错', async () => {
    stubClipboard()
    stubExecCommand(undefined)
    await expect(writeClipboard('x')).resolves.toBe(false)
  })

  it('命令抛错：吞掉并返回 false，临时文本域已清掉', async () => {
    stubClipboard()
    stubExecCommand(
      vi.fn(() => {
        throw new Error('unsupported')
      }),
    )
    await expect(writeClipboard('x')).resolves.toBe(false)
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('退路会把焦点还给原来的元素', async () => {
    stubClipboard()
    stubExecCommand(vi.fn().mockReturnValue(true))
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()
    expect(document.activeElement).toBe(button)

    await writeClipboard('x')

    expect(document.activeElement).toBe(button)
    button.remove()
  })
})
