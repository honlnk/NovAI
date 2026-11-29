import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory, createMemoryStorage } from '@novai/storage'

import {
  createBlankSkill,
  deleteSkill,
  importSkills,
  listSkills,
  prepareSkillImport,
  releaseSkillImport,
  SkillFolderExistsError,
  SkillImportScanError,
  SkillImportSourceExpiredError,
  SkillNotFoundError,
} from './skill-service'
import { setRuntimeProject } from './project-runtime'
import { setStorage, type Directory } from '../core/fs/storage'
import type { ProjectSnapshot } from '../types/project'

/* ---------- 测试基建：项目根目录是存储包的内存目录 ---------- */

const PROJECT_ID = 'skill-service-test'

let root: Directory

function project(): ProjectSnapshot {
  return {
    id: PROJECT_ID,
    name: 'Test Project',
    rootName: 'novel',
    fs: root,
    config: {} as ProjectSnapshot['config'],
    manifest: {} as ProjectSnapshot['manifest'],
    tree: [],
    metadata: {} as ProjectSnapshot['metadata'],
  }
}

/** 往项目里写入文件（自动建中间目录）。 */
async function seedFile(path: string, content: string): Promise<void> {
  await root.writeText(path, content)
}

/** 读取项目里的文本文件；不存在（或路径是目录）返回 null。 */
async function readFile(path: string): Promise<string | null> {
  if ((await root.stat(path))?.kind !== 'file') {
    return null
  }
  return root.readText(path)
}

function skillMd(description: string, name?: string): string {
  const frontmatterName = name === undefined ? '' : `name: ${name}\n`
  return `---\n${frontmatterName}description: ${description}\n---\n\n# 技能\n\n正文`
}

beforeEach(() => {
  root = createMemoryDirectory({ name: 'novel' })
  setRuntimeProject(project())
  setStorage(createMemoryStorage())
})

afterEach(() => {
  setStorage(undefined)
  // 撤掉测试里装在目录对象上的替身（手机版 Chrome 的删除行为）
  vi.restoreAllMocks()
})

/* ---------- listSkills ---------- */

describe('listSkills', () => {
  it('无 skills/ 目录：技能与 broken 都为空，不报错', async () => {
    const view = await listSkills(PROJECT_ID)

    expect(view.skills).toEqual([])
    expect(view.broken).toEqual([])
  })

  it('合格技能：名称、描述、目录、清单与 whenToUse 齐全', async () => {
    await seedFile('skills/去AI味/SKILL.md', `---\nname: 去AI味\ndescription: 去掉机器味\nwhen_to_use: 润色时\n---\n\n正文`)
    await seedFile('skills/去AI味/references/词表.md', '词表内容')

    const view = await listSkills(PROJECT_ID)

    expect(view.skills).toHaveLength(1)
    const skill = view.skills[0]
    expect(skill.name).toBe('去AI味')
    expect(skill.description).toBe('去掉机器味')
    expect(skill.whenToUse).toBe('润色时')
    expect(skill.directory).toBe('skills/去AI味')
    expect(skill.skillFilePath).toBe('skills/去AI味/SKILL.md')
    expect(skill.files).toEqual([{ path: 'references/词表.md', size: expect.any(Number), kind: 'text' }])
    expect(skill.warnings).toEqual([])
    expect(view.broken).toEqual([])
  })

  it('frontmatter name 与文件夹名不一致：displayName 副标 + warning 归到技能行', async () => {
    await seedFile('skills/去AI味/SKILL.md', skillMd('去掉机器味', 'remove-ai-flavor'))

    const view = await listSkills(PROJECT_ID)

    expect(view.skills[0].displayName).toBe('remove-ai-flavor')
    expect(view.skills[0].warnings).toHaveLength(1)
    expect(view.skills[0].warnings[0].code).toBe('skill_name_mismatch')
    expect(view.broken).toEqual([])
  })

  it('缺 description 的技能：进 broken，人话原因指向修复动作，SKILL.md 可点开', async () => {
    await seedFile('skills/坏技能/SKILL.md', `---\nname: 坏技能\n---\n\n正文`)

    const view = await listSkills(PROJECT_ID)

    expect(view.skills).toEqual([])
    expect(view.broken).toHaveLength(1)
    expect(view.broken[0].name).toBe('坏技能')
    expect(view.broken[0].directory).toBe('skills/坏技能')
    expect(view.broken[0].reason).toContain('缺少描述')
    expect(view.broken[0].reason).toContain('description')
    expect(view.broken[0].skillFilePath).toBe('skills/坏技能/SKILL.md')
  })

  it('frontmatter 未闭合：broken 原因写明修复方式', async () => {
    await seedFile('skills/断头/SKILL.md', `---\nname: 断头\ndescription: 没有闭合的技能`)

    const view = await listSkills(PROJECT_ID)

    expect(view.skills).toEqual([])
    expect(view.broken).toHaveLength(1)
    expect(view.broken[0].code).toBe('skill_invalid_frontmatter')
    expect(view.broken[0].reason).toContain('闭合')
  })

  it('好坏技能并存：一个坏技能不阻塞他者，warning 与 broken 并存', async () => {
    await seedFile('skills/好技能/SKILL.md', skillMd('正常技能', '好技能-renamed'))
    await seedFile('skills/坏技能/SKILL.md', `---\n---\n\n正文`)

    const view = await listSkills(PROJECT_ID)

    expect(view.skills).toHaveLength(1)
    expect(view.skills[0].warnings).toHaveLength(1)
    expect(view.broken).toHaveLength(1)
  })
})

