# Headless image and CI recipe

Run MutinyBIM without a browser or the editor in CI pipelines and agent
environments. One versioned container image bundles the `mutiny` CLI, the
kernel, the first-party trade add-ons, the script kit and runner, and the core
MCP server (at most 10 tools) with no editor or browser UI dependencies.

The image is published alongside the model server image when a release
publishes ([Releasing](RELEASING.md)):

```text
ghcr.io/permitzip/mutinybim-headless:v<version>
```

Verify its build attestation once the repository is public:

```sh
gh attestation verify oci://ghcr.io/permitzip/mutinybim-headless:v0.2.0 --repo permitzip/mutinybim
```

## Quick start (generic shell)

Mount your project directory at `/work` (the container's working directory,
owned by the non-root `node` user) and pass any `mutiny` command:

```sh
IMAGE="ghcr.io/permitzip/mutinybim-headless:v0.2.0"

# 1. Check a model file (exits 1 when model checks or coordination errors fail; add --strict to fail on warnings)
docker run --rm -v "$PWD:/work" "$IMAGE" \
  mutiny check /work/model.json --json

# 2. Preview a script without modifying the model file (omit --apply to stay preview-only)
docker run --rm -v "$PWD:/work" "$IMAGE" \
  mutiny run /work/scripts/audit.ts --model /work/model.json --json

# 3. Export IFC 4.3 (or add --schema IFC4 for bounded IFC4 architecture)
docker run --rm -v "$PWD:/work" "$IMAGE" \
  mutiny export ifc /work/model.json --out /work/dist/model.ifc --json
```

The image entrypoint defaults to `mutiny`, so both `mutiny check ...` and
`check ...` work. Every command supports `--json` for machine-readable output
on stdout and uses the standard exit codes:

| Exit code | Meaning |
| --- | --- |
| `0` | Succeeded (checks passed, script previewed cleanly, or export written). |
| `1` | Failed or found problems (open model issues, coordination errors, refused script, or failed export). |
| `2` | Command or flags not understood. |

Because CI fails on any non-zero exit code, `mutiny check` fails the pipeline
automatically whenever a model introduces open validation issues or
coordination errors.

## GitHub Actions recipe

Pin the image to a release tag (`v<version>`) or digest so CI runs stay
reproducible:

```yaml
name: Model checks

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  bim-checks:
    runs-on: ubuntu-latest
    env:
      MUTINY_IMAGE: ghcr.io/permitzip/mutinybim-headless:v0.2.0
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false

      - name: Check the model (fails on exit code 1)
        run: |
          mkdir -p dist
          docker run --rm -v "$PWD:/work" "$MUTINY_IMAGE" \
            mutiny check /work/model.json --json | tee dist/check-report.json

      - name: Preview a review script (read-only, no --apply)
        run: |
          docker run --rm -v "$PWD:/work" "$MUTINY_IMAGE" \
            mutiny run /work/scripts/review.ts --model /work/model.json --json | tee dist/script-preview.json

      - name: Export IFC
        run: |
          docker run --rm -v "$PWD:/work" "$MUTINY_IMAGE" \
            mutiny export ifc /work/model.json --out /work/dist/model.ifc --json

      - name: Upload check report and IFC
        if: always()
        uses: actions/upload-artifact@v7
        with:
          name: bim-ci-artifacts
          path: dist/
```

To fail on coordination warnings as well as errors, pass `--strict` to
`mutiny check`. To run the repository's own conformance profiles inside the
image, run `mutiny conformance --profile pack --json` or
`mutiny conformance --profile interchange --target /work/model.json --json`
([Conformance suite](CONFORMANCE.md)).

### Building from a local checkout

To test against an unreleased checkout before a release image is published,
build the image from the repository root:

```sh
docker build -f packages/bim-cli/Dockerfile -t mutinybim-headless:local .
docker run --rm mutinybim-headless:local mutiny examples
```

## Core MCP server over stdio for an agent

Start the core MCP server (at most 10 tools, script-first) directly over stdio
inside the headless image with `-i` (keep stdin open, no `-t` TTY):

```sh
# Ephemeral in-memory starter model ("demo"), read-only
docker run --rm -i ghcr.io/permitzip/mutinybim-headless:v0.2.0 \
  mutiny mcp --read-only

# Serve a mounted model file (writes approved edits back to /work/model.json with a .bak backup)
docker run --rm -i -v "$PWD:/work" ghcr.io/permitzip/mutinybim-headless:v0.2.0 \
  mutiny mcp /work/model.json --read-only
```

Point any MCP client (Claude Desktop, Claude Code, Cursor, or a custom client)
at the `docker` command above. Omit `--read-only` only when you want the agent
to propose edits through your client's approval prompt. See
[Connect an AI assistant](CONNECT-AN-AGENT.md) for the core tool list and
approval rules.

## Safety

The headless image runs as the non-root `node` user and executes scripts with
the local process runner (`LocalScriptRunner`), the same way `mutiny run` does
on a developer's machine:

- **Run only trusted scripts** (for example, scripts reviewed and committed in
  your repository). Node's permission model restricts filesystem access inside
  the child process, but does not block outbound network sockets.
- **Keep previews read-only in CI.** `mutiny run` previews without saving
  unless you pass `--apply`, and `mutiny mcp --read-only` refuses all writes.
  Mount your workspace read-only (`-v "$PWD:/work:ro"`) for check-only steps
  and disable networking (`--network none`) whenever your scripts do not need
  remote access.
- **For untrusted scripts**, use the sealed script runner container image
  (`packages/bim-script-runner/Dockerfile`, `--runner container`), which runs
  each script in a fresh container with `--network none`, `--read-only`, user
  `65534:65534`, dropped capabilities, and an empty environment. See
  [Where scripts run](CONNECT-AN-AGENT.md#where-scripts-run).
