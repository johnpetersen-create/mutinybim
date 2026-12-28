"""Moved to packages/bim-formal/shacl/check-graph.py. This shim keeps the old command working."""
import runpy
from pathlib import Path

target = Path(__file__).resolve().parents[3] / "packages" / "bim-formal" / "shacl" / "check-graph.py"
# run_path sets argv[0] for the command and restores it for importing callers.
_api = runpy.run_path(str(target), run_name=__name__)
globals().update({name: value for name, value in _api.items() if not name.startswith("_")})
