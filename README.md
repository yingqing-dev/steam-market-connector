# Steam Market Connector

[![Release](https://img.shields.io/github/v/release/yingqing-dev/steam-market-connector?label=release)](https://github.com/yingqing-dev/steam-market-connector/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Bun 1.5+](https://img.shields.io/badge/bun-1.5%2B-black.svg)](https://bun.sh)
[![Docker GHCR](https://img.shields.io/badge/docker-ghcr.io-2496ED.svg)](https://github.com/yingqing-dev/steam-market-connector/pkgs/container/steam-market-connector)

当前版本：**0.1.18** · 开源协议：[MIT](LICENSE)

把 **Steam 社区市场与商店** 接入你的终端和 AI 助手。一个核心引擎，同时提供 **默认本地直跑的 CLI** 与 **多用户 MCP 服务（HTTP / stdio）**，让你和 AI 能安全地查价、挂单、改价、撤单、核对成交、以及搜游戏折扣。

## 它能帮你做什么

- **行情与走势**：实时盘口、价格概览、历史成交曲线（30 天内逐小时，更早逐日），概览限流时可用盘口和历史数据补充。支持成交量环比、盘口深度和个人挂单位置分析。
- **挂单管理**：两段式安全上架（本地零网络拦截 Steam 舍入空隙价）、批量阶梯挂单、原生改价、撤单、手机确认后自动对账。
- **账户与来源**：查询钱包余额、在售列表、市场成交历史、玩家间交易报价来源（区分“市场买入”和“平台交割/赠送”）。
- **商店公开数据（免登录）**：搜游戏价格、查游戏详情与折扣率、浏览当前特惠/热销榜、查实时在线人数。

## 怎么选使用方式

大部分人只需要选**一种**：

| 方式 | 适合谁 | 需要后台服务吗 |
| --- | --- | --- |
| **CLI（默认本地直跑）** | 终端用户、脚本、未挂载 MCP 的 AI 会话 | 不需要（零端口、用完即退） |
| **MCP stdio** | Claude Desktop、Cursor 等桌面 AI 宿主 | 不需要（宿主自动拉起与退出） |
| **Server（Docker / HTTP）** | 小团队多人共用、Dokploy 部署、长期挂载会话 | 需要（提供多用户隔离与共享缓存） |

## 3 步开始

1. **下载或安装**：从 [Releases](https://github.com/yingqing-dev/steam-market-connector/releases) 下载对应平台单文件二进制（支持 macOS arm64、Windows x64、Linux x64/arm64）；或者有 Bun 1.5+ 环境直接克隆仓库运行 `bun run link`（同时挂好 CLI 与 AI Skill）。
2. **接入 AI 或直接问它**：让你的 AI 读取配套 Skill（[`SKILL.md`](skills/steam-market-connector/SKILL.md)），或在 MCP 客户端里挂载本项目。
3. **团队部署（可选）**：直接拉取镜像 `ghcr.io/yingqing-dev/steam-market-connector:latest`，或用本仓库的 [`Dockerfile`](Dockerfile) / [`docker-compose.yml`](docker-compose.yml) 在 Dokploy 一键部署。

## 为什么敢放心用

- **双 Client 边界清晰**：不需要登录态的公开商店查询一律走 `PublicSteamClient`（零 Cookie），只有账号操作走 `DirectMarket`。
- **凭证安全**：Token 仅保存 SHA-256 哈希；Steam 会话默认只驻留内存，配置密钥后使用 SQLite 加密保存并自动尝试续期。详见[本地登录](docs/tools.md#local-login)。
- **不盲目乱写**：写操作前本地复核价格与库存，绝不自动重试；`verified` 仅代表已在售，**不混淆为已成交**；Steam 手机令牌仍是最终人工确认。
- **对 Steam 友好**：公共行情多用户共享缓存，私人账本按用户严格隔离；支持在 `~/.config/steam-market-connector/config.json` 中按需锁定代理（默认不代理）。

## 文档导航

- **全部 CLI 命令与 MCP 工具参考**：[`docs/tools.md`](docs/tools.md)
- **给干活 Agent 的使用手册（Skill）**：[`skills/steam-market-connector/SKILL.md`](skills/steam-market-connector/SKILL.md)
- **系统架构与模块边界**：[`docs/architecture.md`](docs/architecture.md)
- **给贡献代码 Agent 的协作规范**：[`AGENTS.md`](AGENTS.md)
