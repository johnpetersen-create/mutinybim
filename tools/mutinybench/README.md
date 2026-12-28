# MutinyBench moved

MutinyBench is now the bim-bench workspace package: [`packages/bim-bench`](../../packages/bim-bench/README.md).

The request banks, reference and setup scripts, controls and fixtures moved
with it, byte for byte. The files left here are thin shims so old commands keep
working:

- `cli.ts` runs the package's CLI (`node --import tsx tools/mutinybench/cli.ts ...`).
- `agents/stdio-bridge.ts` and `agents/artifact-example.mjs` run the moved agents.
- A `--requests` or `--controls` path under `tools/mutinybench/` that no longer
  exists here resolves to the same file in the package, and so does the request
  file named in an older run's `manifest.json`.

Prefer `npm run mutinybench -- ...` or `npx mutinybench ...`.
