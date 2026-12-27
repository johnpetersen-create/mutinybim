"""Compatibility loader for the two former IFC witness directories."""
from pathlib import Path
import runpy
import sys


def load(source, name):
    folder = {"ifc-fidelity-witness": "fidelity", "ifc-interchange": "interchange"}[source.parent.name]
    target = Path(__file__).resolve().parents[1] / "packages" / "bim-ifc-witness" / folder / source.name
    # The scripts import their siblings by name and some consume command arguments.
    # Keep those paths and arguments local to the invocation, even on SystemExit.
    search, argv = sys.path[:], sys.argv[:]
    try:
        sys.path.insert(0, str(target.parent))
        api = runpy.run_path(str(target), run_name=name)
        return {key: value for key, value in api.items() if not key.startswith("__")}
    finally:
        sys.path[:] = search
        sys.argv[:] = argv
