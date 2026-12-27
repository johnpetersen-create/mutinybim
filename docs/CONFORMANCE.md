# Conformance suite

`mutiny conformance` runs one versioned list of checks against a pack, this
build, or a model's IFC export. Each check passes or fails and says why. There
is no score and no leaderboard. Every check is one the repository already runs
in its own tests, packaged so a pack author or a downstream distribution can
run it on their own work.

```sh
node packages/bim-cli/bin/mutiny.mjs conformance --profile pack --target ./my-pack
node packages/bim-cli/bin/mutiny.mjs conformance --profile kit
node packages/bim-cli/bin/mutiny.mjs conformance --profile interchange --json
```

It prints one line per check, then a summary with the suite version:

```text
pass  pack:load
pass  pack:conformance:garden
pass  pack:open-values:garden
skip  pack:tests  The package has no test script.

conformance 1.0.0, profile pack (./my-pack): 3 passed, 0 failed, 1 skipped
```

`--json` prints the same report as one JSON object for CI:
`{ suite, profile, target?, passed, failed, skipped, results: [{ id, status, reason? }] }`.
The command exits 1 when any check failed, 0 when every check passed or was
skipped, and 2 when it can't understand the request.

## Profiles

### pack

`--target` is a pack's package folder (its `package.json` `exports["."]`,
`main`, or `src/index.ts`) or a module file. The suite loads it and takes every
exported value that `definePack` made, plus any extension points the module
declares (`declaredPoint`). Without `--target` it checks the first-party packs
this build installs.

| Check | What it runs |
| --- | --- |
| `pack:load` | The module loads and exports at least one pack. |
| `pack:conformance:<id>` | `runPackConformance` from `@permitzip/bim-pack`, the same suite a host runs before it loads a pack ([PACK-CONTRACT.md](../packages/bim-pack/PACK-CONTRACT.md)). |
| `pack:open-values:<id>` | With the pack installed, a model that holds another add-on's pin and records keeps them byte for byte. The model is loaded from a file, read the way a host reads it on open (findings from every source, the summary, the model checks), edited once and saved and loaded again. The reason names the record and the step where it changed. |
| `pack:tests` | The package's own `npm test`, when it has a test script. Skipped when it has none, or when the target is a single file. |

A pack runs in this process with your permissions. Run only packs you trust.

### kit

Runs every kit example in `packages/bim-script/examples` on a new model through
the core tools (check, preview, apply), with the local script runner. This is
the list `packages/bim-mcp/__tests__/examples-run.test.ts` runs, and each
example must pass the check that test makes of every one: it ran, and the
model it left still has the one Level 1 a new model starts with.

| Check | What it runs |
| --- | --- |
| `kit:catalogue` | Every file in the examples folder is in the catalogue `bim_script_reference` serves, with the same source. |
| `kit:example:<name>` | The example runs to the end on a new model. |

The kit profile tests the build you run it from, so it takes no `--target`.
`--only a,b` runs just those examples. The whole list takes a while, because
each example runs in its own fresh process.

### interchange

Exports the Showcase to IFC 4.3, or the model file given as `--target`, and
reads it back with the IFC package's own reader.

| Check | What it runs |
| --- | --- |
| `interchange:export` | `exportIfc` writes the file without refusing. |
| `interchange:readback` | The file reads back as STEP with no reference to a missing entity. |
| `interchange:round-trip` | `scoreIfcExport` reimports it and no record is dropped. |
| `interchange:placement` | No product is left without a placement and no circuit is broken. |

The independent IfcOpenShell checker in [IFC-INTERCHANGE.md](IFC-INTERCHANGE.md)
is example-specific and needs Python, so it is not part of this profile.

## Versions

The suite version is `CONFORMANCE_SUITE_VERSION` in
`packages/bim-cli/src/conformance.ts`, and it is semver:

- **Major:** a build that passed may now fail. A check was added to a profile
  or made stricter.
- **Minor:** a new profile, or more detail in a reason.
- **Patch:** a check that failed builds it should have passed was fixed.

So "passes conformance 1.0" means the same checks everywhere. Check ids stay
the same within a major version.

## What it is not

It does not score agents (that is MutinyBench, `tools/mutinybench`) and it
does not certify engineering results. It adds no MCP tool.