/* ---------- createBlankSkill ---------- */

describe('createBlankSkill', () => {
  it('新建：写模板 SKILL.md，frontmatter name 与 description 就位', async () => {
    await createBlankSkill(PROJECT_ID, '文风仿写')

    const content = await readFile('skills/文风仿写/SKILL.md')
    expect(content).toContain('name: 文风仿写')
    expect(content).toContain('description: 一句话说明这个技能做什么、什么时候该用')
    expect(content).toContain('# 文风仿写')
    expect(content).toContain('## 方法步骤')
  })

  it('重名：报 SkillFolderExistsError，不覆盖既有技能', async () => {
    await seedFile('skills/去AI味/SKILL.md', skillMd('原文'))
    await expect(createBlankSkill(PROJECT_ID, '去AI味')).rejects.toBeInstanceOf(SkillFolderExistsError)

    expect(await readFile('skills/去AI味/SKILL.md')).toContain('原文')
  })

  it('非法名（空 / 含 / / 点开头）：教学式报错', async () => {
    await expect(createBlankSkill(PROJECT_ID, '  ')).rejects.toThrow('技能名不合法')
    await expect(createBlankSkill(PROJECT_ID, 'a/b')).rejects.toThrow('技能名不合法')
    await expect(createBlankSkill(PROJECT_ID, '.隐藏')).rejects.toThrow('技能名不合法')
  })
})

/* ---------- prepareSkillImport / importSkills ---------- */

