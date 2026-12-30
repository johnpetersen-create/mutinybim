# IFC export cross-check

An optional check of the whole Showcase IFC export (#2119). It exports the
Showcase through the script kit, the same way as the `export-ifc` example, then
reads the file back with IfcOpenShell, a reader that shares no code with our
writer. It compares what the file holds with what the export says it wrote
(`exported_files[0].metadata`).

It is not a required check and never runs in the default tests. The
[IFC export cross-check workflow](../../../.github/workflows/ifc-export-crosscheck.yml)
runs it nightly and by hand, with IfcOpenShell pinned in
[requirements.txt](requirements.txt), and keeps the JSON report and a short
summary as the job's artifact. It adds no MCP tool and changes no product code.

## Run it

From the repository root, with a new output directory:

```sh
node --import tsx packages/bim-ifc-witness/export-crosscheck/capture.ts out/ifc-crosscheck
python packages/bim-ifc-witness/export-crosscheck/crosscheck.py out/ifc-crosscheck --report report.json
```

The capture writes `showcase.ifc` and `showcase.export.json`: the export's
metadata as the tool answer returned it, the file's size and its SHA-384. The
checker refuses a file whose size or SHA-384 differs.

Without IfcOpenShell the checker says it was skipped and exits 0. With
`--require` (the workflow passes it) it exits 2 instead. `--skip-geometry`
leaves out the slow part. Exit 1 means a check failed; the report names what.

## What it checks

| Check | Passes when |
|---|---|
| `counts` | The file's own counts match `metadata.counts`: storeys, spaces, zones, systems, circuits, elements, openings, planned parts, ports, types, assemblies, property and quantity sets, classification systems, references and classified objects. |
| `by_entity` | Each entity `metadata.by_entity` lists is in the file that many times. Aggregations count only those an element owns, not the project › site › building › storey tree. |
| `set_coverage` | Per class, as many elements carry a property set and a quantity set of their own as `metadata.coverage` says. |
| `global_ids` | Every `IfcRoot` has a valid 22-character GlobalId, and no two are the same. |
| `spatial` | One project, and every site, building and storey aggregated into its parent. Every element is contained in a spatial structure, or is part of another element (aggregated, nested, voiding or covering). |
| `geometry` | Every `Body` builds with `ifcopenshell.geom`, with vertices that are all finite. Elements with no body are listed by class, next to the export's warnings. |
| `schema` | `ifcopenshell.validate` finds no type or cardinality issue. |

`elements` follows the export's own rule: every IfcElement and alignment, less
feature elements (openings) and the typical-layout assemblies, which carry a
`MutinyBIM_Typical` set and are counted in `assemblies`.

## Tests

```sh
cd packages/bim-ifc-witness/export-crosscheck
python -m unittest discover -s .
```

The pure parts and the skip path need only Python. The tests on a tiny
in-memory fixture run where IfcOpenShell is installed and are skipped
otherwise.

This is not a general IFC equivalence check. It does not compare geometry with
the model, only that each body builds. The [fidelity witness](../fidelity/README.md)
proves import and re-export on small synthetic fixtures instead.
