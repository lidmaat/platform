# Production image: web (default) and worker share one image.
#   web:    docker run ghcr.io/lidmaat/platform
#   worker: docker run ghcr.io/lidmaat/platform node --enable-source-maps dist/worker.mjs
# Node 25+ no longer ships corepack, so pnpm is installed explicitly, from a tarball whose
# hash is checked here (a new pnpm version means a new PNPM_INTEGRITY: `npm view
# pnpm@<version> dist.integrity`).
ARG PNPM_VERSION=11.27.0
ARG PNPM_INTEGRITY=sha512-rRKCFGO7FDKV8fo+zed6a5uXp5kDhtqAD/V7/8OWTcZLexx1WdXb5cM3rqZZ7ZyJN9Q3C9GYyiAJvG+gJJgI5w==

# Pinned by digest, so a build gets exactly this image; Dependabot proposes new digests.
FROM node:26-slim@sha256:e6bedef217677b276c591795e169840edd9096dbf13f29df8ef8d1856b8820bc AS node-base

FROM node-base AS base
ARG PNPM_VERSION
ARG PNPM_INTEGRITY
COPY docker/install-pnpm.sh /usr/local/bin/install-pnpm
RUN install-pnpm "${PNPM_VERSION}" "${PNPM_INTEGRITY}"
WORKDIR /app

# The build runs on the machine that builds (no emulation when the image is for arm64):
# the compiled output is the same everywhere.
FROM --platform=$BUILDPLATFORM node-base AS build-base
ARG PNPM_VERSION
ARG PNPM_INTEGRITY
COPY docker/install-pnpm.sh /usr/local/bin/install-pnpm
RUN install-pnpm "${PNPM_VERSION}" "${PNPM_INTEGRITY}"
WORKDIR /app

FROM build-base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Builds .next/standalone: the server, the worker (dist/) and only the node_modules files they load
# (scripts/standalone.ts).
RUN pnpm build

# Packages with a native part (sharp) must be the ones for the platform the image runs on; the build
# above traced those of the build machine. Gathered side by side in /native/@img: sharp's binary finds
# libvips next to it.
FROM base AS native
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile --prod \
 && mkdir -p /native/@img \
 && for pkg in node_modules/.pnpm/@img+sharp-*/node_modules/@img/sharp-*; do cp -rL "$pkg" /native/@img/; done \
 && ls /native/@img | grep -q '^sharp-libvips-'

# The standalone server with sharp's native part swapped for the image's platform. Removing the traced
# one (and pnpm's links to it) makes sharp look further up, in node_modules/@img.
FROM base AS app
COPY --from=build /app/.next/standalone ./
RUN rm -rf node_modules/.pnpm/@img+sharp-* node_modules/.pnpm/node_modules/@img/sharp-* \
      node_modules/.pnpm/sharp@*/node_modules/@img/sharp-*
COPY --from=native /native/@img ./node_modules/@img

FROM node-base AS runtime
WORKDIR /app
# The release (X.Y.Z), passed by .github/workflows/release.yml; GET /api/v1/health shows it.
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="Lidmaat" \
      org.opencontainers.image.description="Open-source ticketing platform for non-profits" \
      org.opencontainers.image.source="https://github.com/lidmaat/platform" \
      org.opencontainers.image.version="$APP_VERSION" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
# NEXT_MANUAL_SIG_HANDLE: on SIGTERM, Lidmaat stops the worker first (src/server/startup.ts).
# HOSTNAME: the standalone server listens on it, and Docker sets it to the container id.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 NEXT_MANUAL_SIG_HANDLE=true PORT=3000 HOSTNAME=0.0.0.0 \
    STORAGE_DIR=/app/storage APP_VERSION=$APP_VERSION
# server.js, dist/worker.mjs, drizzle/ (migrations), public/, .next/ and the node_modules files they load.
COPY --from=app /app ./
# Uploaded files: mount a volume here (compose.prod.yaml) and back it up with the database.
RUN mkdir -p /app/storage && chown node:node /app/storage
USER node
EXPOSE 3000
# Up once migrations are done and the database answers (GET /api/v1/health). The worker
# container (node --enable-source-maps dist/worker.mjs) serves no HTTP: give it its own check or none.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/v1/health`).then((res) => process.exit(res.ok ? 0 : 1), () => process.exit(1))"]
# Run this image with an init process (compose: `init: true`, docker run: `--init`), so
# stray child processes are reaped and signals arrive as they should.
CMD ["node", "server.js"]
