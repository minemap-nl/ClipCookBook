FROM node:26-alpine AS base

# Security: upgrade Alpine packages (lcms2, xz-libs, libpng via ffmpeg, etc.) in every stage.
RUN apk update && apk upgrade --no-cache

# Install OS-level dependencies
FROM base AS deps
RUN apk add --no-cache libc6-compat openssl python3 make g++
# npm only in build stage (for better-sqlite3 rebuild); not in final runner image (Snyk: npm@11 transitive vulns).
RUN npm install -g npm@11.16.0
WORKDIR /app

# Copy dependency graphs and install with bun
COPY package.json bun.lock* ./
COPY --from=oven/bun:1.5-alpine /usr/local/bin/bun /usr/local/bin/bun
RUN --mount=type=cache,target=/root/.bun/install/cache \
    for i in 1 2 3 4 5; do \
      bun install && break; \
      echo "bun install failed (attempt $i), retrying..."; \
      sleep $((i * 5)); \
    done && test -d node_modules

# Ensure better-sqlite3 native binding is compiled at the standard path
RUN npm rebuild better-sqlite3 \
  && find node_modules/better-sqlite3/prebuilds -type f ! -name 'linuxmusl-x64.node' -delete

# Rebuild the source code
FROM base AS builder
COPY --from=oven/bun:1.5-alpine /usr/local/bin/bun /usr/local/bin/bun
COPY --from=oven/bun:1.5-alpine /usr/local/bin/bunx /usr/local/bin/bunx
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Generate Prisma Client
ENV DATABASE_URL="file:./dev.db"
RUN bunx prisma generate

# Build Next.js application
ENV NEXT_TELEMETRY_DISABLED=1
RUN bun run build

# Isolated stage: production node_modules, then strip build-only / wrong-arch bulk
FROM base AS runtime-deps
COPY --from=oven/bun:1.5-alpine /usr/local/bin/bun /usr/local/bin/bun
RUN apk add --no-cache openssl python3
WORKDIR /runtime-deps
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    for i in 1 2 3 4 5; do \
      bun install --production --frozen-lockfile && break; \
      echo "bun install --production failed (attempt $i), retrying..."; \
      sleep $((i * 5)); \
    done && \
    test -d node_modules && \
    node node_modules/@prisma/engines/dist/scripts/postinstall.js

# Drop packages not needed at runtime (standalone already ships traced next/react).
# Do not prune @prisma/* — prisma CLI eagerly requires studio-core + @prisma/dev.
RUN set -eu; \
  rm -rf \
    node_modules/next \
    node_modules/@next \
    node_modules/react \
    node_modules/react-dom \
    node_modules/typescript \
    node_modules/@types \
    node_modules/@img/sharp-libvips-linux-x64 \
    node_modules/@img/sharp-linux-x64 \
    node_modules/@img/sharp-darwin-* \
    node_modules/@img/sharp-win32-* \
    node_modules/@img/sharp-libvips-darwin-* \
    node_modules/@img/sharp-libvips-win32-* \
    node_modules/better-sqlite3 \
    node_modules/caniuse-lite \
    node_modules/autoprefixer \
    node_modules/postcss \
    node_modules/tailwindcss \
  ; \
  find node_modules -type d \( \
      -name 'swc-darwin-*' -o -name 'swc-win32-*' -o -name 'swc-linux-arm*' \
      -o -name 'swc-linux-x64-gnu' \
    \) -prune -exec rm -rf {} + 2>/dev/null || true; \
  find node_modules -type f \( \
      -name '*.md' -o -name '*.markdown' -o -name 'LICENSE*' -o -name 'CHANGELOG*' \
      -o -name '*.map' -o -name '*.d.ts' -o -name 'tsconfig*.json' \
    \) -delete 2>/dev/null || true; \
  find node_modules -type d \( -name 'test' -o -name 'tests' -o -name '__tests__' -o -name 'docs' -o -name 'example' -o -name 'examples' \) -prune -exec rm -rf {} + 2>/dev/null || true

# Production runtime image
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Runtime uses node only. Drop npm + yarn from the Node image (unused, noisy for scanners).
RUN rm -rf /usr/local/lib/node_modules/npm \
    /opt/yarn-v* \
  && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Runtime deps for yt-dlp / thumbnails; upgrade again so ffmpeg pulls patched lcms2/libpng/xz.
RUN apk update && apk upgrade --no-cache \
  && apk add --no-cache python3 ffmpeg openssl su-exec \
  && rm -rf /var/cache/apk/*

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs \
  && mkdir -p .next public/videos public/thumbnails data \
  && chown -R nextjs:nodejs .next public/videos public/thumbnails data

# Standalone first (traced next/react + app server)
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Static assets only (media dirs are empty via .dockerignore; recreate for volumes)
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
RUN mkdir -p public/videos public/thumbnails \
  && chown -R nextjs:nodejs public

# Generated Prisma client
COPY --from=builder --chown=nextjs:nodejs /app/generated ./generated

# Merge pruned production modules into standalone node_modules (adds prisma, jsdom, …)
COPY --from=runtime-deps --chown=nextjs:nodejs /runtime-deps/node_modules /tmp/prod_nm
RUN cp -a /tmp/prod_nm/. ./node_modules/ \
  && rm -rf /tmp/prod_nm

# Alpine-compiled better-sqlite3 (musl x64 prebuild only)
COPY --from=deps --chown=nextjs:nodejs /app/node_modules/better-sqlite3 ./node_modules/better-sqlite3

# Prisma schema + config (entrypoint: prisma db push)
COPY --from=builder --chown=nextjs:nodejs /app/prisma/schema.prisma ./prisma/schema.prisma
COPY --from=builder --chown=nextjs:nodejs /app/prisma.config.ts ./prisma.config.ts

COPY --chown=nextjs:nodejs docker-entrypoint.sh ./
RUN sed -i 's/\r$//' docker-entrypoint.sh && chmod +x docker-entrypoint.sh \
  && chown -R nextjs:nodejs public/videos public/thumbnails data

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

ENTRYPOINT ["./docker-entrypoint.sh"]
