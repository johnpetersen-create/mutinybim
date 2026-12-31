# Python client for the core tool server

A thin client so a notebook or a data script can check, preview and apply kit
scripts. It is one module, `mutinybim_client.py`, and uses only the Python
standard library (Python 3.8 or later). Nothing in the TypeScript packages
depends on it.

It adds no tool and no second API. It speaks the Model Context Protocol to the
core tool server (`packages/bim-mcp`), sends TypeScript kit scripts as text,
and returns each tool's own JSON as plain dicts. A new kit function needs no
change here.

## Start the server

```bash
npm ci
npm run mcp:http        # http://127.0.0.1:3333/mcp, an in-memory model "demo"
```

To work on the local Showcase, start `npm run demo` and point the tool server
at it:

```bash
node packages/bim-mcp/bin/mutinybim-mcp.mjs --http --port 3333 \
  --model-server ws://127.0.0.1:3095/sync --model showcase-demo
```

`docs/CONNECT-AN-AGENT.md` lists every server option.

## Use it

```python
import sys
sys.path.insert(0, "clients/python")
from mutinybim_client import CoreClient, ask_in_terminal

with CoreClient("http://127.0.0.1:3333/mcp", approve=ask_in_terminal) as bim:
    print(bim.model_summary(model_id="demo")["countsByKind"])
    source = bim.reference(example="print-proof")["source"]
    preview = bim.run(source, model_id="demo")
    for item in preview["report"]:
        print(item["label"])          # read it; nothing is saved
    # bim.apply(preview["apply_with"])  # only after a person approves the preview
```

Give `headers={"authorization": "Bearer …"}` if the server needs a token. Or
start the server on stdio instead of a URL:
`CoreClient(command=["node", "packages/bim-mcp/bin/mutinybim-mcp.mjs"], cwd=<repository root>)`.

There is one method per core tool, named after it: `reference`, `check`, `run`,
`apply`, `save_part_type`, `model_summary`, `query_elements`, `inspect_network`
and `validation_issues`. Keyword arguments are the tool's own fields
(`model_id`, `branch`, `kinds`, …). `call(name, args)` reaches any tool the
server lists, and `list_tools()` gives their input schemas. A tool that answers
with an error raises `ToolError` with its words.

## Approval stays explicit

- `run` only previews. It never calls `apply`, and there is no "run and apply"
  shortcut.
- Read the preview and get permission before calling `apply` or
  `save_part_type`. A local server with `--approve auto` or a branch with
  unattended work enabled can save without asking the client.
- `apply` sends the preview's own `apply_with`. When the server asks a
  question (MCP elicitation), return `True` from `approve` to accept it,
  `False` to decline, or `None` to cancel. Without a callback, the client
  raises `ValueError` before sending either core write, including via `call`.
- `ask_in_terminal` prints the server's question and reads y or n.
- An apply still working after 40 s answers `pending`. The client sends exactly
  the same call again to read its ending, as the tool asks. That joins the same
  apply, so it never lands twice. Pass `wait=False` to get the pending answer.

## Save an export

A read-only script that calls `documents.exportModel` (or `ctx.export`) returns
its files in `result["exported_files"]`. `exported_files(result)` extracts that
list, `save_export(result, destination, ...)` saves one file atomically, and
`save_exports(result, directory, ...)` saves every file in the batch:

```python
with CoreClient("http://127.0.0.1:3333/mcp") as bim:
    source = bim.reference(example="metrics-package")["source"]
    result = bim.run(source, model_id="demo")
    saved = bim.save_export(result, "out/starter-metrics.json")
    print(saved.path, saved.size_bytes, saved.digest_verified, saved.digest)
```

Safety defaults:

- **Explicit selection:** if a script produced multiple exports, `save_export`
  refuses to guess until you disambiguate with `format=...`, `file_name=...`,
  or 0-based `index=...`.
- **Digest verification (`verify_digest=True`):** verifies the server's
  `sha384:` (or `sha512:` / legacy `sha256:`) digest before writing anything to
  disk, and fails closed with `ExportError` on weak (`md5`/`sha1`), malformed,
  or mismatched digests. When the server sends no digest, `saved.digest_verified`
  is `False`.
- **Same-origin, no-redirect downloads:** `download_url` fetches allow only
  `http`/`https` on the exact origin of the configured MCP endpoint, reuse the
  client's headers and timeout, and refuse HTTP redirects. Local `file_path`
  exports are read automatically only for stdio or loopback servers (pass
  `allow_local_path=True` to opt in on a shared filesystem).
- **Safe atomic writes:** saving into a directory strictly validates the
  server-supplied `file_name` against path traversal, refuses to overwrite an
  existing file unless `overwrite=True`, and writes via a temporary file +
  atomic rename so a failed fetch or digest check leaves nothing behind.

## Worked examples

`examples/preview_print_proof.py` connects, reads the model summary, takes the
`print-proof` example from `bim_script_reference`, checks it, previews it and
prints its report. With `--apply` it requires interactive approval and asks
you in the terminal first.

```bash
python3 clients/python/examples/preview_print_proof.py --url http://127.0.0.1:3333/mcp --model demo
```

`examples/save_export.py` runs the read-only `metrics-package` example from
`bim_script_reference` and saves its verified JSON export to disk with
`save_export`:

```bash
python3 clients/python/examples/save_export.py --url http://127.0.0.1:3333/mcp --model demo --out starter-metrics.json
```

## Tests

```bash
python -m unittest discover -s clients/python/tests                   # against a stand-in server
MUTINYBIM_LIVE=1 python -m unittest discover -s clients/python/tests  # also against the real tool server
```

The live tests start the real tool server from this repository on an
in-memory model. They decline one change, then check, preview, approve and
apply the worked example, and read the result back from a fresh client.
`MUTINYBIM_LIVE_PORT` picks the port.
