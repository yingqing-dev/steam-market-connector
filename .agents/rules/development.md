# 开发与验证

- 运行时版本锁定在 `.mise.toml` 与 `package.json` 的 `packageManager`（`bun@1.5.0`）。
- **目录约定**：
  - `src/` 只放源码，禁止在 `src/` 内放置 `*.test.ts`；
  - `tests/` 集中存放全部单元、联调与全局一致性测试（含 `tests/consistency.test.ts`）；
  - `skills/steam-market-connector/` 为仓库随附的 Agent Skill 正本。
- **单一核心与无惊喜守护进程**：不在 `src/cli.ts` 复制鉴权、费率、会话或交易逻辑；离线命令（`fee` / `doctor`）直接运行，有会话命令连不上服务时清晰报错，绝不偷偷拉起后台。
- **版本号单一来源**：以 `package.json` 为准（通过 `src/version.ts` 导入），同步更新 `README.md` 中的 `当前版本：**x.y.z**`；`0.1.x` 早期阶段只升补丁号。
- **提交前必跑**：`bun run check` 与 `bun test`。`tests/consistency.test.ts` 会自动校验版本一致性与 MCP/CLI 工具 1:1 对齐。
- **与 CI 对齐**：`bun run check` 调用 Bun 内置类型检查器。对 `src/`、`scripts/` 和 `tests/` 运行 `bun run fmt:check` 与 `bun run lint`（零警告），需要格式化时用 `bun run fmt`。除普通测试外，运行 `bun run test:aot` 验证 AOT 兼容性，`bun run build:aot` 生成当前平台的精简版 CLI。
