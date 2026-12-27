ARG BUN_IMAGE=oven/bun:1.5.0
FROM ${BUN_IMAGE} AS base
WORKDIR /app

COPY package.json bun.lock tsconfig.json ./
RUN bun install --frozen-lockfile --production --ignore-scripts

COPY src src
COPY scripts/admin.ts scripts/admin.ts

RUN mkdir -p /app/data && chown -R bun:bun /app/data && chmod 700 /app/data

ENV NODE_ENV=production
ENV STEAM_MCP_HOST=0.0.0.0
ENV STEAM_MCP_PORT=8787
ENV STEAM_MCP_DB=/app/data/steam-market.sqlite

USER bun
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.STEAM_MCP_PORT || 8787) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "src/index.ts"]
