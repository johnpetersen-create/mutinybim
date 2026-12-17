# The sealed script runner: Node and the runner's two files, nothing else of
# MutinyBIM. ContainerScriptRunner (src/container.ts) starts one fresh
# container from it per script. Build from the repository root:
#   docker build -f packages/bim-script-runner/Dockerfile -t mutinybim-script-runner .

# Build stage: bundles script-runner.cjs and script-child.cjs (the kit, kernel and add-ons inside) with esbuild.
FROM public.ecr.aws/docker/library/node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages ./packages
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
RUN node --import tsx packages/bim-script-runner/src/build.ts /runner

FROM public.ecr.aws/docker/library/node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
# No package managers: a script never installs anything, and the runner needs only node.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*

# The runner's two files, root-owned and read-only: the container runs only this copy.
COPY --from=build /runner /runner
RUN chown -R root:root /runner \
  && chmod 0755 /runner \
  && chmod 0644 /runner/script-runner.cjs /runner/script-child.cjs

# Nobody. ContainerScriptRunner also passes --user 65534:65534, --read-only,
# --network none and an empty environment, and checks all of them before the first run.
USER 65534:65534
WORKDIR /
ENTRYPOINT ["/usr/bin/env", "-i", "/usr/local/bin/node"]
CMD ["/runner/script-runner.cjs", "/request.json"]
