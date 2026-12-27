# Review incoming documents and prepare a discipline brief

The local intake report compares requirements with the explicit document
inventory you supply. It groups signed originals, editables, supplements,
templates, out-of-project files and undefined inputs. The document name is
not proof that it is the requested file or that a signature is authentic.

An exact code match is a candidate. Confirm it only by naming the
requirement, reviewer, exact source revision and SHA-256. A changed or
incomplete source leaves its requirement unconfirmed. A signed-original
requirement without recorded signature evidence is also unconfirmed. An
empty folder does not count as a received document.

```sh
mutiny intake board inventory.json
mutiny intake board inventory.json --v2
mutiny intake brief structural-brief-input.json --markdown > structural-brief.md
```

By default the board keeps its v1 receipt. To name a requirement's `owner`
or count inputs by category, requirement status and supplement revision, use
`--v2` or `documents.projectIntakeBoard(intake, "v2")`. The v1 board refuses
named owners. A v2 review claim can still have an incomplete read or lack
signature evidence. Only a `confirmed` status counts as reviewed.

The inventory input supplies the project name, file inventory, requirements and
confirmations. The brief input includes that inventory plus the receiving
discipline, scope, permitted actions, facts, decision requests and whether
the instructions were read completely. Only eligible facts backed by a
confirmed source revision enter the brief. If an import is truncated or
not read, the brief explains what was not reviewed and stays in review.

Both commands only produce previews on standard output. They do not read
the files named by the source references, authenticate signatures, modify
the model, or send anything. For an in-editor preview see Showcase
**Q-005** and the `discipline-brief` example.

## Compare room layouts with a client review

Before design, open the last client-visible plan, later redlines and owner
decisions. Reconcile revisions and room identities. Check the model summary
for `client_review` and `review_notes`. A model can have written notes without
a measurable layout. Record unresolved choices as assumptions. On a new
project with no reviewed issue, the summary explains the gap and edits can
proceed.

Use the native Storybook to keep a reviewed count with the model. No external
connector is required. In the script kit, prepare a draft with
`documents.reviewedLayout` and pass it to `ctx.decisions.record`. For example,
the following records two uses in a synthetic room. Replace the space and type
IDs with native IDs, and the points with model coordinates in millimeters.
Use a source label suitable for everyone with access to the model.

```ts
const draft = documents.reviewedLayout({
  spaceId: "studio", typeIds: ["tr-duplex", "gfci-duplex"],
  source: "Client markup E1 revision B", label: "Studio outlets",
  decidedBy: "Design coordinator", count: 2,
  targets: [
    { use: "Board", x: 500, y: 100, toleranceMm: 150, wallId: "south" },
    { use: "Desk", x: 4200, y: 900, toleranceMm: 250 },
  ],
});
ctx.decisions.record(draft);
```

On a disposable copy of Showcase, run the `reviewed-layout` example to
inspect the draft for the print room on E-101. To store it, set `record`
to `true`, inspect the preview and apply it. The layout warning is advisory.
Showcase also enforces strict provenance. Saving a space determination,
even a draft, protects edits to that room under the existing decision rules.

The count includes each placed part of a listed type in the physical room once.
Include all relevant type variants. Omit separate equipment types when counting
general use. For a supply air layout, use diffuser type IDs and the reviewed air
outlet points. Each target needs a distinct part. A wall or height can be
specified. The same tolerance applies to plan distance and height separately.

Run the default model checks or inspect a script preview. A count of nine
against two yields a warning of +7. A moved desk point can warn at the same
count. The agent sees changed warnings first, then the largest quantity
differences. The brief shows up to 12 warnings and 12 matches in detail,
plus a directory of up to 40 more scopes. Query the full review records for
the affected rooms before designing. Explain exceptions and keep the normal approval process. To replace a
review of the same scope, use `ctx.decisions.supersede` with the existing
determination ID and the replacement value, inputs, title, public note, reason and
author. Keep the previous decision for history.

The comparison covers the named parts and rooms only. It cannot determine
whether a newer document exists, infer unrecorded uses, or establish code
compliance. Check the source again after a design change or a new issue.
