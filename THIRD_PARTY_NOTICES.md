# 第三方组件声明

本仓库包含来自下列第三方项目的组件，按其原始许可在此登记。

## ZCode

- 来源：ZCode 仓库（本机参照副本路径 `/Users/honlnk/project/ZCode`；上游以该项目的官方发布为准）。
- 许可：Apache License, Version 2.0。
- 版权：Copyright Z.AI Co., Ltd。
- 官方许可文本：http://www.apache.org/licenses/LICENSE-2.0

### 引入内容与改动说明

| 引入内容 | 本仓库位置 | 来源位置 | 改动说明 |
| :-- | :-- | :-- | :-- |
| 内置模型目录数据（修订号 44，获取日期 2026-11-30，sha256 `2af7b0cac658e9507413f5b1f5f9754e17c18fd29745522592d8b6ae699030ab`） | `packages/core/src/core/model-catalog/zcode-builtin.json` | `config/provider/zcode-builtin.json` | 无改动，逐字节一致；更新方式为整文件替换（决策 D1） |
| 选项映射表达式求值器（tokenizer / parser / compiler / evaluator / merge-patch / option-maps / types / index） | `packages/core/src/core/model-catalog/option-map/` | `packages/model-option-map/src/` | 逐字移植；仅去掉 import 的 `.js` 扩展名以适配本仓库的模块解析，`Object.hasOwn` 改为等价的 `Object.prototype.hasOwnProperty.call`（本仓库 TypeScript lib 为 ES2020），各文件头部注明来源与改动点 |
| 规则匹配与叠加语义 | `packages/core/src/core/model-catalog/model-config-rules.ts`、`config-overlay.ts` | `packages/provider/src/config/model-config.ts`、`packages/provider/src/config-overlay.ts` | 按语义移植并简化：只保留 NovAI 用到的四类规则解析，配置以纯 JSON 表达，校验按本仓库决策 D4 手写，不使用 zod |

Apache License 2.0 要求的声明：本文件所列组件「按现状」提供，不含任何担保；原始项目的 NOTICE 内容随来源仓库保留，此处未改动其法律声明。
