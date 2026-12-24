# Use the repository root as the build context.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY packages ./packages
COPY apps/mutiny-meetings ./apps/mutiny-meetings
RUN npm ci --include=dev --no-audit --no-fund && npm run meetings:build

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app/apps/mutiny-meetings/dist ./
COPY LICENSE NOTICE THIRD_PARTY_LICENSES.md ./
ENV PORT=3096
USER node
EXPOSE 3096
CMD ["node", "server.cjs"]
