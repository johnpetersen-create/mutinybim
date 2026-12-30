# MutinyBIM headless distribution: the `mutiny` CLI, first-party trade add-ons,
# local script runner, and core MCP server (at most 10 tools) with no editor or
# browser UI dependencies. Build from the repository root:
#   docker build -f packages/bim-cli/Dockerfile -t mutinybim-headless .
#
# Examples:
#   docker run --rm -v "$PWD:/work" mutinybim-headless mutiny check /work/model.json --json
#   docker run --rm -i mutinybim-headless mutiny mcp --read-only

FROM public.ecr.aws/docker/library/node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.json LICENSE NOTICE ./
COPY packages ./packages
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund \
  && node packages/bim-cli/docker-stage.mjs /headless

FROM public.ecr.aws/docker/library/node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070

ENV NODE_ENV=production

COPY --from=build --chown=root:root /headless /app
COPY --chown=root:root packages/bim-cli/docker-entrypoint.sh /usr/local/bin/mutiny-entrypoint

RUN printf '#!/bin/sh\nexec /usr/local/bin/node /app/packages/bim-cli/bin/mutiny.mjs "$@"\n' > /usr/local/bin/mutiny \
  && printf '#!/bin/sh\nexec /usr/local/bin/node /app/packages/bim-mcp/bin/mutinybim-mcp.mjs "$@"\n' > /usr/local/bin/mutinybim-mcp \
  && printf '#!/bin/sh\nexec /usr/local/bin/node /app/packages/bim-script/bin/mutinybim-script.mjs "$@"\n' > /usr/local/bin/mutinybim-script \
  && chmod 0755 /usr/local/bin/mutiny /usr/local/bin/mutinybim-mcp /usr/local/bin/mutinybim-script /usr/local/bin/mutiny-entrypoint \
  && mkdir -p /work \
  && chown node:node /work

ARG MUTINYBIM_COMMIT=unknown
ENV MUTINYBIM_COMMIT=${MUTINYBIM_COMMIT}

WORKDIR /work
USER node
ENTRYPOINT ["/usr/local/bin/mutiny-entrypoint"]
CMD ["help"]