describe('prepareSkillImport 与 importSkills', () => {
  /** 让目录选择器交出这个来源。 */
  function pickSource(source: Directory): void {
    setStorage(createMemoryStorage({ pick: () => source }))
  }

  /** 作者选中的外部文件夹。 */
  function makeSource(files: Record<string, string> = {}): Directory {
    return createMemoryDirectory({ name: '外部技能集', files })
  }

  /** 准备一个单技能来源，返回来源编号。 */
  async function prepareSingle(files: Record<string, string>): Promise<string> {
    pickSource(makeSource(files))
    return (await prepareSkillImport(PROJECT_ID))!.sourceId
  }

  it('单技能来源：根下有 SKILL.md，mode single、候选为根名；界面只拿到编号', async () => {
    pickSource(makeSource({ 'SKILL.md': skillMd('单技能') }))

    const preparation = await prepareSkillImport(PROJECT_ID)

    expect(preparation).toMatchObject({
      sourceName: '外部技能集',
      mode: 'single',
      candidates: [{ folderName: '外部技能集', hasConflict: false }],
    })
    expect(preparation!.sourceId).toMatch(/^skill-import-/)
    // 目录留在引擎里，不随结果外泄
    expect(Object.keys(preparation!)).toEqual(['sourceId', 'sourceName', 'mode', 'candidates'])
  })

  it('用户在目录选择器里点了取消：返回 null', async () => {
    expect(await prepareSkillImport(PROJECT_ID)).toBeNull()
  })

  it('目录选择器自己出错（不是取消）：原样抛出，不当成取消吞掉', async () => {
    setStorage(createMemoryStorage({
      pick: () => {
        throw new Error('选择器打不开')
      },
    }))

    await expect(prepareSkillImport(PROJECT_ID)).rejects.toThrow('选择器打不开')
  })

  it('合集来源：列出全部含 SKILL.md 的一级子文件夹，已存在的标冲突，隐藏文件夹不算', async () => {
    await seedFile('skills/去AI味/SKILL.md', skillMd('已有'))
    pickSource(makeSource({
      '去AI味/SKILL.md': skillMd('外部同名'),
      '文风仿写/SKILL.md': skillMd('外部新技能'),
      '不是技能/说明.txt': '没有 SKILL.md 的子文件夹',
      '.git/SKILL.md': skillMd('隐藏文件夹里的不算'),
    }))

    const preparation = await prepareSkillImport(PROJECT_ID)

    expect(preparation!.mode).toBe('collection')
    const byName = new Map(preparation!.candidates.map((c) => [c.folderName, c]))
    expect(byName.get('去AI味')?.hasConflict).toBe(true)
    expect(byName.get('文风仿写')?.hasConflict).toBe(false)
    expect(byName.has('不是技能')).toBe(false)
    expect(byName.has('.git')).toBe(false)
  })

  it('缺 SKILL.md 导入：报「没有找到技能包」', async () => {
    pickSource(makeSource({ '空文件夹/其他.md': '内容' }))

    await expect(prepareSkillImport(PROJECT_ID)).rejects.toBeInstanceOf(SkillImportScanError)
  })

  it('单技能导入：整体复制为 skills/<根名>/，子目录与脚本原样复制，点开头的文件不带进来', async () => {
    const sourceId = await prepareSingle({
      'SKILL.md': skillMd('单技能'),
      'references/词表.md': '词表',
      'scripts/run.py': 'print(1)',
      '.DS_Store': '系统垃圾',
    })

    const outcome = await importSkills(PROJECT_ID, sourceId, ['外部技能集'])

    expect(outcome.imported).toEqual(['外部技能集'])
    expect(outcome.skipped).toEqual([])
    expect(await readFile('skills/外部技能集/SKILL.md')).toContain('单技能')
    expect(await readFile('skills/外部技能集/references/词表.md')).toBe('词表')
    expect(await readFile('skills/外部技能集/scripts/run.py')).toBe('print(1)')
    expect(await readFile('skills/外部技能集/.DS_Store')).toBeNull()
  })

  it('合集导入：勾选项逐个复制，同名跳过不覆盖，未勾选不复制', async () => {
    await seedFile('skills/去AI味/SKILL.md', skillMd('项目原有'))
    pickSource(makeSource({
      '去AI味/SKILL.md': skillMd('外部同名'),
      '文风仿写/SKILL.md': skillMd('新技能'),
      '节奏控制/SKILL.md': skillMd('未勾选'),
    }))
    const { sourceId } = (await prepareSkillImport(PROJECT_ID))!

    const outcome = await importSkills(PROJECT_ID, sourceId, ['去AI味', '文风仿写'])

    expect(outcome.imported).toEqual(['文风仿写'])
    expect(outcome.skipped).toEqual([{ folderName: '去AI味', reason: 'exists' }])
    expect(await readFile('skills/去AI味/SKILL.md')).toContain('项目原有')
    expect(await readFile('skills/文风仿写/SKILL.md')).toContain('新技能')
    expect(await readFile('skills/节奏控制/SKILL.md')).toBeNull()
  })

  it('导入后 listSkills 能看到导入的技能', async () => {
    const sourceId = await prepareSingle({ 'SKILL.md': skillMd('导入即生效') })

    await importSkills(PROJECT_ID, sourceId, ['外部技能集'])
    const view = await listSkills(PROJECT_ID)

    expect(view.skills.map((s) => s.name)).toEqual(['外部技能集'])
  })

  it('没有勾选任何候选：什么都不做，也不建 skills/ 目录', async () => {
    const sourceId = await prepareSingle({ 'SKILL.md': skillMd('单技能') })

    const outcome = await importSkills(PROJECT_ID, sourceId, [])

    expect(outcome).toEqual({ imported: [], skipped: [] })
    // 目录原样：项目根下什么都没建（连 skills/ 也没有）
    expect(await root.list('')).toEqual([])
  })

  it('来源编号失效（没登记过 / 已释放 / 别的项目的）：报 SkillImportSourceExpiredError，不复制', async () => {
    const sourceId = await prepareSingle({ 'SKILL.md': skillMd('单技能') })

    await expect(importSkills(PROJECT_ID, 'skill-import-没登记过', ['外部技能集']))
      .rejects.toBeInstanceOf(SkillImportSourceExpiredError)

    releaseSkillImport(sourceId)
    await expect(importSkills(PROJECT_ID, sourceId, ['外部技能集']))
      .rejects.toBeInstanceOf(SkillImportSourceExpiredError)

    const otherSourceId = await prepareSingle({ 'SKILL.md': skillMd('单技能') })
    setRuntimeProject({ ...project(), id: 'another-project' })
    await expect(importSkills('another-project', otherSourceId, ['外部技能集']))
      .rejects.toBeInstanceOf(SkillImportSourceExpiredError)

    expect(await readFile('skills/外部技能集/SKILL.md')).toBeNull()
  })

  it('同一个项目重新准备：上一个没释放的来源作废', async () => {
    const first = await prepareSingle({ 'SKILL.md': skillMd('第一份') })
    const second = await prepareSingle({ 'SKILL.md': skillMd('第二份') })
    expect(second).not.toBe(first)

    await expect(importSkills(PROJECT_ID, first, ['外部技能集']))
      .rejects.toBeInstanceOf(SkillImportSourceExpiredError)
    const outcome = await importSkills(PROJECT_ID, second, ['外部技能集'])

    expect(outcome.imported).toEqual(['外部技能集'])
    expect(await readFile('skills/外部技能集/SKILL.md')).toContain('第二份')
  })

  it('释放过的编号重复释放：无事发生', () => {
    expect(() => releaseSkillImport('skill-import-没登记过')).not.toThrow()
  })
})

