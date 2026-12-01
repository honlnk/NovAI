// @vitest-environment happy-dom
// 粘贴命令的处理要读全局的 ClipboardEvent / File（节点环境没有），所以放在 happy-dom 里跑
import { describe, expect, it, vi } from 'vitest'
import { $setSelection, COMMAND_PRIORITY_CRITICAL, KEY_ENTER_COMMAND, PASTE_COMMAND } from 'lexical'

import { useComposerBridge } from './useComposerBridge'

/**
 * 编辑器桥的 headless 单测（输入框富文本化 W1）。
 * 无 DOM root，纯模型层验证：投影、光标双向映射、写入原语、token 替换、粘贴带文件的截获。
 */

const SLASH_COMMAND_RE = /(?:^|\s)\/([^\s/]*)$/
const OUTLINE_COMMAND_RE = /(?:^|\s)@([^\s@]*)$/

function createBridge() {
  const changes: string[] = []
  const bridge = useComposerBridge({ onTextChange: (text) => changes.push(text) })
  return { bridge, changes }
}

/** headless 环境没有 KeyboardEvent，命令层只读这几个字段 + preventDefault */
function enterEvent(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: 'Enter',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 13,
    preventDefault: () => {},
    ...overrides,
  } as KeyboardEvent
}

describe('useComposerBridge 投影与写入', () => {
  it('setDraft 多行文本投影为段落 join 换行，光标落末尾', () => {
    const { bridge } = createBridge()
    bridge.setDraft('第一行\n第二行')
    expect(bridge.draft.value).toBe('第一行\n第二行')
    expect(bridge.caretOffset()).toBe(7)
  })

  it('setDraft 空串得到空草稿，光标为 0（空段折算）', () => {
    const { bridge } = createBridge()
    bridge.setDraft('')
    expect(bridge.draft.value).toBe('')
    expect(bridge.caretOffset()).toBe(0)
  })

  it('onTextChange 在文本变化时触发一次', () => {
    const { bridge, changes } = createBridge()
    bridge.setDraft('abc')
    bridge.setDraft('abc')
    bridge.setCaretOffset(1)
    expect(changes).toEqual(['abc'])
  })

  it('中文与中英混排往返无损', () => {
    const { bridge } = createBridge()
    const text = '云溪 拔剑，cold light 闪过——第 12 章'
    bridge.setDraft(text)
    expect(bridge.draft.value).toBe(text)
  })
})

describe('useComposerBridge 光标映射', () => {
  it('段内与跨段偏移双向映射', () => {
    const { bridge } = createBridge()
    bridge.setDraft('hello\nworld')
    for (const offset of [0, 3, 5, 6, 8, 11]) {
      bridge.setCaretOffset(offset)
      expect(bridge.caretOffset()).toBe(offset)
    }
  })

  it('偏移落在段间换行上时折算为前段末尾（边界取前）', () => {
    const { bridge } = createBridge()
    bridge.setDraft('hello\nworld')
    bridge.setCaretOffset(5)
    expect(bridge.caretOffset()).toBe(5)
  })

  it('超界偏移钳制到末尾', () => {
    const { bridge } = createBridge()
    bridge.setDraft('abc')
    bridge.setCaretOffset(99)
    expect(bridge.caretOffset()).toBe(3)
  })
})

