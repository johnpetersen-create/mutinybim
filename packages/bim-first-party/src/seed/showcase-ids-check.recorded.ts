// SPDX-License-Identifier: Apache-2.0
// Recorded from ifc.checkIds on the Showcase by packages/bim-script/__tests__/ifc-check-ids.test.ts. Don't edit it by hand.
import type { IdsCheckRow } from "./showcase-ids-check";

export const RECORDED_IDS_CHECKS: { readonly modelId: string; readonly revision: number; readonly schema: string; readonly rows: readonly IdsCheckRow[] } = {
  "modelId": "showcase-demo",
  "revision": 11188,
  "schema": "IFC4X3_ADD2",
  "rows": [
    {
      "ids": "Every door records which way it opens",
      "requirement": "MutinyBIM_Placement.OpensToward = +Y (IFCLABEL)",
      "status": "PASS",
      "doors": "81 of 81",
      "result": "Every door has it."
    },
    {
      "ids": "Every door is existing work",
      "requirement": "MutinyBIM_Organization.Status = EXISTING (IFCLABEL)",
      "status": "FAIL",
      "doors": "78 of 81",
      "result": "3 without it: missing-property (D-RENO-B, RS2, RS1)"
    },
    {
      "ids": "Every door sits in a storey",
      "requirement": "In IFCBUILDINGSTOREY (partOf)",
      "status": "PASS",
      "doors": "81 of 81",
      "result": "Every door has it."
    },
    {
      "ids": "Every door carries a material",
      "requirement": "Any assigned IFC material",
      "status": "FAIL",
      "doors": "0 of 81",
      "result": "81 without it: missing-material (D-RENO-B, D-RENO-C +79)"
    },
    {
      "ids": "Every door is classified",
      "requirement": "A classification in Uniclass 2015",
      "status": "FAIL",
      "doors": "0 of 81",
      "result": "81 without it: missing-classification (D-RENO-B, D-RENO-C +79)"
    },
    {
      "ids": "Every door name matches a pattern",
      "requirement": "Name matches xs:pattern \"D-[0-9]+\"",
      "status": "FAIL",
      "doors": "1 of 81",
      "result": "80 without it: different-name (D-RENO-B, D-RENO-C +78)"
    },
    {
      "ids": "Unsupported XSD fractionDigits facet",
      "requirement": "Name matches xs:fractionDigits \"2\" (unsupported)",
      "status": "NOT CHECKED",
      "doors": "—",
      "result": "Unsupported XSD fractionDigits facet (unsupported-ids)."
    }
  ]
};
