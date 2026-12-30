# 项目协作规范

本仓库是 `steam-market-connector`（Steam 社区市场 AI 连接器）：以**唯一核心引擎**同时暴露 **MCP**（Streamable HTTP / stdio）与 **薄 CLI**（`src/cli.ts`），底层使用 Bun 自带 SQLite。

- 遵循用户级通用规则；保持最小改动，保留已有有效注释与文档。重大改动先只读调查、对齐方案后再实施；破坏性操作先确认。
- 修改前按需查阅：[架构速查](.agents/architecture.md)、[开发与验证](.agents/rules/development.md)、[安全与会话](.agents/rules/security.md)、[发布与部署](.agents/rules/release.md)。
- 本地挂载全局 CLI 与 Skill **必须用 `bun run link`，不要用裸 `bun link`**（不会覆盖 Bun 原生 `bun link`；裸 `bun link` 不会软链 Skill）。
- 全局 `steam-market` 唯一入口为 `~/.local/bin/steam-market`，始终保留指向本仓库 `src/cli.ts` 的源码软链接（`bun run link` 会自动清理遗留的 `~/.bun/bin/steam-market`）。AOT 二进制仅用于发布和验证，不用它替换全局命令。
- macOS 不运行本地 Docker；如需构建或验证容器镜像，在 Windows WSL2 宿主机（`ssh wsl-dev`）或 Dokploy 上执行。
- 严禁提交 `data/`、`*.sqlite*`、`.env`、Token、Cookie 或真实账号/挂单记录。
- **文档分工（严禁混写）**：
  - `README.md` **只面向人类读者**，保持简洁清爽的产品介绍、场景与导航；**禁止往里堆长串 CLI 参数表、环境变量手册或内部实现细节**。
  - `docs/tools.md` 与 `skills/steam-market-connector/SKILL.md` 面向干活的 Agent 与查参数的开发者，放完整命令、参数与工作流规则。
  - `AGENTS.md` 与 `.agents/` 面向改代码的 Agent，放架构边界与工程规范。
- 提交前执行 `bun run check` 与 `bun test`，如实报告验证结果与未覆盖范围。

## 默认发版流程

用户说「发版」或「发布新版本」时，除非另有明确要求，默认授权执行以下完整流程，包括**本次新版本的 Mac AOT 同名覆盖**，无需另行确认。手动试跑和修改历史版本不在此授权范围内。

1. 按[开发与验证](.agents/rules/development.md)更新版本并完成检查，提交推送代码和 `vX.Y.Z` 标签。等 GitHub Actions 在 Ubuntu 上交叉编译 macOS ARM64、Windows x64、Linux x64 和 Linux ARM64，确认 CI、Release 和镜像推送成功，记录覆盖前的附件名、下载地址和摘要。
2. 在用户这台 Apple Silicon Mac 上执行 `bun run release:mac vX.Y.Z --upload`（使用本次实际标签），从同一标签原生编译 AOT，仅同名替换 `steam-market-darwin-arm64` 和 `steam-market-darwin-arm64.sha256`。详见[发布与部署](.agents/rules/release.md)。
3. 核对下载地址不变、其他平台摘要不变、无临时附件残留。从公开下载链接取回 Mac 程序和校验文件，验证 SHA-256、与本机产物逐字节一致，并运行离线 `fee 555` 测试。若本机不可用或覆盖、验证失败，明确报告已完成和待完成的步骤，不把云端发布成功当作完整发版成功。
4. 发版验证通过后，自动清理本次生成的本地构建产物、下载验证用的副本、配套校验文件及临时构建和验证缓存，无需再次确认。先列出并核对清单，按明确路径清理，再次查找确认无残留，并确认全局命令仍指向本仓库 `src/cli.ts`。保留验证报告、日志、项目依赖和 Bun 全局缓存。验证失败时保留排查或恢复所需文件。
