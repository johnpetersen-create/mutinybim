# IFC witnesses

Opt-in, synthetic proofs that IFC data survives MutinyBIM's import and export,
each read back by an independent IfcOpenShell checker. The checkers don't run
in CI. One Jest test does: it builds the four plumbing examples and fails when
the pipe, inline accessory and covering counts `verify_services.py` pins no
longer match them. Nothing here gates a release, adds an MCP tool or adds a
product dependency. None of it is a general IFC schema or model equivalence check.

| Folder | What it does | What it needs |
|---|---|---|
| [fidelity](fidelity/README.md) | Captures an IFC source, the import branch, its receipt and a re-export, then checks bodies, typed properties, relationships and the landed native records. | A MutinyBIM checkout with its Node dependencies, and IfcOpenShell 0.8.5 for the checkers. |
| [interchange](interchange/review_architecture_ifc.py) | Reviews the IFC4 and IFC4X3 files exported from the `ifc-interchange-architecture` example. See [Headless IFC exchange](../../docs/IFC-INTERCHANGE.md). | Python with IfcOpenShell 0.9.0, numpy and pytest. No MutinyBIM code. |

The Python checkers import no MutinyBIM code, so they can review files from any
writer. The fidelity capture scripts (`*.ts`) run from the repository root with
`node --import tsx`. Besides the kernel, first-party add-ons, IFC, sync, civil
and MCP example packages, they read three things that are not package exports:
the IFC package's test fixtures, the kernel's element-kind registry and the
model server's import landing code. That is why they need a checkout.

The old `tools/ifc-fidelity-witness` and `tools/ifc-interchange` paths still
work through shims.
