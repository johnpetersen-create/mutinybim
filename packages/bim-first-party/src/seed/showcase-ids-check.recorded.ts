// SPDX-License-Identifier: Apache-2.0
// Recorded from ifc.checkIds on the Showcase by packages/bim-script/__tests__/ifc-check-ids.test.ts. Don't edit it by hand.
import type { IdsCheckRow } from "./showcase-ids-check";

export const RECORDED_IDS_CHECKS: { readonly modelId: string; readonly revision: number; readonly schema: string; readonly rows: readonly IdsCheckRow[] } = {
  "modelId": "showcase-demo",
  "revision": 10635,
  "schema": "IFC4X3_ADD2",
  "rows": [
    {
      "ids": "Every door records which way it opens",
      "requirement": "MutinyBIM_Placement.OpensToward = +Y (IFCLABEL)",
      "status": "PASS",
      "doors": "73 of 73",
      "result": "Every door has it."
    },
    {
      "ids": "Every door is existing work",
      "requirement": "MutinyBIM_Organization.Status = EXISTING (IFCLABEL)",
      "status": "FAIL",
      "doors": "70 of 73",
      "result": "3 without it: missing-property (D-RENO-B, RS2, RS1)"
    },
    {
      "ids": "Every door is classified",
      "requirement": "A classification in Uniclass 2015",
      "status": "NOT CHECKED",
      "doors": "—",
      "result": "Classification facets aren't read yet (unsupported-ids)."
    }
  ]
};