describe('useComposerBridge Enter 命令兜底', () => {
  it('非 Shift Enter 在命令层被消费，不落入 plain-text 换行 fallback（发送残行回归）', () => {
    const { bridge } = createBridge()
    bridge.setDraft('发送内容')
    // 同优先级探针注册在兜底监听之后：兜底返回 true 时探针不该再收到事件
    const seen: boolean[] = []
    bridge.editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        seen.push(event?.shiftKey ?? false)
        return true
      },
      COMMAND_PRIORITY_CRITICAL,
    )
    const consumed = bridge.editor.dispatchCommand(KEY_ENTER_COMMAND, enterEvent())
    expect(consumed).toBe(true)
    expect(seen).toEqual([])
    expect(bridge.draft.value).toBe('发送内容')
  })

  it('Shift+Enter 与无事件的内部派发放行，保留换行语义', () => {
    const shiftBridge = createBridge().bridge
    shiftBridge.setDraft('ab')
    const shiftSeen: (boolean | null)[] = []
    shiftBridge.editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        shiftSeen.push(event?.shiftKey ?? null)
        return true
      },
      COMMAND_PRIORITY_CRITICAL,
    )
    shiftBridge.editor.dispatchCommand(KEY_ENTER_COMMAND, enterEvent({ shiftKey: true }))
    expect(shiftSeen).toEqual([true])

    const nullBridge = createBridge().bridge
    nullBridge.setDraft('ab')
    const nullSeen: (boolean | null)[] = []
    nullBridge.editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        nullSeen.push(event?.shiftKey ?? null)
        return true
      },
      COMMAND_PRIORITY_CRITICAL,
    )
    nullBridge.editor.dispatchCommand(KEY_ENTER_COMMAND, null)
    expect(nullSeen).toEqual([null])
    expect(nullBridge.draft.value).toBe('ab')
  })

  it('触屏主输入（enterInsertsLineBreak）：裸回车不再被命令层吞掉，放行给 plain-text 换行（移动端 UI 适配计划 1.1）', () => {
    let touch = false
    const bridge = useComposerBridge({ enterInsertsLineBreak: () => touch })
    bridge.setDraft('第一行')
    // 同优先级探针注册在兜底之后：兜底返回 true 时探针收不到事件（同上方残行回归的证法）
    const seen: boolean[] = []
    bridge.editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        seen.push(event?.shiftKey ?? false)
        return true
      },
      COMMAND_PRIORITY_CRITICAL,
    )

    touch = true
    bridge.editor.dispatchCommand(KEY_ENTER_COMMAND, enterEvent())
    // 探针收到了裸回车：兜底放行——真实编辑器里接手的是 plain-text 的换行 fallback
    expect(seen).toEqual([false])

    // 切回鼠标键盘：同一条链路恢复「吞掉回车」的旧行为
    touch = false
    bridge.editor.dispatchCommand(KEY_ENTER_COMMAND, enterEvent())
    expect(seen).toEqual([false])
    expect(bridge.draft.value).toBe('第一行')
  })
})

describe('useComposerBridge insertAtCaret', () => {
  it('在光标处插入并后移光标', () => {
    const { bridge } = createBridge()
    bridge.setDraft('abcdef')
    bridge.setCaretOffset(3)
    bridge.insertAtCaret('XY')
    expect(bridge.draft.value).toBe('abcXYdef')
    expect(bridge.caretOffset()).toBe(5)
  })

  it('无选区时回退到末尾插入（ghost 采纳场景）', () => {
    const { bridge } = createBridge()
    bridge.setDraft('开头')
    bridge.editor.update(
      () => {
        $setSelection(null)
      },
      { discrete: true },
    )
    expect(bridge.caretOffset()).toBeNull()
    bridge.insertAtCaret('继续')
    expect(bridge.draft.value).toBe('开头继续')
    expect(bridge.caretOffset()).toBe(4)
  })

  it('插入含换行的文本产生新段落', () => {
    const { bridge } = createBridge()
    bridge.setDraft('aa\nbb')
    bridge.setCaretOffset(2)
    bridge.insertAtCaret('x\ny')
    expect(bridge.draft.value).toBe('aax\ny\nbb')
    expect(bridge.caretOffset()).toBe(5)
  })
})