/* ---------- deleteSkill ---------- */

describe('deleteSkill', () => {
  /**
   * 手机版 Chrome 模式的存储层：一次性递归删除非空目录报类型不匹配，回退为逐项清空再删
   * （单文件、空文件夹的删除正常）。回退在存储包的浏览器后端里，内存实现没有这个平台怪癖，
   * 这里在项目根目录上把整体效果模拟出来。
   */
  function usePhoneStyleRemove(): void {
    const remove = root.remove.bind(root)
    vi.spyOn(root, 'remove').mockImplementation(async (path, options) => {
      const nonEmptyDirectory =
        (await root.stat(path))?.kind === 'directory' && (await root.list(path)).length > 0
      if (options?.recursive && nonEmptyDirectory) {
        for (const entry of await root.list(path)) {
          await root.remove(`${path}/${entry.name}`, { recursive: true })
        }
        await remove(path)
        return
      }
      await remove(path, options)
    })
  }

  it('删除：整夹移除（含附属文件），不残留空目录', async () => {
    await seedFile('skills/去AI味/SKILL.md', skillMd('待删'))
    await seedFile('skills/去AI味/references/词表.md', '词表')

    await deleteSkill(PROJECT_ID, '去AI味')

    const view = await listSkills(PROJECT_ID)
    expect(view.skills).toEqual([])
    expect(view.broken).toEqual([])
  })

  it('技能不存在：报 SkillNotFoundError（可能已被 AI 删除）', async () => {
    await expect(deleteSkill(PROJECT_ID, '不存在')).rejects.toBeInstanceOf(SkillNotFoundError)
  })

  it('无 skills/ 目录：同样按不存在报错', async () => {
    await expect(deleteSkill(PROJECT_ID, '去AI味')).rejects.toBeInstanceOf(SkillNotFoundError)
  })

  it('手机版 Chrome（递归删除报类型不匹配）：回退逐项删除，技能照样删干净', async () => {
    usePhoneStyleRemove()
    await seedFile('skills/去AI味/SKILL.md', skillMd('待删'))
    await seedFile('skills/去AI味/references/词表.md', '词表')
    await seedFile('skills/保留/SKILL.md', skillMd('不动'))

    await deleteSkill(PROJECT_ID, '去AI味')

    expect(await readFile('skills/去AI味/SKILL.md')).toBeNull()
    expect(await readFile('skills/去AI味/references/词表.md')).toBeNull()
    // 同级的其它技能不受影响
    expect(await readFile('skills/保留/SKILL.md')).not.toBeNull()
    const view = await listSkills(PROJECT_ID)
    expect(view.skills.map((s) => s.name)).toEqual(['保留'])
  })

  it('手机版 Chrome：技能文件夹不存在时仍报 SkillNotFoundError', async () => {
    usePhoneStyleRemove()
    await seedFile('skills/保留/SKILL.md', skillMd('不动'))
    await expect(deleteSkill(PROJECT_ID, '不存在')).rejects.toBeInstanceOf(SkillNotFoundError)
  })
})
