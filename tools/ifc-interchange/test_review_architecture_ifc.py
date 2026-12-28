"""Moved to packages/bim-ifc-witness/interchange/test_review_architecture_ifc.py. This shim keeps the old command working."""
from pathlib import Path
import runpy

_source = Path(__file__).resolve()
_load = runpy.run_path(str(_source.parents[1] / "ifc_witness_shim.py"))["load"]
globals().update(_load(_source, __name__))
