# SHACL checks for an IFC relationship graph

This opt-in exported-graph check uses
[W3C SHACL Core](https://www.w3.org/TR/shacl/). It keeps STEP relationship
instances as nodes, so two equal-looking fills do not disappear into one RDF
edge. It provides one deliberately narrow profile, not an ifcOWL exporter or
a restriction on IFC tools generally.

From the repo root after `npm ci`:

```sh
node --import tsx packages/bim-formal/ifc/fixture.mts false > wall.ifc
node --import tsx packages/bim-formal/shacl/export-graph.mts wall.ifc > wall.nt
```

The export is N-Triples. Nodes are identified by their source IFC digest plus
STEP record number. The tool projects only IFC4X3_ADD2 door/window occurrences,
walls, openings, fills, voids and their GlobalIds. The shape expects at least
one door/window and asks if each such occurrence fills exactly one real
opening, with exactly one void relationship to a wall with a valid-looking
GlobalId. Roof lights or doors hosted by other elements aren't supported in
this profile. It does not check dimensions, geometry, property delivery,
GlobalId uniqueness or building-code rules.

Use a separately installed SHACL checker, not an npm/application dependency.
The fixture was run with the Apache-2.0 [pySHACL](https://github.com/RDFLib/pySHACL)
0.40.2. One reproducible choice is:

```sh
python -m venv .venv-shacl
.venv-shacl/bin/python -m pip install pyshacl==0.40.2
.venv-shacl/bin/python packages/bim-formal/shacl/check-graph.py wall.nt
```

On Windows use `.venv-shacl\Scripts\python.exe`. The check reads local
N-Triples and the built-in Turtle shapes. It doesn't load remote graphs,
run custom extensions, or infer extra statements. Exit 0 means the projection
conformed to the profile, exit 1 a validation mismatch, and exit 2 a setup or
parse error. The JSON result includes graph and shape hashes and the machine
identifiers for violated constraints. Don't send project graphs to an external
service to use this tool.

The [fixture runner](../ifc/README.md#combined-interop-fixture-run) tests a
normal exported door and rejects a missing fill, a duplicate fill, a host
of the wrong class, and a model to which the profile has no applicable filler.
