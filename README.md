# Steam Market Connector

当前版本：**0.1.14** · 开源协议：[MIT](LICENSE)

基于 Bun 的多用户 **Steam 社区市场 AI 连接器**。通过**唯一核心引擎**同时暴露 **MCP** 与 **CLI** 两种入口，内置分级 Bearer Token 鉴权、会话隔离（默认纯内存，可选加密持久化）以及两段式可审计交易计划。

## 先选一种使用模式

大部分用户只需要选**其中一种**，三种模式共用同一套核心逻辑，不会把不需要的后台服务强加给你：

| 模式 | 适合谁 | 需要常驻后台服务吗？ | 启动命令 |
| --- | --- | --- | --- |
| **CLI 模式** | 终端用户、Shell 脚本、会话中途未挂载 MCP 的 Agent | 离线命令（`fee` / `doctor`）**不需要**；会话命令连接已有服务（绝不偷偷拉起后台） | `steam-market ...` / `bun run cli -- ...` |
| **MCP stdio 模式** | Claude Desktop、Cursor 等自带进程托管的宿主 | **不需要**（宿主按需拉起与退出） | `bun run stdio` |
| **Server 模式**（HTTP MCP） | 多用户部署、长期挂着 Steam 会话、多人/多端共用 | **需要**（可手动运行或配 `launchd` / `systemd`） | `bun run start` |

## 环境要求

- Bun 1.5+
- 可访问 Steam 社区市场的账号
- 能连通 `steamcommunity.com` 的网络环境（中国大陆通常需要代理）

## 快速开始

```sh
bun install --frozen-lockfile --ignore-scripts

# 可选：一键挂载全局 `steam-market` 命令，并把配套 Agent Skill 软链到 ~/.agents/skills/
bun run link
# 说明：请用 `bun run link` 而非裸 `bun link`（后者不会自动软链 Skill；它不会覆盖 Bun 原生 `bun link`）。
# `bun run link` 指向当前目录的代码（在其他克隆/worktree 再次执行会覆盖软链）；
# 运行 `steam-market` 时的 Bun 版本则取决于执行命令时所在目录的 PATH / mise 环境（#!/usr/bin/env bun）。

# 创建用户与带交易权限的 Token（注意妥善保存，文件权限 0600）
bun run admin -- user create \
  --name yingqing \
  --scope read,trade \
  --token-label local \
  --token-out "$HOME/.config/steam-market-connector/token"

# 仅在使用 Server 模式 / 远程 CLI 模式时启动（默认 127.0.0.1:8787）
bun run start
```

健康检查：`GET http://127.0.0.1:8787/health`  
MCP 端点：`http://127.0.0.1:8787/mcp`

## CLI 用法

CLI 自动读取 `STEAM_CONNECTOR_TOKEN` / `STEAM_CONNECTOR_URL`，或 `~/.config/steam-market-connector/token`。

```sh
# 离线可用——不需要启动服务，也不需要 Token
steam-market fee 555
steam-market doctor --table

# 会话与行情查询（连接正在运行的 Server）
steam-market status
steam-market login-start --qr-out /tmp/steam-qr.png --qr-ascii
steam-market inventory --search "Recoil Case" --table
steam-market price "Recoil Case"
steam-market listings --table
steam-market trades --event sold --table

# 交易命令（需要 Token 具备 trade scope）
steam-market prepare-listing --market-hash-name "Recoil Case" --quantity 1 --buyer-pays-cents 185
steam-market execute <planId>
steam-market reconcile <planId> --wait   # 每 4 秒自动轮询手机确认结果（默认超时 180 秒）

# 通用逃生舱：调用任意已注册的 MCP 工具
steam-market tools
steam-market call steam_fee_calculate '{"buyerPaysCents":555}'
```

未执行 `bun run link` 时，将 `steam-market` 替换为 `bun run cli --` 即可。

## MCP 用法

### Streamable HTTP（Server 模式）

```json
{
  "url": "http://127.0.0.1:8787/mcp",
  "headers": {
    "Authorization": "Bearer <token>"
  }
}
```

### Stdio（无需常驻后台）

```sh
STEAM_MCP_TOKEN="$(cat "$HOME/.config/steam-market-connector/token")" bun run stdio
```

## 工具一览

