#syntax=docker/dockerfile:1.4
# The musl (Alpine) build of Bun, pinned to the version in package.json's
# packageManager. Only the build stages use it; the runner stage runs Node.
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS bun

FROM node:20-alpine AS base

# Declare build arguments
ARG GITHUB_APP_CLIENT_ID
ARG GITHUB_APP_CLIENT_SECRET
ARG GOOGLE_CLIENT_ID
ARG GOOGLE_CLIENT_SECRET
ARG NEXTAUTH_SECRET
ARG NEXTAUTH_URL
ARG DATABASE_URL

# 1. Install dependencies only when needed
FROM base AS deps

# Install dependencies needed for compatibility
RUN apk add --no-cache libc6-compat

WORKDIR /app

COPY --from=bun --link /usr/local/bin/bun /usr/local/bin/bun
COPY --link package.json bun.lock bunfig.toml ./
COPY --link patches/ ./patches/
RUN bun install --frozen-lockfile


# 2. Rebuild the source code only when needed
FROM base AS builder

# Redeclare build arguments (ARGs don't carry over between stages)
ARG GITHUB_APP_CLIENT_ID
ARG GITHUB_APP_CLIENT_SECRET
ARG GOOGLE_CLIENT_ID
ARG GOOGLE_CLIENT_SECRET
ARG NEXTAUTH_SECRET
ARG NEXTAUTH_URL
ARG DATABASE_URL

# Install dependencies needed for compatibility
RUN apk add --no-cache libc6-compat

WORKDIR /app
COPY --from=bun --link /usr/local/bin/bun /usr/local/bin/bun
COPY --from=deps --link /app/node_modules ./node_modules
COPY --link . .

# Expose the build arguments as environment variables for the build process
ENV GITHUB_APP_CLIENT_ID=${GITHUB_APP_CLIENT_ID}
ENV GITHUB_APP_CLIENT_SECRET=${GITHUB_APP_CLIENT_SECRET}
ENV GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}
ENV GOOGLE_CLIENT_SECRET=${GOOGLE_CLIENT_SECRET}
ENV NEXTAUTH_SECRET=${NEXTAUTH_SECRET}
ENV NEXTAUTH_URL=${NEXTAUTH_URL}
ENV DATABASE_URL=${DATABASE_URL}

# Note: Documentation is built as part of Next.js (Fumadocs integration)
# No separate tea-docs build step needed

# Generate Prisma client and build Next.js
# Dummy DATABASE_URL is needed at build time for Prisma config and Next.js static analysis
# The actual URL is provided at runtime via Azure environment variables
ENV DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy"
# Increase Node.js memory limit for the Next.js production build (the docs
# compile is a large share of it, regardless of which docs framework sits on top)
ENV NODE_OPTIONS="--max-old-space-size=6144"
RUN --mount=type=cache,target=/app/.next/cache \
    bun x --no-install prisma generate && bun run build

# 3. Production image, copy all the files and run next
FROM base AS runner
WORKDIR /app

RUN \
  addgroup -g 1001 -S nodejs; \
  adduser -S nextjs -u 1001

# Local upload root (UPLOADS_DIR default: <cwd>/uploads — the standalone
# server chdir()s here, so this is where the app writes/reads local uploads).
# Created and owned by the runtime user up front so a fresh volume mounted
# over it is writable.
RUN mkdir -p /app/uploads && chown -R nextjs:nodejs /app/uploads

COPY --from=builder --link /app/public ./public

# Automatically leverage output traces to reduce image size
# https://nextjs.org/docs/advanced-features/output-file-tracing
COPY --from=builder --link --chown=1001:1001 /app/.next/standalone ./
COPY --from=builder --link --chown=1001:1001 /app/.next/static ./.next/static

# Copy Prisma schema, config, and migrations for runtime
COPY --from=builder --link --chown=1001:1001 /app/prisma/schema.prisma ./prisma/schema.prisma
COPY --from=builder --link --chown=1001:1001 /app/prisma/migrations ./prisma/migrations
COPY --from=builder --link --chown=1001:1001 /app/prisma.config.ts ./prisma.config.ts

# Install Prisma CLI for runtime migrations
# Install to /opt/prisma to avoid conflicts with Next.js standalone node_modules
# Also install dotenv required by prisma.config.ts
RUN mkdir -p /opt/prisma && cd /opt/prisma && npm init -y && npm install prisma@7.0.0 dotenv && \
    chown -R nextjs:nodejs /opt/prisma

# Copy and set up entrypoint script
COPY --link --chown=1001:1001 scripts/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh

USER nextjs

EXPOSE 3000

CMD ["./docker-entrypoint.sh"]
