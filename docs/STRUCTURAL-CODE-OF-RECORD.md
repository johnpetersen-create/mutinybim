# Structural Code of Record

Model settings record the Structural code basis in the existing model-wide
`code_of_record.*` determinations. The Codes dialog has independent slots for:

| Code family | Determination key | Example reader key |
| --- | --- | --- |
| IBC | `code_of_record.structural` | `structural` |
| ASCE 7 | `code_of_record.structural.asce7` | `structural.asce7` |
| AISC 360 | `code_of_record.structural.aisc360` | `structural.aisc360` |
| ACI 318 | `code_of_record.structural.aci318` | `structural.aci318` |
| NDS | `code_of_record.structural.nds` | `structural.nds` |
| SDPWS | `code_of_record.structural.sdpws` | `structural.sdpws` |
| IRC | `code_of_record.structural.irc` | `structural.irc` |
| AISI S100 | `code_of_record.structural.aisi_s100` | `structural.aisi_s100` |
| AISI S240 | `code_of_record.structural.aisi_s240` | `structural.aisi_s240` |
| TMS 402 | `code_of_record.structural.tms402` | `structural.tms402` |
| AISI S400 | `code_of_record.structural.aisi_s400` | `structural.aisi_s400` |

An edition in the list is one a project can record. The steel checks are written
for AISI S100-16, and S240 and S400 of 2015 or 2020, and each needs its own
record. S400 is asked for only where a panel braces the building for
earthquakes, and has to be of the same year as S240. Under any other edition,
such as S100-24 or S240-26, they stay unchecked and say so: no edition stands in
for another. Which one a building code adopts is the
project's to record with its source; it is never inferred from the IBC edition.
AISI S230-19 (`structural.steelPrescriptive`) compares a house with typed-in
limits and is no part of a wall's or floor's design, so it asks for no record.

Each record uses the kernel's existing `CodeOfRecord` fields and determination
history. The source or project reference is saved in the determination's
`source_reference` input. A recorded determination is the confirmed current
entry for that slot; saving an unconfirmed entry writes a `draft` determination
and leaves the current code of record unchanged. A missing recorded entry is
unresolved. The form requires a source reference when recording a new
Structural entry; older records without one remain readable and are shown as
stored.

Future calculations can use the existing kernel readers without a Structural
registry or kernel extension:

```ts
readRecordedCode(model.elements, "structural.aisc360")
```

The returned `code` contains the recorded instrument and edition. A consumer
that also needs provenance can read the corresponding model determination's
`source_reference` input. In `@permitzip/bim-script`, declare
`reads: { kinds: ["determination"] }` and read the same keys through
`ctx.model.ofKind("determination")` or `ctx.decisions.query`.
`packages/bim-script/examples/structural-code-of-record.ts` demonstrates the
read-only path.

Recording an edition does not validate its adoption, resolve conflicts with
the jurisdiction, create Model Settings design criteria, choose LRFD or ASD,
or authorize a calculation. Structural consumers must explicitly require the
specific confirmed code family and any other design inputs they need.