| MCP 工具 | CLI 子命令 | 权限 | 说明 |
| --- | --- | --- | --- |
| `steam_session_status` | `status` | 已认证 | 查看当前用户、绑定 Steam ID、会话与扫码状态 |
| `steam_login_start` | `login-start` | 已认证 | 发起手机扫码登录（CLI 支持 `--qr-out` 存图与 `--qr-ascii` 终端打印） |
| `steam_login_status` | `login-status` | 已认证 | 轮询扫码登录状态 |
| `steam_login_cancel` | `login-cancel` | 已认证 | 取消进行中的扫码登录 |
| `steam_attach_session` | `attach` | 已认证 | 挂载现有 Steam 社区 Cookie 会话 |
| `steam_logout` | `logout` | 已认证 | 退出会话并清理待执行计划与持久化密文 |
| `steam_inventory` | `inventory` | 已认证 | 查询库存资产（支持多条件过滤） |
| `steam_item_price` | `price` | 已认证 | 价格概览 + 盘口直查 |
| `steam_order_book` | `book` | 已认证 | 买卖深度（支持物品名、assetId 或 `itemNameId`） |
| `steam_price_history` | `history` | 已认证 | 历史成交中位价与成交量 |
| `steam_trade_history` | `trades` | 已认证 | 市场成交历史（支持分页与过滤） |
| `steam_my_listings` | `listings` | 已认证 | 当前在售挂单 |
| `steam_wallet_balance` | `balance` | 已认证 | 查询 Steam 钱包现金余额（SQLite 缓存 60s，`--fresh` 强刷） |
| `steam_trade_offers` | `trade-offers` | 已认证 | 查询玩家间交易报价历史/来源渠道（SQLite 缓存 5m） |
| `steam_account_history` | `account-history` | 已认证 | 查询 Steam 钱包购买流水（SQLite 缓存 5m） |
| `steam_game_price` | `game-price` | 免登录 / 已认证 | 搜索 Steam 商店游戏价格（公开 Client，缓存 10m） |
| `steam_game_details` | `game-details` | 免登录 / 已认证 | 读取游戏详情、折扣率与发行商（公开 Client，缓存 10m） |
| `steam_featured` | `featured` | 免登录 / 已认证 | Steam 特惠 / 热销榜单（公开 Client，缓存 10m） |
| `steam_player_count` | `players` | 免登录 / 已认证 | Steam 游戏实时在线人数（公开 Client，缓存 60s） |
| `steam_fee_calculate` | `fee` | CLI 离线免权 / MCP 已认证 | 本地手续费估算 |
| `steam_sell_plan` | `sell-plan` | 已认证 | 汇总可交易库存与当前价格（只读） |
| `steam_prepare_listing` | `prepare-listing` | `trade` | 按实时费率生成上架计划（5 分钟有效） |
| `steam_prepare_update` | `prepare-update` | `trade` | 生成改价计划 |
| `steam_prepare_cancel` | `prepare-cancel` | `trade` | 生成撤单计划 |
| `steam_execute_plan` | `execute` | `trade` | 实时复核并立即执行计划 |
| `steam_dismiss_plan` | `dismiss` | `trade` | 放弃未执行计划 |
| `steam_pending_plans` | `pending` | 已认证 | 查看待执行计划 |
| `steam_plan_status` | `plan` | 已认证 | 查看单个或近期计划状态 |
| `steam_reconcile` | `reconcile` | 已认证 | 回查核对挂单状态（不重复提交） |

> 注意：计划状态 `verified` 仅代表已在 Steam 在售列表核对到挂单，**不代表已成交**；成交记录请查询 `steam_trade_history`（`steam-market trades --event sold`）。Steam 要求手机令牌确认时，计划停留在 `awaiting_guard`，确认后调用 `reconcile` 核对。

## 管理 CLI

`bun run admin` 仅负责用户、Token 与 Steam ID 绑定管理：

```sh
bun run admin -- user create --name alice --scope read,trade --token-out /path/to/token
bun run admin -- user list
bun run admin -- user link-steam <user-id> --steam-id <steam-id>
bun run admin -- user unlink-steam <user-id>
bun run admin -- token create --user <user-id> --scope read --token-out /path/to/token
bun run admin -- token list --user <user-id>
bun run admin -- token revoke <token-id>
```

## 安全模型

- 服务默认仅绑定 `127.0.0.1`；若需远程多用户访问，请在前方配置 TLS 与访问控制。
- Token 在 SQLite 中仅保存 SHA-256 哈希；只给需要下单的调用方授予 `trade` scope。
- Steam 会话 Cookie **默认仅驻留内存**，绝不写入日志或报错。如需重启自动恢复会话，可显式设置环境变量 `STEAM_CONNECTOR_SESSION_KEY` 启用现有 SQLite 中的 AES-256-GCM 加密持久化表 `encrypted_sessions`；退出登录时立即删除密文。
- Steam 自身的手机令牌确认仍是最终的人类确认边界。

## 容器 / Dokploy 部署（Server 模式）

仓库内置 `Dockerfile`（基于 `oven/bun:1.5.0`，非 root `USER bun`，端口 `8787`，数据卷 `/app/data`）与 `docker-compose.yml`：

- 在 **Dokploy** 中直接选用本仓库的 Dockerfile 或 Compose 部署，持久化挂载 `/app/data`。
- 如需重启/重建后自动恢复会话，在环境变量中配置 `STEAM_CONNECTOR_SESSION_KEY`。
- 如部署节点需要代理访问 `steamcommunity.com`，按需配置 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`。

## 开发与验证

```sh
bun run check   # TypeScript 类型检查
bun test        # 单元测试、MCP HTTP 联调、CLI 与全局一致性测试
```

更多细节见 [docs/architecture.md](docs/architecture.md)、[docs/tools.md](docs/tools.md) 与 [AGENTS.md](AGENTS.md)。
