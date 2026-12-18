FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY README.md README.zh-CN.md ./
COPY docs ./docs
COPY fixtures ./fixtures
COPY src ./src
COPY scripts ./scripts
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f
WORKDIR /app
COPY --from=build /build/package.json ./package.json
COPY --from=build /build/dist ./dist
COPY --from=build /build/node_modules ./node_modules
COPY scripts/compose/launch-workspace.mjs ./
RUN install -d -o node -g node /app/state \
    && install -o node -g node -m 0600 /dev/null /app/state/.tryout-volume
USER node
ENTRYPOINT ["node", "--no-experimental-sqlite", "/app/launch-workspace.mjs"]
