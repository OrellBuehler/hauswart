# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM oven/bun:1-alpine AS web
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY . .
RUN bun run build:web

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS server
ARG APP_VERSION=dev
ARG TARGETOS TARGETARCH
WORKDIR /app
RUN apk add --no-cache ca-certificates && mkdir -p /root-fs/data/files /root-fs/data/backups /root-fs/tmp && \
    chmod 1777 /root-fs/tmp
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web /app/internal/web/dist ./internal/web/dist
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags "-s -w -X main.version=${APP_VERSION}" -o /hauswart ./cmd/hauswart

FROM scratch
ARG APP_VERSION=dev
ARG GIT_HASH=unknown
ARG BUILD_TIMESTAMP=unknown
LABEL org.opencontainers.image.title="hauswart" \
      org.opencontainers.image.description="Self-hosted apartment management" \
      org.opencontainers.image.licenses="PolyForm-Noncommercial-1.0.0" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${GIT_HASH}" \
      org.opencontainers.image.created="${BUILD_TIMESTAMP}"
COPY --from=server /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=server --chown=1001:1001 /root-fs/ /
COPY --from=server /hauswart /usr/local/bin/hauswart
USER 1001:1001
ENV PATH=/usr/local/bin \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATABASE_PATH=/data/hauswart.db \
    HAUSWART_FILES_DIR=/data/files \
    HAUSWART_BACKUP_DIR=/data/backups
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD ["hauswart", "health"]
CMD ["hauswart"]
