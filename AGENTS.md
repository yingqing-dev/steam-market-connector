# 项目协作规范

本仓库是 `steam-market-connector`（Steam 社区市场 AI 连接器）：以**唯一核心引擎**同时暴露 **MCP**（Streamable HTTP / stdio）与 **薄 CLI**（`src/cli.ts`），底层使用 Bun 自带 SQLite。

- 遵循用户级通用规则；保持最小改动，保留已有有效注释与文档。重大改动先只读调查、对齐方案后再实施；破坏性操作先确认。
- 修改前按需查阅：[架构速查](.agents/architecture.md)、[开发与验证](.agents/rules/development.md)、[安全与会话](.agents/rules/security.md)、[发布与部署](.agents/rules/release.md)。
- 本地挂载全局 CLI 与 Skill **必须用 `bun run link`，不要用裸 `bun link`**（不会覆盖 Bun 原生 `bun link`；裸 `bun link` 不会软链 Skill）。
- macOS 不运行本地 Docker；如需构建或验证容器镜像，在 Windows WSL2 宿主机（`ssh wsl-dev`）或 Dokploy 上执行。
- 严禁提交 `data/`、`*.sqlite*`、`.env`、Token、Cookie 或真实账号/挂单记录。
- **文档分工（严禁混写）**：
  - `README.md` **只面向人类读者**，保持简洁清爽的产品介绍、场景与导航；**禁止往里堆长串 CLI 参数表、环境变量手册或内部实现细节**。
  - `docs/tools.md` 与 `skills/steam-market-connector/SKILL.md` 面向干活的 Agent 与查参数的开发者，放完整命令、参数与工作流规则。
  - `AGENTS.md` 与 `.agents/` 面向改代码的 Agent，放架构边界与工程规范。
- 提交前执行 `bun run check` 与 `bun test`，如实报告验证结果与未覆盖范围。
