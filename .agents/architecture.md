# 架构速查

完整说明见 [docs/architecture.md](../docs/architecture.md) 与 [docs/tools.md](../docs/tools.md)。

- **入口层**：`src/index.ts`（HTTP / stdio Server）、`src/cli.ts`（薄 CLI 客户端，默认经内存 MCP 调同一核心，显式 URL 使用 HTTP；`fee` 可离线直跑，`doctor` 分模式诊断）。
- **核心装配**：`src/app.ts`（`UserStore`、`SessionManager`、`LoginManager`、`PlanStore`）。
- **行情**：`src/domain/market-service.ts` 统一行情查询、限流与降级，`src/domain/market-analysis.ts` 只做统计。
- **存储层**：Bun 自带 SQLite（`src/storage/database.ts`），包含 `users`、`tokens`、`trade_plans` 与可选加密会话表 `encrypted_sessions`（`src/storage/session-vault.ts`）。
- **Steam 适配（双 Client 边界）**：
  - **公开 Client**：`src/steam/public-client.ts`（`PublicSteamClient`，免登录、零 Cookie：`storesearch`、`appdetails`、`featuredcategories`、`GetNumberOfCurrentPlayers`）。**不需要登录态的查询优先走这里。**
  - **账号 Client**：`src/steam/direct.ts`（`DirectMarket`，携带登录态：`inventory`、盘口直查、挂单、改价、撤单、对账，含 `accept-encoding: identity` 防 429 与 `marketKey` 回查匹配）。
- **运维脚本**：`scripts/admin.ts`（用户/Token/Steam ID）、`scripts/install-local.ts`（`bun run link` 双挂 CLI 与 Skill）。
