# 安全与会话

- 鉴权仅使用 Bearer Token（SQLite 中仅保存 SHA-256 哈希）；只给需要下单的调用方授予 `trade` scope。
- Steam 会话 Cookie **默认仅驻留内存**，严禁写入日志或报错回显。
- 如需跨重启保留会话，Server 必须显式设置环境变量 `STEAM_CONNECTOR_SESSION_KEY`，本地 CLI 也可用 config.json 的 sessionKey 或私有 session.key 文件 开启现有 SQLite 中的 AES-256-GCM 加密表 `encrypted_sessions`；刷新令牌只可与 Cookie 一起加密保存，解密、网络或认证失败均保留密文；退出登录（`logout`）时立即删除对应密文。
- 交易保持两段式（`prepare` → `execute` → `reconcile`）：写入前实时复核、绝不自动重试写操作、Steam 手机令牌确认仍为最终人工边界。
- 严格区分状态语义：`verified` 仅代表在售列表核对到挂单，**不代表已成交**；成交必须查 `steam_trade_history`。
- 严禁提交 `.env`、`data/`、`*.sqlite*`、私钥、真实 Token/Cookie 或真实交易记录。
