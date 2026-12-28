# 发布与部署

- **开发环境**：主力目录执行 `bun run link` 同时挂载全局 `steam-market` 命令与 Skill 软链；其他临时分支/worktree 直接跑 `bun run cli -- ...`，不要覆盖全局链接。
- **二进制与镜像分发**：通过 GitHub Actions `.github/workflows/release.yml`。
  - **推送 `v*` 标签**：自动构建 4 平台（`darwin-arm64`、`windows-x64.exe`、`linux-x64`、`linux-arm64`）并挂到 GitHub Release，同时构建 `linux/amd64` 镜像推至 `ghcr.io/yingqing-dev/steam-market-connector`（`:版本号` + `:latest`），最后自动清理只保留最近 **3 个** Release（保留 Git tag）与 GHCR 镜像。
  - **手动触发**（`workflow_dispatch` / `gh workflow run release.yml`）：仅做试跑验证（二进制上传到 Actions Artifact，镜像只构建不推送），绝不污染正式版本号。
- **云端 CLI**：手动试跑与标签发布都在 `ubuntu-latest` 用 `bun build --compile --target=…` 交叉打包四个平台。每个平台保留一个固定名称的二进制文件和对应的 `.sha256`。重跑此工作流跳过已有同名附件。旧标签重跑使用旧版工作流，仍可能覆盖文件。
- **容器 / Dokploy 部署**：使用根目录 `Dockerfile`（基于 `oven/bun:1.5.0`，非 root `USER bun`，端口 `8787`，数据卷 `/app/data`）与 `docker-compose.yml`。
  - 默认监听 `127.0.0.1:8787`；在 Dokploy 中通过反向代理挂域名与 HTTPS，并挂载持久化卷到 `/app/data`。
  - 中国大陆部署访问 Steam 社区市场时，按需在环境变量中配置 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`。
  - 建议在生产环境配置 `STEAM_CONNECTOR_SESSION_KEY` 以支持容器重建/重启后恢复加密会话。
- 语义化版本标签 `vX.Y.Z` 推送后自动触发 CI（`ci.yml`）与全自动发版（`release.yml`）。

## 正式发版默认执行 Mac ARM64 原生替换

按[项目默认发版流程](../../AGENTS.md#默认发版流程)，在用户这台 Apple Silicon Mac 上使用本地已有的可信标签和该版本锁定的 Bun。命令中的 `vX.Y.Z` 换成实际标签。无需注册 Runner，Mac 离线时云端仍会发布普通版，本机 AOT 覆盖待完成。

| 命令 | 行为 |
| --- | --- |
| `bun run release:mac vX.Y.Z` | 从标签提取干净源码，冻结安装依赖，运行 `bun compile --trim`、签名完整性检查和离线 `fee 555` 校验。文件保存在命令打印的 `dist/mac-vX.Y.Z-…/` 目录，不调用 GitHub。 |
| `bun run release:mac vX.Y.Z --upload` | 重新构建并校验，用已登录的 `gh` 替换 `yingqing-dev/steam-market-connector` 对应 Release 中的 `steam-market-darwin-arm64` 和 `steam-market-darwin-arm64.sha256`。用户的发版指令已授权覆盖本次新版本，覆盖历史版本需单独授权。 |

上传前等标签发布任务完成，避免并发修改。要求本地与远端标签一致、Release 已发布且可修改、Mac 两份附件都已就绪。脚本保留加载 `.env` 和 `bunfig.toml` 的运行时行为，不把本机配置打入二进制。

新文件以临时名上传，核对 GitHub 返回的两个文件摘要后才改名切换。复核成功再清理旧附件。两个文件分别切换，期间下载可能短暂失败或校验不一致。按固定文件名下载的 URL 保持不变，附件 ID 和内容摘要会变。锁定旧摘要的用户需要更新校验值，仅比较版本号的升级器不会自动重装同版本。

若切换失败，脚本尝试恢复旧附件。若中断后仍有 `smc-swap-<标识>-*`，先停止重跑，按日志标识检查 GitHub 附件 ID 和摘要。`old-0`、`old-1` 分别是原二进制和原校验文件，`new-0`、`new-1` 是候选文件。确认正式文件构成完整且校验通过的一对后再处理残留，避免误删唯一可用副本。
