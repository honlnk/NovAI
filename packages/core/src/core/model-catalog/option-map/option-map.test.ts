import { describe, expect, it } from 'vitest'
import {
  compileModelOptionMap,
  compileRestrictedCel,
  tokenizeRestrictedCel,
  applyOrderedJsonMergePatches,
  RestrictedCelError,
  ModelOptionMapError,
} from './index'

/** 表达式求值器逐字兼容测试（D5）：语法构造、错误位置、补丁冲突、必须返回对象。 */

const compileReasoning = (source: string) => compileModelOptionMap(source, 'reasoningLevel')

describe('语法构造', () => {
  it('字面量：字符串、数字、布尔、null', () => {
    expect(compileRestrictedCel("'abc'", 'reasoningLevel').evaluate('x')).toBe('abc')
    expect(compileRestrictedCel('1.5', 'reasoningLevel').evaluate(1)).toBe(1.5)
    expect(compileRestrictedCel('true', 'reasoningLevel').evaluate(1)).toBe(true)
    expect(compileRestrictedCel('null', 'reasoningLevel').evaluate(1)).toBe(null)
  })

  it('变量与三元表达式', () => {
    const program = compileReasoning('reasoningLevel == "disabled" ? {} : { "reasoning_effort": reasoningLevel }')
    expect(program.evaluate('disabled')).toEqual({})
    expect(program.evaluate('low')).toEqual({ reasoning_effort: 'low' })
  })

  it('嵌套三元与逻辑运算', () => {
    const source = `reasoningLevel == "disabled" || reasoningLevel == "none"
      ? { "thinking": { "type": "disabled" } }
      : { "thinking": { "type": "enabled" }, "reasoning_effort": reasoningLevel == "enabled" ? "high" : reasoningLevel }`
    const program = compileReasoning(source)
    expect(program.evaluate('none')).toEqual({ thinking: { type: 'disabled' } })
    expect(program.evaluate('enabled')).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
    expect(program.evaluate('low')).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'low' })
  })

  it('对象与数组字面量、字符串拼接、算术与比较', () => {
    expect(compileRestrictedCel('{ "a": [1, 2, 3] }', 'reasoningLevel').evaluate(1)).toEqual({ a: [1, 2, 3] })
    expect(compileRestrictedCel("'prefix-' + reasoningLevel", 'reasoningLevel').evaluate('low')).toBe('prefix-low')
    expect(compileRestrictedCel('maxOutputTokens * 2', 'maxOutputTokens').evaluate(2048)).toBe(4096)
    expect(compileRestrictedCel('maxOutputTokens >= 8192', 'maxOutputTokens').evaluate(4096)).toBe(false)
    expect(compileRestrictedCel(
      '!(maxOutputTokens < 100) && maxOutputTokens != 0',
      'maxOutputTokens',
    ).evaluate(100)).toBe(true)
  })

  it('括号分组与一元负号', () => {
    expect(compileRestrictedCel('(1 + 2) * -3', 'reasoningLevel').evaluate(0)).toBe(-9)
  })

  it('字符串转义', () => {
    expect(compileRestrictedCel("'a\\n\\'b\\u0041'", 'reasoningLevel').evaluate(0)).toBe("a\n'bA")
  })

  it('求值结果冻结，输入必须是字符串或数字', () => {
    const result = compileReasoning('{ "a": { "b": 1 } }').evaluate('x')
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen((result as { a: unknown }).a)).toBe(true)
    expect(() => compileReasoning('{}').evaluate(true as unknown as string)).toThrow(RestrictedCelError)
  })
})

