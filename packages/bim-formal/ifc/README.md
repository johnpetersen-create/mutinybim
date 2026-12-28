# IFC exchange verification pilot

This is an opt-in developer check. It changes no editor, production IFC write,
MCP tool, CI job or runtime dependency. The fixture is a synthetic wall with a
door, written by the ordinary MutinyBIM export path.

## GlobalId and reference integrity

Run the standalone read-only check on a local export:

```sh
node --import tsx packages/bim-formal/ifc/fixture.mts false > wall.ifc
node --import tsx packages/bim-formal/ifc/check-integrity.mts wall.ifc
node --import tsx --test packages/bim-formal/ifc/check-integrity.test.mts
```

The check covers valid, unique GlobalIds on IfcRoot instances and closure of
local STEP references, including references inside lists and typed values.
GlobalIds are compared case-sensitively across objects, property definitions,
and relationships. STEP numbers are not object identities. They are used
only to resolve local references and identify offending records in diagnostics.

The checker uses the repository's STEP reader and the installed web-ifc
IFC4X3 class metadata. It does not initialize WASM or add a dependency.
It accepts UTF-8 STEP files declaring IFC4X3_ADD2, up to 32 MiB, with one
plain DATA section and simple entity instances. It refuses incomplete input,
unsupported syntax or entity classes, duplicate STEP instance numbers, and
files with no IfcRoot instances. It does not validate IFC attribute types,
reference target classes, geometry, or schema WHERE rules.

Exit 0 means the scoped checks pass. Exit 1 means they found an invalid or
duplicate GlobalId or a missing local reference target. Exit 2 means the file
could not be checked. The JSON result has the source SHA-256, instance counts,
and explicit findings. Tests use the actual exporter and independently change
GlobalIds or references, including inside typed aggregates. A reordered and
renumbered version of the same export still passes.

## Delivery requirements (IDS)

After the repo's normal `npm ci`, use local Node 22+ and Python 3.11+ with its
standard library. Run from the repository root:

```sh
node --import tsx packages/bim-formal/ifc/fixture.mts false > wall.ifc
python packages/bim-formal/ifc/check-ids.py packages/bim-formal/ifc/wall-delivery.ids wall.ifc
```

The version 1.0 [buildingSMART IDS](https://github.com/buildingSMART/IDS)
fixture requires a non-null `IFCBOOLEAN` value for
`Pset_WallCommon.IsExternal` on at least one exactly matching `IFCWALL`.
Both `false` and `true` pass. Replacing `false` with `missing` in the fixture
command leaves that property out and demonstrates exit 1.

The checker deliberately accepts one small IDS profile: literal, exact
`IFCWALL`, `IFCDOOR`, `IFCWINDOW`, or `IFCSLAB` applicability with a minimum
of one match, plus one required Boolean property per specification. It
recognizes direct property sets and occurrence-over-type precedence. It rejects
unsupported requirements, input schemas and ambiguous property definitions
instead of reporting a pass for them. It is not a general IDS implementation,
an XML schema validator, a geometry/fidelity check, or a full IFC validator.
There is no network access or external XML entity resolution. Limits are
64 KiB for IDS and 32 MiB for IFC.

Exit codes are 0 for all listed requirements passed, 1 for a mismatch or no
applicable occurrence, and 2 for input the checker cannot evaluate. A completed
result is JSON with file digests, the exact evaluated requirement, and the
per-GlobalId result. Don't treat an absence of results as a delivery pass.

The authoring fixture and two control exports were independently checked with
IfcTester 0.9.0. IfcTester is LGPL and was used for external corroboration only.
It isn't needed or installed by this repository.

## Fidelity of one import proposal receipt

The optional checker accepts a JSON report from an import and a separately
supplied list of expected claims:

```sh
node --import tsx packages/bim-formal/ifc/check-fidelity.mts import-report.json expectations.json
```

Each expectation names the occurrence by its source GlobalId, the array
(`fieldChecks` or `openingGeometryChecks`), its claim label, the expected
outcome, and both typed values. The checker refuses false consistency such as
a receipt calling unequal values preserved. A missing row on a bounded or
older receipt does not count as passing. This checks the recorded evidence,
not a fresh measurement of arbitrary IFC geometry.

To generate and compare real receipts, use a worktree containing
[#443's import evidence](https://github.com/permitzip/mutinybim/pull/443), pinned
for this pilot to `ef30e6f76122b6b819eaec52f5db98512cecdc8c`, together with the
verification changes. Run:

```sh
node --import tsx packages/bim-formal/ifc/fidelity-fixtures.mts proof-fidelity
```

The output directory must not exist. Three actual local import proposals
cover an unchanged door, a source bottom shifted by 75 mm, and an ambiguous
source fill chain. Each fixture independently names expected source and stored
values and the runner also inspects the landed door's stored host GlobalId
and plan position. Main remains unchanged. This check is expected to fail on a
checkout predating #443's report fields. The standalone receipt checker remains
usable on a separate checkout with a real report JSON from the #443 branch.

## Combined interop fixture run

Install the optional external SHACL validator in a disposable virtual
environment as described in the [SHACL guide](../shacl/README.md). Then pass
that environment's Python executable:

```sh
node --import tsx packages/bim-formal/ifc/interop-fixtures.mts /path/to/venv/bin/python proof-interop
```

This runs positive and negative IDS and SHACL fixtures, and exercises the
standalone receipt checker's false-pass rejection. It does not claim #443's
end-to-end result. Both fixture runners emit `evidence.json` beside their
input/output artifacts and identify the checkout revision, scope, result,
tool version and file hashes. These are fixture-level results, not formal
proofs about the full application or about building-code compliance.
