// SPDX-License-Identifier: Apache-2.0
// Recorded from an IFC export of the Showcase by packages/bim-ifc/__tests__/ifc-record-evidence-showcase.test.ts. Don't edit it by hand.
import type { ExportRecordEvidence } from "@permitzip/bim-kernel/formats";

export const RECORDED_IFC_RECORD_EVIDENCE: ExportRecordEvidence & { readonly project: { readonly id: string; readonly name: string } } = {
  "project": {
    "id": "local",
    "name": "showcase-demo"
  },
  "modelId": "showcase-demo",
  "revision": 5448,
  "rows": [
    {
      "id": "w-l1-core",
      "state": "checked",
      "globalId": "3h1n3jmhzGxhgP73hjj3aH"
    },
    {
      "id": "grid-a",
      "state": "unsupported",
      "reason": "This export does not identify this record as a separate IFC object."
    },
    {
      "id": "sheet-a101",
      "state": "not_checked",
      "reason": "This record was not checked for its own IFC object."
    },
    {
      "id": "no-such-record",
      "state": "not_found",
      "reason": "No eligible record was found for this ID in the reviewed model."
    }
  ]
};