describe('useComposerBridge replaceTokenBeforeCaret', () => {
  it('替换行首斜杠 token：边界空白不存在时直接替换', () => {
    const { bridge } = createBridge()
    bridge.setDraft('/整理')
    const replaced = bridge.replaceTokenBeforeCaret(SLASH_COMMAND_RE, '/管理要素 ')
    expect(replaced).toBe(true)
    expect(bridge.draft.value).toBe('/管理要素 ')
    expect(bridge.caretOffset()).toBe('/管理要素 '.length)
  })

  it('替换保留 token 前的边界空白', () => {
    const { bridge } = createBridge()
    bridge.setDraft('写完这章 /整理')
    bridge.replaceTokenBeforeCaret(SLASH_COMMAND_RE, '/管理要素 ')
    expect(bridge.draft.value).toBe('写完这章 /管理要素 ')
  })

  it('替换后光标之后的内容原样保留（token 后原空格保留，替换文本尾空格叠加）', () => {
    const { bridge } = createBridge()
    bridge.setDraft('/整理 这后面的参数')
    bridge.setCaretOffset(3)
    bridge.replaceTokenBeforeCaret(SLASH_COMMAND_RE, '/管理要素 ')
    // 与旧 replaceTokenAtCursor 行为一致：替换文本自带尾空格 + afterCursor 原有的空格
    expect(bridge.draft.value).toBe('/管理要素  这后面的参数')
  })

  it('@token 清除（选中大纲场景：替换为空）', () => {
    const { bridge } = createBridge()
    bridge.setDraft('正文 @主')
    bridge.replaceTokenBeforeCaret(OUTLINE_COMMAND_RE)
    expect(bridge.draft.value).toBe('正文 ')
    expect(bridge.caretOffset()).toBe(3)
  })

  it('无匹配返回 false 且草稿不变', () => {
    const { bridge } = createBridge()
    bridge.setDraft('普通文本')
    expect(bridge.replaceTokenBeforeCaret(SLASH_COMMAND_RE, '/管理要素 ')).toBe(false)
    expect(bridge.draft.value).toBe('普通文本')
  })

  it('#token 行首替换不残留触发符（#技能弹层选中场景，双井号回归）', () => {
    const SKILL_COMMAND_RE = /(?:^|\s)#([^\s#]*)$/
    const { bridge } = createBridge()
    bridge.setDraft('#')
    bridge.replaceTokenBeforeCaret(SKILL_COMMAND_RE, '#去AI味 ')
    expect(bridge.draft.value).toBe('#去AI味 ')

    // 句中替换：边界空白保留，触发符同样不残留
    bridge.setDraft('帮我 #去')
    bridge.replaceTokenBeforeCaret(SKILL_COMMAND_RE, '#去AI味 ')
    expect(bridge.draft.value).toBe('帮我 #去AI味 ')
  })
})

/** 真实的 ClipboardEvent（happy-dom 提供）：plain-text 的粘贴处理按构造函数名认事件，假对象会被它忽略 */
function pasteEvent(overrides: { files?: File[]; text?: string } = {}): ClipboardEvent {
  const dataTransfer = new DataTransfer()
  for (const file of overrides.files ?? []) {
    dataTransfer.items.add(file)
  }
  if (overrides.text) {
    dataTransfer.setData('text/plain', overrides.text)
  }
  return new ClipboardEvent('paste', { clipboardData: dataTransfer, bubbles: true, cancelable: true })
}

/** 普通更新（非 discrete）在下一个宏任务里提交，等它落地再读草稿 */
function flushEditor(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('useComposerBridge 粘贴带文件（图片与文件上传计划 D15）', () => {
  const image = () => new File(['png-bytes'], 'image.png', { type: 'image/png' })

  it('只有文件：交给回调并拦下，编辑器里不插任何东西', () => {
    const pasted: File[][] = []
    const bridge = useComposerBridge({ onPasteFiles: (files) => pasted.push(files) })
    bridge.setDraft('已有草稿')

    const handled = bridge.editor.dispatchCommand(PASTE_COMMAND, pasteEvent({ files: [image()] }))

    expect(handled).toBe(true)
    expect(pasted).toHaveLength(1)
    expect(pasted[0]![0]!.name).toBe('image.png')
    expect(bridge.draft.value).toBe('已有草稿')
  })

  it('文件加文字：文件进回调，文字照常插入编辑器', async () => {
    const pasted: File[][] = []
    const bridge = useComposerBridge({ onPasteFiles: (files) => pasted.push(files) })
    bridge.setDraft('')

    bridge.editor.dispatchCommand(PASTE_COMMAND, pasteEvent({ files: [image()], text: '从网页复制的文字' }))
    // plain-text 插入走普通更新：提交与草稿投影在下一个宏任务里落地
    await flushEditor()

    expect(pasted).toHaveLength(1)
    expect(bridge.draft.value).toBe('从网页复制的文字')
  })

  it('纯文字：回调不触发，文字照常插入', async () => {
    const onPasteFiles = vi.fn()
    const bridge = useComposerBridge({ onPasteFiles })
    bridge.setDraft('')

    bridge.editor.dispatchCommand(PASTE_COMMAND, pasteEvent({ text: '只有文字' }))
    await flushEditor()

    expect(onPasteFiles).not.toHaveBeenCalled()
    expect(bridge.draft.value).toBe('只有文字')
  })

  it('没注册回调：带文件的粘贴不拦，交给 plain-text 的默认处理', async () => {
    const { bridge } = createBridge()
    bridge.setDraft('草稿')
    const event = pasteEvent({ files: [image()] })
    bridge.editor.dispatchCommand(PASTE_COMMAND, event)
    await flushEditor()
    expect(bridge.draft.value).toBe('草稿')
  })
})
