"""Moved to packages/bim-ifc-witness/fidelity/mutate_services.py. This shim keeps the old command working."""
from pathlib import Path
import runpy

_source = Path(__file__).resolve()
_load = runpy.run_path(str(_source.parents[1] / "ifc_witness_shim.py"))["load"]
globals().update(_load(_source, __name__))
