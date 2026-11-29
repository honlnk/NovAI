# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

NovAI 是一个面向长篇小说创作的 AI 工作站。核心理念：一个文件夹就是一个小说项目，AI 通过文件工具（而非聊天流）操作章节和素材。产品定位更接近 Claude Code / Vibe Coding 的 Agent 交互模型，而非传统聊天应用。

## Commands

```bash
pnpm dev          # 启动开发服务器 (Vite)
pnpm build        # 类型检查 + 构建 (vue-tsc --noEmit && vite build)
pnpm test         # 运行所有测试 (vitest run)
pnpm typecheck    # TypeScript 类型检查 (tsc --build)
pnpm --filter @novai/core typecheck   # 单包类型检查（@novai/app、@novai/storage 同理）
```

运行单个测试文件：
```bash
pnpm exec vitest run packages/core/src/core/tools/file-tools/file-tools.test.ts
```

## Architecture

pnpm monorepo，三个包：

```
packages/app      @novai/app      → Vue 3 前端 (Vite + Pinia + Vue Router + Tailwind CSS 4)
packages/core     @novai/core     → 业务逻辑层（无框架依赖，纯 TypeScript）
packages/storage  @novai/storage  → 存储层（文件读写、目录选择、权限、最近项目记录；无框架依赖，同样无构建步骤）
```

**数据流：** `Vue Component → Pinia Store → Service → Core Domain`

- **packages/app/src/stores/** — 三个 Pinia store：`project`（项目/文件状态）、`chat`（Agent 会话/事件流）、`settings`（配置/模型）
- **packages/core/src/services/** — Service 层桥接 core 类型和 UI 视图类型，管理内存中的项目运行时注册表
- **packages/core/src/core/agent/** — Agent 循环：组装消息 → LLM 流式调用 → 解析 tool_calls → 执行工具 → 循环（最多 8 轮）
- **packages/core/src/core/tools/** — 7 个文件工具（ReadFile/EditFile/CreateFile/RenameFile/DeleteFile/ListDirectory/FindFiles），全部经存储层的目录对象读写（底层是浏览器 File System Access API）；Agent 额外暴露 `RagSearch` 作为只读检索工具
- **packages/core/src/core/rag/** — RAG 管线（IndexedDB 记录 + 手写 cosineSimilarity 的过渡召回，已接入可选 Rerank；正式 Orama 召回待补齐）

## Key Patterns

- **文件工具状态保护：** EditFile 要求先 ReadFile，文件变更后拒绝编辑（防陈旧写入）。测试覆盖了这些场景。
- **API 代理：** Vite dev server 内置 `/api-proxy` 中间件，通过 `x-target-base` header 转发请求到 LLM/Embedding API，解决浏览器 CORS 限制。
- **@novai/core 无构建步骤：** app 直接通过源码导入 core（见 core/package.json exports map），不需要先构建 core。
- **存储边界：** 目录句柄、目录选择器、权限查询只出现在 `@novai/storage` 里；core 只有接缝模块 `src/core/fs/storage.ts` 可以导入存储包（core 的测试文件同样只能从存储包的唯一入口导入），app 不依赖存储包。这几条边界由守卫测试 `packages/core/src/core/fs/storage-boundary.test.ts` 按源码文本守住。
- **Agent 事件流：** AgentService 发出 `AgentUiEvent` 流供 UI 消费，实现流式响应展示。
- **Agent LLM fallback：** 流式 tool_calls 解析异常或流式响应空闲超时时，会回退到非流式请求；相关行为已有 Vitest 覆盖。

## Commit Convention

格式：`type(scope): 中文说明`

- scope 必填，限定值：`app`, `build`, `ci`, `config`, `deps`, `docs`, `git`, `layout`, `other`, `project`, `router`, `store`, `style`, `test`, `ui`, `view`
- 说明必须包含中文字符
- 由 husky + commitlint 在 commit-msg 钩子中自动校验
- header 最大 108 字符

## Runtime Requirements

- Node.js 18+, pnpm 10+
- 浏览器需支持 File System Access API（仅 Chromium）
- `docs/` 是 git submodule，指向 NovAI-document 仓库；文档按 `product/`、`architecture/`、`decisions/`、`project/` 分层维护
