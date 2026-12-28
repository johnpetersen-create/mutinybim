# Moved to packages/bim-formal

The formal verification pilots now live in the bim-formal workspace package,
[packages/bim-formal](../../packages/bim-formal/README.md). The files here
are thin shims, so commands and imports that use the old paths keep working.
Each shim names the file it forwards to. Data files (models, fixtures, IDS,
shapes) are only at the new path.

`benchmarks/` stays here. It imports the thermal worker and MutinyBench,
which are outside the package boundary, and its own README still applies.