describe('编译错误与错误位置', () => {
  const expectError = (source: string, variable: 'reasoningLevel' | 'maxOutputTokens', messagePart: string, offset?: number) => {
    try {
      compileModelOptionMap(source, variable)
      throw new Error(`应当抛错：${source}`)
    } catch (error) {
      expect(error).toBeInstanceOf(RestrictedCelError)
      const celError = error as RestrictedCelError
      expect(celError.message).toContain(messagePart)
      if (offset !== undefined) expect(celError.offset).toBe(offset)
    }
  }

  it('不支持成员访问与函数调用', () => {
    expectError('reasoningLevel.trim()', 'reasoningLevel', 'member access is not supported', 14)
    expectError('foo(reasoningLevel)', 'reasoningLevel', 'function calls are not supported', 3)
    expectError('reasoningLevel("x")', 'reasoningLevel', 'function calls are not supported', 14)
  })

  it('未知标识符、非对象返回、空表达式', () => {
    expectError('other', 'reasoningLevel', 'unknown identifier "other"', 0)
    expectError('reasoningLevel', 'reasoningLevel', 'must return a JSON object')
    expectError('   ', 'reasoningLevel', 'must not be empty')
  })

  it('未闭合字符串与非法转义带偏移', () => {
    expectError("'abc", 'reasoningLevel', 'unterminated string literal', 0)
    expectError("'a\\q'", 'reasoningLevel', 'unsupported string escape \\q', 2)
  })

  it('对象键必须为字符串字面量、键不重复', () => {
    expectError('{ 1: 2 }', 'reasoningLevel', 'object keys must be string literals', 2)
    expectError("{ 'a': 1, 'a': 2 }", 'reasoningLevel', 'duplicate object key "a"', 10)
  })

  it('非 JSON 安全数字在编译期拒绝', () => {
    expectError('1e999', 'reasoningLevel', 'not JSON-safe', 0)
  })

  it('编译缓存：同一表达式重复编译返回同一程序', () => {
    expect(compileReasoning('{}')).toBe(compileReasoning('{}'))
  })
})

describe('JSON 合并补丁', () => {
  it('按序应用补丁，对象递归合并、null 删除', () => {
    const result = applyOrderedJsonMergePatches(
      { model: 'm', thinking: { type: 'enabled' }, legacy: 1 },
      [
        { option: 'reasoningLevel', patch: { thinking: { type: 'disabled' } } },
        { option: 'maxOutputTokens', patch: { max_tokens: 4096, legacy: null } },
      ],
    )
    expect(result).toEqual({ model: 'm', thinking: { type: 'disabled' }, max_tokens: 4096 })
  })

  it('写同一路径的两个补丁报冲突', () => {
    expect(() =>
      applyOrderedJsonMergePatches({ thinking: { type: 'enabled' } }, [
        { option: 'reasoningLevel', patch: { thinking: { type: 'disabled' } } },
        { option: 'maxOutputTokens', patch: { thinking: { type: 'enabled' } } },
      ]),
    ).toThrow(ModelOptionMapError)
    // 前缀重叠也算冲突（写 thinking 与写 thinking.type）
    expect(() =>
      applyOrderedJsonMergePatches({}, [
        { option: 'reasoningLevel', patch: { thinking: { type: 'disabled' } } },
        { option: 'maxOutputTokens', patch: { thinking: 1 } },
      ]),
    ).toThrow(/conflicting/)
  })

  it('输入请求体不被修改', () => {
    const body = { thinking: { type: 'enabled' } }
    applyOrderedJsonMergePatches(body, [{ option: 'reasoningLevel', patch: { extra: 1 } }])
    expect(body).toEqual({ thinking: { type: 'enabled' } })
  })
})

describe('必须返回对象', () => {
  it('条件表达式的两个分支都必须是对象', () => {
    expect(() => compileReasoning('reasoningLevel == "a" ? {} : 1')).toThrow(RestrictedCelError)
    expect(() => compileReasoning('reasoningLevel == "a" ? {} : {}')).not.toThrow()
  })

  it('求值期兜底与不受限的普通表达式', () => {
    // compileRestrictedCel 不限制返回类型，普通表达式可返回任意 JSON 值
    expect(compileRestrictedCel('reasoningLevel', 'reasoningLevel').evaluate('low')).toBe('low')
    expect(compileRestrictedCel('123', 'reasoningLevel').evaluate(0)).toBe(123)
  })
})

describe('分词器', () => {
  it('产出带偏移的 token 流，末尾为 eof', () => {
    const tokens = tokenizeRestrictedCel('{ "a": 1 }')
    expect(tokens[0]).toEqual({ kind: 'punctuation', value: '{', offset: 0, end: 1 })
    expect(tokens[tokens.length - 1]!.kind).toBe('eof')
  })

  it('不认识的字符报错并带偏移', () => {
    expect(() => tokenizeRestrictedCel('a @ b')).toThrow(/unsupported token "@"/)
  })
})
