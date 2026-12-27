# 发布与部署

- **开发环境**：主力目录执行 `bun run link` 同时挂载全局 `steam-market` 命令与 Skill 软链；其他临时分支/worktree 直接跑 `bun run cli -- ...`，不要覆盖全局链接。
- **二进制与镜像分发**：通过 GitHub Actions `.github/workflows/release.yml`。
  - **推送 `v*` 标签**：自动构建 4 平台（`darwin-arm64`、`windows-x64.exe`、`linux-x64`、`linux-arm64`）并挂到 GitHub Release，同时构建 `linux/amd64` 镜像推至 `ghcr.io/yingqing-dev/steam-market-connector`（`:版本号` + `:latest`），最后自动清理只保留最近 **3 个** Release（保留 Git tag）与 GHCR 镜像。
  - **手动触发**（`workflow_dispatch` / `gh workflow run release.yml`）：仅做试跑验证（二进制上传到 Actions Artifact，镜像只构建不推送），绝不污染正式版本号。
- **CLI 编译模式**：手动试跑选择 `aot_mode`（如 `gh workflow run release.yml -f aot_mode=macos`），推送标签时读取 GitHub Actions 仓库变量 `AOT_MODE`。两者默认均为 `none`，互不覆盖。镜像不受影响。
  - `none` 在 `ubuntu-latest` 上用 `bun build --compile` 交叉打包全部平台。
  - `macos` 仅在 macOS ARM64 上原生编译 Mac 版，其余平台照常交叉打包。
  - `all` 在四种目标系统和架构上分别原生编译。Bun 1.5 的 AOT 暂不支持交叉编译。
  - AOT 构建用 `bun run build:aot`（`bun compile --trim`），保留运行时加载 `.env` 和 `bunfig.toml` 的行为，并在目标平台运行 `fee 555` 校验。所有模式生成同名产物与 SHA-256 校验文件。
- **容器 / Dokploy 部署**：使用根目录 `Dockerfile`（基于 `oven/bun:1.5.0`，非 root `USER bun`，端口 `8787`，数据卷 `/app/data`）与 `docker-compose.yml`。
  - 默认监听 `127.0.0.1:8787`；在 Dokploy 中通过反向代理挂域名与 HTTPS，并挂载持久化卷到 `/app/data`。
  - 中国大陆部署访问 Steam 社区市场时，按需在环境变量中配置 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`。
  - 建议在生产环境配置 `STEAM_CONNECTOR_SESSION_KEY` 以支持容器重建/重启后恢复加密会话。
- 语义化版本标签 `vX.Y.Z` 推送后自动触发 CI（`ci.yml`）与全自动发版（`release.yml`）。
