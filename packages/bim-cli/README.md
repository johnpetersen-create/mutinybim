# Mutiny command-line model files

Run `node packages/bim-cli/bin/mutiny.mjs help` from the repository to see
the commands.

## Remote models

`mutiny` below stands for `node packages/bim-cli/bin/mutiny.mjs`. Login opens
your browser and saves a read-only grant in your OS keychain. Limit it with
`--model` or select another host with `--server` or `MUTINYBIM_SERVER`.
Use a model ID or a link from the same host. The CLI saves one hosted login
per server. Run `mutiny auth status` to check its scope and `mutiny auth logout`
before switching to a different model or copy with a new login.

```sh
mutiny auth login
mutiny model list
mutiny info --model "$MODEL"
mutiny query --model "$MODEL" --kind wall
mutiny check --model "$MODEL" --json
mutiny export ifc --model "$MODEL" --out building.ifc
mutiny render sheet A-103 --server https://app.mutinybim.com --model "$MODEL" --out schedule.pdf
mutiny auth logout
```

Remote checks exit 1 on model issues. Exports download the snapshot and
write locally. Specify `--server` for remote sheets to distinguish IDs from files.

### Edit a proposal or private option

```sh
mutiny auth login --model "$MODEL" --branch "$BRANCH"
mutiny run change.ts --model "$MODEL" --branch "$BRANCH" --apply
```

Use the copy ID after the tilde. Omit `--apply` to preview. Approve each edit
in the browser and retry if pending. A changed revision or output needs fresh
approval. To edit Main, sign out, log in with `--model "$MODEL" --member` and
run with `--main` instead of `--branch`. Your model permissions still apply.

### Delegate a hosted task

Pipe `mutiny auth token --model "$MODEL"` directly to a trusted secret store.
Add `--branch "$BRANCH"` for proposal access. Give an isolated worker the
one-hour token as `MUTINYBIM_TOKEN` and set `MUTINYBIM_SERVER` for other hosts.
The worker cannot refresh this token. Revoke access under Connect an assistant.

### Standalone server

Register a public PKCE client for `http://127.0.0.1:43189/callback` with
the authority's OIDC provider. Set `MUTINYBIM_OIDC_CLI_CLIENT_ID` on the
authority and restart it. Set `MUTINYBIM_SERVER` locally, run
`mutiny auth login --native --member` and include `--native` on every call.
Your session uses your account's permissions. Scripts run locally and saves
require terminal confirmation. Only run scripts you trust.

## Export a quantity handoff from a saved revision

```sh
node packages/bim-cli/bin/mutiny.mjs export quantities saved.model.json --sheet Q-101 --schedule lower-wall-quantities --revision 1 --out handoff.zip
```

Name the saved sheet and a native class-list takeoff view placed on it. The
command requires the revision you expect. Use `--snapshot-sha256` when you
also have the canonical saved model digest. It refuses to overwrite an existing
package or to print a takeoff that extends past the drawing area.

- `quantities.xlsx` has the schedule as printed, numeric native quantities
  with their units and measured basis, and the contributing element IDs.
- `drawing.pdf` is the complete selected sheet. Scoping the takeoff doesn't
  remove geometry, notes, or other views from that sheet.
- `report.json` records the same rows, the actual contributors, exclusions
  and the snapshot identity. `receipt.json` records the exact size and
  SHA-256 of each artifact.

This is a local estimating handoff, not an issued drawing. Procurement-only
items and PDF measurements are not model quantities. The scope is the selected
schedule's native items and visible quantity columns, not all quantities on the
sheet. Schedules that include linked model rows and sheets requiring
host-supplied image bytes aren't supported by this command.

To pair drawing PDFs and workbooks for several explicitly selected sheets
from the same saved revision, use `--selection pairs.json` instead of
`--sheet` and `--schedule`. The selection file is ordered and names one
schedule per sheet by exact sheet ID or unique number.
Give each pair exactly one `sheet` and one `schedule` field. Repeating either
field refuses the whole selection.

```json
[
  { "sheet": "Q-101", "schedule": "lower-wall-quantities" },
  { "sheet": "Q-102", "schedule": "upper-wall-quantities" }
]
```

```sh
node packages/bim-cli/bin/mutiny.mjs export quantities saved.model.json --selection pairs.json --revision 1 --out selected-handoff.zip
```

Each selected pair keeps its own workbook, full drawing PDF and report in
`sheets/01/`, `sheets/02/`, and so on. The top-level receipt records the
common model digest, each sheet and schedule identity, and each artifact's
exact byte count and hash. One invalid pair refuses the archive. There is no
combined quantity total or issue publication.

To try it with synthetic data:

```sh
node packages/bim-cli/bin/mutiny.mjs new test.model.json
node packages/bim-cli/bin/mutiny.mjs run packages/bim-cli/__tests__/fixtures/quantity-package.ts --model test.model.json --apply
node packages/bim-cli/bin/mutiny.mjs export quantities test.model.json --sheet Q-101 --schedule lower-wall-quantities --revision 1 --out test-handoff.zip
python packages/bim-cli/__tests__/fixtures/verify-quantity-package.py test-handoff.zip 5.432
```

The last step is an optional independent verification with OpenPyXL and
PyMuPDF. It reads the workbook and the PDF back and checks them against the
fixture's known dimensions and the recorded hashes.
