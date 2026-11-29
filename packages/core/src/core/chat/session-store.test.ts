import { describe, expect, it } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import { createChatSession } from './session'
import {
  saveSession,
  loadSession,
  deleteSessionFile,
  listSessionMetas,
  buildSessionFilePath,
  SESSIONS_DIR,
} from './session-store'
import type { ProjectSnapshot } from '../../types/project'
import type { Directory } from '../fs/storage'

describe('chat session-store', () => {
  it('saveSession 落盘到 .novel/sessions/<sessionId>.json，刷新 updatedAt', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    const project = buildProject(fs)
    const session = createChatSession('proj-1')
    const beforeSave = session.updatedAt

    await new Promise((r) => setTimeout(r, 5))
    await saveSession(project, session)

    const loaded = await loadSession(project, session.sessionId)
    expect(loaded).not.toBeNull()
    expect(loaded!.sessionId).toBe(session.sessionId)
    // updatedAt 被 saveSession 刷新（写盘时间晚于创建时间）
    expect(loaded!.updatedAt >= beforeSave).toBe(true)
  })

  it('loadSession 在文件缺失时返回 null，不抛错', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    const project = buildProject(fs)

    const loaded = await loadSession(project, 'nonexistent-session')
    expect(loaded).toBeNull()
  })

  it('deleteSessionFile 删除文件，且对不存在的 sessionId 静默成功', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    const project = buildProject(fs)
    const session = createChatSession('proj-1')
    await saveSession(project, session)

    await deleteSessionFile(project, session.sessionId)
    expect(await loadSession(project, session.sessionId)).toBeNull()

    // 再次删除不抛
    await expect(deleteSessionFile(project, session.sessionId)).resolves.toBeUndefined()
  })

  it('listSessionMetas 列出所有会话并按 updatedAt 降序', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    const project = buildProject(fs)

    const old = createChatSession('proj-1')
    old.title = '旧对话'
    old.createdAt = '2026-01-01T00:00:00.000Z'
    old.updatedAt = '2026-01-01T00:00:00.000Z'

    const recent = createChatSession('proj-1')
    recent.title = '新对话'
    recent.createdAt = '2026-02-01T00:00:00.000Z'
    // saveSession 会刷新 updatedAt 到当前时间，使 recent 排在前面

    await writeSessionRaw(project, old)
    await saveSession(project, recent)

    const metas = await listSessionMetas(project)
    expect(metas).toHaveLength(2)
    expect(metas[0].sessionId).toBe(recent.sessionId)
    expect(metas[0].title).toBe('新对话')
    expect(metas[1].sessionId).toBe(old.sessionId)
    expect(metas[1].title).toBe('旧对话')
    expect(metas[1].messageCount).toBe(0)
  })

  it('listSessionMetas 在无会话时返回空数组', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    const project = buildProject(fs)

    const metas = await listSessionMetas(project)
    expect(metas).toEqual([])
  })

  it('listSessionMetas 跳过解析失败的损坏文件', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    const project = buildProject(fs)

    const good = createChatSession('proj-1')
    good.title = '正常会话'
    await saveSession(project, good)

    // 写一个损坏的会话文件
    await writeRawText(project, buildSessionFilePath('corrupt-session'), '{ not valid json')

    const metas = await listSessionMetas(project)
    expect(metas).toHaveLength(1)
    expect(metas[0].sessionId).toBe(good.sessionId)
  })

  it('buildSessionFilePath / SESSIONS_DIR 路径约定正确', () => {
    expect(SESSIONS_DIR).toBe('.novel/sessions')
    expect(buildSessionFilePath('session-abc')).toBe('.novel/sessions/session-abc.json')
  })

  it('inbox 随会话 JSON 落盘往返（刷新后队列还在）；旧会话无 inbox 字段时读出为 undefined（视为空队列）', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    const project = buildProject(fs)

    // 带收件箱的会话：落盘 → 读回，队列原样保留
    const session = createChatSession('proj-1')
    session.inbox = {
      nextTurn: [{ id: 'q1', text: '排队任务', quote: '引用', at: '2026-09-19T10:00:00.000Z' }],
      nextStep: [{ id: 'q2', text: '插话任务', at: '2026-09-19T10:00:01.000Z' }],
    }
    await saveSession(project, session)

    const loaded = await loadSession(project, session.sessionId)
    expect(loaded!.inbox).toEqual(session.inbox)

    // 旧会话 JSON（无 inbox 字段）：读出为 undefined，不报错、不迁移
    const legacy = createChatSession('proj-1')
    const legacyText = JSON.stringify(legacy, null, 2)
    expect(legacyText).not.toContain('inbox')
    await writeRawText(project, buildSessionFilePath(legacy.sessionId), legacyText)

    const loadedLegacy = await loadSession(project, legacy.sessionId)
    expect(loadedLegacy).not.toBeNull()
    expect(loadedLegacy!.inbox).toBeUndefined()
  })

  it('changeLedger 随会话 JSON 落盘往返（重载后每轮面板数据还在）；旧会话无此字段读出为 undefined', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    const project = buildProject(fs)

    const session = createChatSession('proj-1')
    session.changeLedger = [
      {
        id: 'change-1',
        runId: 'run-1',
        at: '2026-09-19T10:00:00.000Z',
        change: { type: 'created', path: 'chapters/第001章-初遇.txt' },
        diff: { oldText: '', newText: '第一章内容', linesAdded: 1, linesRemoved: 0 },
      },
      {
        id: 'change-2',
        runId: 'run-1',
        at: '2026-09-19T10:01:00.000Z',
        change: { type: 'renamed', fromPath: 'chapters/a.txt', toPath: 'chapters/b.txt' },
      },
    ]
    await saveSession(project, session)

    const loaded = await loadSession(project, session.sessionId)
    expect(loaded!.changeLedger).toEqual(session.changeLedger)

    // 旧会话无 changeLedger：undefined，不报错
    const legacy = createChatSession('proj-1')
    await writeRawText(project, buildSessionFilePath(legacy.sessionId), JSON.stringify(legacy, null, 2))
    const loadedLegacy = await loadSession(project, legacy.sessionId)
    expect(loadedLegacy!.changeLedger).toBeUndefined()
  })
})

// ---------- 测试夹具：存储包的内存目录当磁盘 ----------

function buildProject(fs: Directory): ProjectSnapshot {
  return {
    id: 'test-project',
    name: 'Test Novel',
    rootName: 'novel',
    fs,
    config: {
      project: { name: 'Test Novel', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    } as ProjectSnapshot['config'],
    manifest: {
      projectId: 'test-project',
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    },
    tree: [],
    metadata: {} as ProjectSnapshot['metadata'],
  }
}

/** 直接写一个会话对象（不经 saveSession 的 updatedAt 刷新），用于构造固定时间戳的旧会话 */
async function writeSessionRaw(project: ProjectSnapshot, session: ReturnType<typeof createChatSession>) {
  await writeRawText(project, buildSessionFilePath(session.sessionId), JSON.stringify(session, null, 2))
}

/** 直接往项目目录里写一个文本文件：绕开 saveSession 等引擎入口，但走的仍是目录对象。 */
async function writeRawText(project: ProjectSnapshot, path: string, content: string) {
  await project.fs.writeText(path, content)
}
