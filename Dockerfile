# syntax=docker/dockerfile:1

FROM oven/bun:1-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
# SheetJS is vendored (third_party/README.md); bun does not check the lockfile's integrity of a local tarball, so this does.
COPY third_party ./third_party
RUN echo "8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8  third_party/xlsx-0.20.3.tgz" | sha256sum -c - && \
    bun install --frozen-lockfile --ignore-scripts

FROM oven/bun:1-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN bun --bun run build

FROM oven/bun:1-alpine AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
COPY third_party ./third_party
RUN echo "8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8  third_party/xlsx-0.20.3.tgz" | sha256sum -c - && \
    bun install --frozen-lockfile --production --ignore-scripts

FROM oven/bun:1-alpine AS runner
ARG APP_VERSION=dev
ARG GIT_HASH=unknown
ARG BUILD_TIMESTAMP=unknown
LABEL org.opencontainers.image.title="hauswart" \
      org.opencontainers.image.description="Self-hosted apartment management" \
      org.opencontainers.image.licenses="PolyForm-Noncommercial-1.0.0" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${GIT_HASH}" \
      org.opencontainers.image.created="${BUILD_TIMESTAMP}"
WORKDIR /app
RUN apk upgrade --no-cache && \
    addgroup -S -g 1001 hauswart && adduser -S -u 1001 -G hauswart hauswart && \
    mkdir -p /data/files /data/backups && chown -R hauswart:hauswart /data
COPY --from=prod-deps --chown=hauswart:hauswart /app/node_modules ./node_modules
COPY --from=builder --chown=hauswart:hauswart /app/build ./build
COPY --from=builder --chown=hauswart:hauswart /app/drizzle ./drizzle
COPY --chown=hauswart:hauswart package.json ./
USER hauswart
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATABASE_PATH=/data/hauswart.db \
    HAUSWART_FILES_DIR=/data/files \
    HAUSWART_BACKUP_DIR=/data/backups \
    BODY_SIZE_LIMIT=30M \
    APP_VERSION=${APP_VERSION}
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:3000/api/health || exit 1
CMD ["bun", "--smol", "./build/start.js"]
