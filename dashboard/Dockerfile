# Build stage: install, build the agent package (the dashboard imports its kill-file helper) and the dashboard.
FROM node:22-slim AS build
WORKDIR /app
# Dependencies first, from the manifests only, so code changes do not re-download Next.js.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/agent/package.json ./packages/agent/package.json
COPY dashboard/package.json ./dashboard/package.json
COPY demo-sites/shop/package.json ./demo-sites/shop/package.json
COPY demo-sites/mail/package.json ./demo-sites/mail/package.json
COPY demo-sites/admin/package.json ./demo-sites/admin/package.json
COPY demo-sites/evil/package.json ./demo-sites/evil/package.json
RUN --mount=type=cache,target=/root/.npm PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --no-audit --no-fund --fetch-retries=6 --fetch-timeout=600000 --fetch-retry-maxtimeout=120000
COPY packages ./packages
COPY dashboard ./dashboard
RUN npm run build -w packages/agent && npm run build -w dashboard

# Runtime stage: only the standalone server Next.js traced, plus its static files. No dev dependencies.
FROM node:22-slim
WORKDIR /app
ENV PORT=3000 HOSTNAME=0.0.0.0 NODE_ENV=production NODE_OPTIONS=--disable-warning=ExperimentalWarning
COPY --from=build /app/dashboard/.next/standalone ./
COPY --from=build /app/dashboard/.next/static ./dashboard/.next/static
EXPOSE 3000
CMD ["node", "dashboard/server.js"]
