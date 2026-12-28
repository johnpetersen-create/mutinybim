# @permitzip/bim-editor-contracts

The contracts the MutinyBIM Building Model editor shares with the apps and
add-ons around it: request and response types, their zod schemas, and the
small request helpers that go with them. Apache-2.0.

Depend on this package when you need the shapes the editor sends and reads
(a host serving change orders or signing, an add-on reading linked levels or
drawing-set results) but not the editor itself. It imports no editor or host
code. Its only MutinyBIM dependencies are `@permitzip/bim-kernel`,
`@permitzip/bim-editor-host`, `@permitzip/bim-sync` and `@permitzip/bim-sheets`.

Import each contract by its path:

```ts
import type { SheetTitle } from "@permitzip/bim-editor-contracts/building-model/sheet-title"
import { issueSummarySchema, type PrintSetResult } from "@permitzip/bim-editor-contracts/bim/drawing-set-results"
```

| Path | What it holds |
| --- | --- |
| `bim/change-orders/*` | Change order model, schemas and the read of what changed between two revisions |
| `bim/code-change/*` | Code-of-record change requests, answers, standings and their words |
| `bim/cost-source/*` | Cost source types and schemas |
| `bim/questions/*` | Question threads, links, notices, readers' words and shared threads |
| `bim/responsibilities/*` | Responsibilities model, policy, pin scope, requests and schemas |
| `bim/signing/*` | Signing requests, schemas, relying party id, verification and words |
| `bim/library/definitions-client` | Reading firm materials and visual assets |
| `bim/merge/model`, `bim/identity/host-provider`, `bim/json`, … | Merge previews, identity, JSON helpers and other shared shapes |
| `building-model/*` | Branches, linked models and levels, IFC import and export, sheets, views and route defaults |
| `page-build`, `read-answer` | The page build stamp and reading a typed answer from a response |

Existing imports keep working. Each original editor source file re-exports
the contract, including the paths previously published under
`@permitzip/bim-editor/contracts/...`.

The request clients accept host ports and share the error from
`host/unavailable`. A host without a port can recognize that error through
either package path.

A few contract files stay in `packages/bim-editor/src/contracts` because they
need the editor or a heavier package: the part geometry engine, firm part versions,
the library port, add-on loading and the air pressure readout.
