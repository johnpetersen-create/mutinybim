# Use the repository root as the build context.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY packages ./packages
# An optional build-only CA supports registries behind a TLS proxy.
RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/registry_ca; fi && \
    npm ci --include=dev --no-audit --no-fund
COPY apps/mutiny-meetings ./apps/mutiny-meetings
RUN npm run meetings:build

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build --chmod=0444 /app/apps/mutiny-meetings/dist/* ./
COPY --chmod=0444 LICENSE NOTICE THIRD_PARTY_LICENSES.md ./
ENV PORT=3096
USER node
EXPOSE 3096
CMD ["node", "server.cjs"]
