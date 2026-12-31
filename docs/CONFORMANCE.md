# Conformance suite

`mutiny conformance` runs one versioned list of checks against a pack, this
build, a model's IFC export, a sync protocol server, or the Station 9
benchmark. Each check passes or fails and says why. There is no score and no
leaderboard. Every check is one the repository already runs in its own tests,
packaged so a pack author or a downstream distribution can run it on their own
work.

```sh
node packages/bim-cli/bin/mutiny.mjs conformance --profile pack --target ./my-pack
node packages/bim-cli/bin/mutiny.mjs conformance --profile kit
node packages/bim-cli/bin/mutiny.mjs conformance --profile interchange --json
node packages/bim-cli/bin/mutiny.mjs conformance --profile protocol --target ws://127.0.0.1:3095/sync
node packages/bim-cli/bin/mutiny.mjs conformance --profile station-9 --badge ./conformance-station9.svg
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

### protocol

Connects a scripted WebSocket peer to a sync server (`--target <ws-url>`, or
`http://`/`https://` normalized to `ws://`/`wss://`) and verifies wire
handshake, feature negotiation, tolerant reads, and error recovery without
mutating the model. Without `--target`, starts an ephemeral loopback
`@permitzip/bim-sync` server on `127.0.0.1:0`, runs every check against it, and
tears it down before exiting.

| Check | What it runs |
| --- | --- |
| `protocol:handshake-hello` | Sends `hello` with the current `clientProtocol()`, reassembles `welcome` (or `welcome_part`), and checks the model shape, `protocol.version`, and baseline features (`ack:unknown_message`, `schema:record_version`). |
| `protocol:feature-negotiation` | Verifies an unknown optional feature is tolerated and not echoed back, an out-of-range protocol version is refused with a structured error rather than welcomed, and a minimal peer without `model:welcome_parts` never receives `welcome_part`. |
| `protocol:tolerant-extra-fields` | Sends `hello` and `heartbeat` with harmless extra future fields and checks the server ignores them and stays healthy on the same connection. |
| `protocol:tolerant-read-roundtrip` | Exercises read round-trips (`sync`, `undo_history` when advertised, `heartbeat`) carrying extra future metadata, and verifies open add-on probe records/pins survive wire `welcome` intact on the ephemeral server. |
| `protocol:malformed-message-recovery` | Sends an unknown message type, a malformed known message, and invalid JSON, checking structured coded `error` replies (`unknown_message`, `invalid_message`, `invalid_json`) with `"type":"error"` first on the wire, then confirms recovery on the same connection and a fresh peer. |

`--only` selects specific protocol checks by full id (`protocol:handshake-hello`)
or short name (`handshake-hello`).

### station-9

Runs the canonical Station 9 benchmark fast-tier checks via
`benchmarks/station-9/run.mts` (or verifies a versioned `#2157` release archive
via `tools/release/station9-archive.mjs`), with zero duplicated scoring logic:

- Without `--target`: runs this build's engine against the pinned Station 9
  public model and `benchmarks/station-9/answers.json`.
- `--target <envelope.json>`: validates an external tool's envelope output JSON
  against the pinned model and printed schedule answers (`run.mts --output`).
- `--target <archive.tar.gz | release-dir | extracted-archive-dir>`: verifies
  SHA-384 and SHA-256 digests, dual licence (`Apache-2.0 AND CC-BY-4.0`), City
  of Winnipeg attribution, excluded internal artifacts, and contract digest via
  `station9-archive.mjs --verify` (`station-9:archive`).
- `--target <benchmark-dir>`: runs `<benchmark-dir>/run.mts` against that
  folder's `answers.json` and pinned export.

| Check | What it runs |
| --- | --- |
| `station-9:export.integrity` | Pinned Station 9 model sha256, element count, and kind counts match `answers.json`. |
| `station-9:cross.spaces` | Every model space has one boundary record and kind counts match. |
| `station-9:cross.floors` | Every space boundary has a floor surface. |
| `station-9:cross.openings` | Every sub-surface opening id exists in the model as an opening. |
| `station-9:cross.issues` | Every reported opening-geometry issue points at a real opening. |
| `station-9:bay.watertight` | Apparatus bay (room 117) closes with watertight flux under tolerance, floor, and roof. |
| `station-9:bay.door-sizes` | Five apparatus bay doors carry the scheduled marks and nominal sizes. |
| `station-9:bay.doors-in-envelope` | All five bay doors reach the bay's exterior wall faces. |
| `station-9:bay.door-host-placement` | Each scheduled bay door sits on its saved exterior wall with expected vertices. |
| `station-9:bay.net-wall-area` | Bay exterior net wall area equals anchored gross less the five scheduled doors. |
| `station-9:m7.erv-airflow` | ERV-1 and ERV-2 carry M7.1's scheduled outdoor airflow. |
| `station-9:m7.erv-leaving-air` | Psychrometrics ERV op reproduces M7.1's winter leaving-air temperature (skipped in `--output` mode). |
| `station-9:m7.load-table` | Planned heat-pump schedule check (`skipped`). |
| `station-9:archive` | Release archive / directory integrity, checksums, licence, attribution, and contract digest (archive targets only). |

`--only` selects specific Station 9 checks by full id
(`station-9:bay.watertight`) or short name (`bay.watertight`).

## Versioned badge (`--badge <file.svg>`)

Pass `--badge <file.svg>` to any profile to write a deterministic,
self-contained SVG badge tied explicitly to the exact `CONFORMANCE_SUITE_VERSION`
that ran (for example `mutinybim conformance v1.2.0 | station-9: 12/12 pass`):

```sh
node packages/bim-cli/bin/mutiny.mjs conformance --profile station-9 --badge ./badges/station-9.svg
```

- Green when every executed check passed (`failed === 0 && passed > 0`).
- Red (`failing`) when any check failed (the SVG is still written and the CLI
  still exits 1).
- Amber/slate (`partial`) when no check passed (all skipped or 0 checks).
- Strictly XML-escaped with `<title>`, `role="img"`, and `aria-label`, readable
  on both light and dark backgrounds, with zero external assets or scripts.
- Fails closed with exit 2 if `--badge` is missing a value, does not end in
  `.svg`, or points to a directory.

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
