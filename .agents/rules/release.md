# 发布与部署

- **开发环境**：主力目录执行 `bun run link` 同时挂载全局 `steam-market` 命令与 Skill 软链；其他临时分支/worktree 直接跑 `bun run cli -- ...`，不要覆盖全局链接。
- **二进制与镜像分发**：通过 GitHub Actions `.github/workflows/release.yml`（全跑在 `ubuntu-latest`）：
  - **推送 `v*` 标签**：自动交叉编译 4 平台（`darwin-arm64`、`windows-x64.exe`、`linux-x64`、`linux-arm64`）并挂到 GitHub Release，同时构建 `linux/amd64` 镜像推至 `ghcr.io/yingqing-dev/steam-market-connector`（`:版本号` + `:latest`），最后自动清理只保留最近 **3 个** Release（保留 Git tag）与 GHCR 镜像。
  - **手动触发**（`workflow_dispatch` / `gh workflow run release.yml`）：仅做试跑验证（二进制上传到 Actions Artifact，镜像只构建不推送），绝不污染正式版本号。
- **容器 / Dokploy 部署**：使用根目录 `Dockerfile`（基于 `oven/bun:1.5.0`，非 root `USER bun`，端口 `8787`，数据卷 `/app/data`）与 `docker-compose.yml`。
  - 默认监听 `127.0.0.1:8787`；在 Dokploy 中通过反向代理挂域名与 HTTPS，并挂载持久化卷到 `/app/data`。
  - 中国大陆部署访问 Steam 社区市场时，按需在环境变量中配置 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`。
  - 建议在生产环境配置 `STEAM_CONNECTOR_SESSION_KEY` 以支持容器重建/重启后恢复加密会话。
- 语义化版本标签 `vX.Y.Z` 推送后自动触发 CI（`ci.yml`）与全自动发版（`release.yml`）。
