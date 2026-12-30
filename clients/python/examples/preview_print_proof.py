# SPDX-License-Identifier: Apache-2.0
"""Preview a kit script from Python and read its report, the way a notebook would.

Start the core tool server first, for example on the local Showcase demo:

    npm run demo
    node packages/bim-mcp/bin/mutinybim-mcp.mjs --http --port 3333 \
        --model-server ws://127.0.0.1:3095/sync --model showcase-demo

Then:

    python clients/python/examples/preview_print_proof.py --url http://127.0.0.1:3333/mcp --model showcase-demo

It reads the model summary, takes the `print-proof` example from
`bim_script_reference`, checks it, previews it and prints its report. Nothing
is saved. With `--apply` it then asks you in the terminal, and lands the
preview only if you answer yes.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any, Dict

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from mutinybim_client import CoreClient, ask_in_terminal  # noqa: E402


def preview_print_proof(bim: CoreClient, model_id: str) -> Dict[str, Any]:
    """Checks and previews the print-proof example. Returns the preview; saves nothing."""
    summary = bim.model_summary(model_id=model_id)
    print(f"Model {summary['modelId']} at revision {summary['revision']}: {summary['elementCount']} elements")
    example = bim.reference(example="print-proof")
    checked = bim.check(example["source"], model_id=model_id)
    if checked.get("status") != "ok":
        raise SystemExit(f"The check found problems: {json.dumps(checked.get('findings'), indent=2)}")
    # Run the script the check just read, by its id.
    preview = bim.run({"id": checked["script_id"]}, model_id=model_id)
    if preview.get("status") != "previewed" or "apply_with" not in preview:
        raise SystemExit(preview.get("message") or f"No applicable preview ({preview.get('status')}).")
    print(f"Preview: {preview['label']} ({preview['status']})")
    changes = preview.get("changes", {})
    print(f"Would create {changes.get('creates', 0)}, edit {changes.get('edits', 0)}, delete {changes.get('deletes', 0)}")
    for item in preview.get("report", []):
        print(f"- {item['label']}")
    return preview


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--url", default="http://127.0.0.1:3333/mcp", help="the core tool server's Streamable HTTP address")
    parser.add_argument("--model", default="demo", help="the model id")
    parser.add_argument("--apply", action="store_true", help="after the preview, ask in the terminal and land it if you say yes")
    args = parser.parse_args()
    with CoreClient(args.url, approve=ask_in_terminal) as bim:
        preview = preview_print_proof(bim, args.model)
        if args.apply:
            if preview.get("approval_asks") != "every_time" or preview.get("lands_without_approval"):
                raise SystemExit("Use an interactive approval server (--approve ask) and a model requiring approval.")
            landed = bim.apply(preview["apply_with"])
            print(landed.get("message", landed) if isinstance(landed, dict) else landed)


if __name__ == "__main__":
    main()
