# 架构速查

完整说明见 [docs/architecture.md](../docs/architecture.md) 与 [docs/tools.md](../docs/tools.md)。

- **入口层**：`src/index.ts`（HTTP / stdio Server）、`src/cli.ts`（薄 CLI 客户端，经 MCP HTTP 调同一核心；`fee` / `doctor` 可离线直跑）。
- **核心装配**：`src/app.ts`（`UserStore`、`SessionManager`、`LoginManager`、`PlanStore`）。
- **存储层**：Bun 自带 SQLite（`src/storage/database.ts`），包含 `users`、`tokens`、`trade_plans` 与可选加密会话表 `encrypted_sessions`（`src/storage/session-vault.ts`）。
- **Steam 适配**：`src/steam/`（`accept-encoding: identity` 防 429、`marketKey` 回查匹配、毫秒级 `QueryMyHistory` 解析）。
- **运维脚本**：`scripts/admin.ts`（用户/Token/Steam ID）、`scripts/install-local.ts`（`bun run link` 双挂 CLI 与 Skill）。
