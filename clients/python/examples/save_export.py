# SPDX-License-Identifier: Apache-2.0
"""Run a read-only export script from Python and save its verified file to disk.

Start the core tool server first, for example on the in-memory demo model:

    npm run mcp:http

Or on the local Showcase demo:

    npm run demo
    node packages/bim-mcp/bin/mutinybim-mcp.mjs --http --port 3333 \
        --model-server ws://127.0.0.1:3095/sync --model showcase-demo

Then:

    python3 clients/python/examples/save_export.py \
        --url http://127.0.0.1:3333/mcp --model demo --out starter-metrics.json

It reads the read-only `metrics-package` example from `bim_script_reference`,
checks and runs it (nothing in the model changes), verifies the exported file's
SHA-384 digest, and saves it atomically to `--out`.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from mutinybim_client import CoreClient, SavedExport, exported_files  # noqa: E402


def run_and_save_metrics_export(
    bim: CoreClient,
    model_id: str,
    destination: str,
    *,
    overwrite: bool = False,
) -> SavedExport:
    """Runs the read-only `metrics-package` example and saves its verified JSON export."""
    example = bim.reference(example="metrics-package")
    checked = bim.check(example["source"], model_id=model_id)
    if checked.get("status") != "ok":
        raise SystemExit(f"The check found problems: {json.dumps(checked.get('findings'), indent=2)}")
    result = bim.run({"id": checked["script_id"]}, model_id=model_id)
    files = exported_files(result)
    if not files:
        raise SystemExit(result.get("export_note") or "The script did not produce an exported file.")
    saved = bim.save_export(result, destination, format="metrics-json", overwrite=overwrite)
    print(f"Saved {saved.file_name} ({saved.size_bytes} bytes) to {saved.path}")
    print(f"Digest: {saved.digest} (verified={saved.digest_verified})")
    return saved


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--url", default="http://127.0.0.1:3333/mcp", help="the core tool server's Streamable HTTP address")
    parser.add_argument("--model", default="demo", help="the model id")
    parser.add_argument("--out", default="starter-metrics.json", help="output file path or directory")
    parser.add_argument("--overwrite", action="store_true", help="replace the destination file if it already exists")
    args = parser.parse_args()
    with CoreClient(args.url) as bim:
        run_and_save_metrics_export(bim, args.model, args.out, overwrite=args.overwrite)


if __name__ == "__main__":
    main()
