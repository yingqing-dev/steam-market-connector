# 发布与部署

- **开发环境**：主力目录执行 `bun run link` 同时挂载全局 `steam-market` 命令与 Skill 软链；其他临时分支/worktree 直接跑 `bun run cli -- ...`，不要覆盖全局链接。
- **二进制分发**：通过 GitHub Actions `.github/workflows/aot.yml`（手动触发或发布 Release 时）使用 `bun run build:aot` 产出单文件二进制与 `.sha256` 校验文件。
- **容器 / Dokploy 部署**：使用根目录 `Dockerfile`（基于 `oven/bun:1.5.0`，非 root `USER bun`，端口 `8787`，数据卷 `/app/data`）与 `docker-compose.yml`。
  - 默认监听 `127.0.0.1:8787`；在 Dokploy 中通过反向代理挂域名与 HTTPS，并挂载持久化卷到 `/app/data`。
  - 中国大陆部署访问 Steam 社区市场时，按需在环境变量中配置 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`。
  - 建议在生产环境配置 `STEAM_CONNECTOR_SESSION_KEY` 以支持容器重建/重启后恢复加密会话。
- 语义化版本标签 `vX.Y.Z` 推送后自动触发 CI（`ci.yml`）；发布 GitHub Release 后触发独立二进制构建（`aot.yml`）。
