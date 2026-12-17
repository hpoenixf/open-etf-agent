FROM node:26.11.1-bookworm-slim@sha256:86f07bc9c5dce4578cf37e5a418b7bfc7f817cda25cde66e2b66e95ed86c4567 AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY README.md README.zh-CN.md ./
COPY docs ./docs
COPY fixtures ./fixtures
COPY src ./src
COPY scripts ./scripts
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26.11.1-bookworm-slim@sha256:86f07bc9c5dce4578cf37e5a418b7bfc7f817cda25cde66e2b66e95ed86c4567
WORKDIR /app
COPY --from=build /build/package.json ./package.json
COPY --from=build /build/dist ./dist
COPY --from=build /build/node_modules ./node_modules
COPY scripts/compose/launch-workspace.mjs ./
RUN install -d -o node -g node /app/state \
    && install -o node -g node -m 0600 /dev/null /app/state/.tryout-volume
USER node
ENTRYPOINT ["node", "--no-experimental-sqlite", "/app/launch-workspace.mjs"]
