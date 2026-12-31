// SPDX-License-Identifier: Apache-2.0
// Recorded from ifc.exportReport on the Showcase by packages/bim-script/__tests__/ifc-export-report.test.ts. Don't edit it by hand.
import type { IfcApproximationRow, IfcCoverageRow } from "./showcase-ifc-export-coverage";

export const RECORDED_IFC_EXPORT_COVERAGE: { readonly modelId: string; readonly revision: number; readonly schema: string; readonly rows: readonly IfcCoverageRow[]; readonly approximated: readonly IfcApproximationRow[] } = {
  "modelId": "showcase-demo",
  "revision": 10943,
  "schema": "IFC4X3_ADD2",
  "rows": [
    {
      "ifcClass": "IfcWall",
      "propertySet": "every one",
      "quantitySet": "every one"
    },
    {
      "ifcClass": "IfcSlab",
      "propertySet": "some",
      "quantitySet": "some"
    },
    {
      "ifcClass": "IfcBeam",
      "propertySet": "every one",
      "quantitySet": "every one"
    },
    {
      "ifcClass": "IfcColumn",
      "propertySet": "every one",
      "quantitySet": "every one"
    },
    {
      "ifcClass": "IfcFooting",
      "propertySet": "every one",
      "quantitySet": "every one"
    },
    {
      "ifcClass": "IfcDoor",
      "propertySet": "every one",
      "quantitySet": "none"
    },
    {
      "ifcClass": "IfcWindow",
      "propertySet": "every one",
      "quantitySet": "none"
    },
    {
      "ifcClass": "IfcDuctSegment",
      "propertySet": "every one",
      "quantitySet": "every one"
    },
    {
      "ifcClass": "IfcPipeSegment",
      "propertySet": "every one",
      "quantitySet": "every one"
    },
    {
      "ifcClass": "IfcBuildingElementProxy",
      "propertySet": "every one",
      "quantitySet": "none"
    }
  ],
  "approximated": [
    {
      "kind": "proxy",
      "ifcClasses": "IfcBuildingElementProxy"
    },
    {
      "kind": "predefined_type",
      "ifcClasses": "IfcCableCarrierFitting"
    },
    {
      "kind": "placeholder_body",
      "ifcClasses": "IfcAirTerminal, IfcBoiler, IfcBuildingElementProxy, IfcCovering, IfcDamper, IfcDiscreteAccessory, IfcDistributionChamberElement, IfcDoor, IfcElectricDistributionBoard, IfcFilter, IfcFireSuppressionTerminal, IfcFlowMeter, IfcGeographicElement, IfcLightFixture, IfcOutlet, IfcPipeFitting, IfcPump, IfcSanitaryTerminal, IfcStackTerminal, IfcSwitchingDevice, IfcTank, IfcUnitaryEquipment, IfcValve, IfcWasteTerminal"
    },
    {
      "kind": "no_body",
      "ifcClasses": "IfcElementAssembly"
    },
    {
      "kind": "mesh",
      "ifcClasses": "none"
    },
    {
      "kind": "without_recesses",
      "ifcClasses": "none"
    }
  ]
};
