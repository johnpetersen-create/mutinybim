import type { DisciplineDef, DisciplineGroup, ImportedClass } from "@permitzip/bim-kernel";

const MEP: DisciplineGroup = { id: "mep", label: "MEP" };

/** What this trade wraps its pipes and ducts in. */
const MECHANICAL_CLASSES: readonly ImportedClass[] = [{ entity: "IfcCovering", only: ["INSULATION", "SLEEVING", "WRAPPING"] }];

/** The Mechanical add-on's discipline row (stored id frozen since round 1). Its default responsible role only suggests whom to name; who is responsible is the model's responsibility record. */
export const MECHANICAL_DISCIPLINES: readonly DisciplineDef[] = [{ id: "mechanical", label: "Mechanical", group: MEP, display: { colour: "#16a34a" }, defaultResponsibleRole: "Mechanical engineer of record", ifc: { systemType: "MECHANICAL" }, sheetPrefixes: ["M", "MD"], importedClasses: MECHANICAL_CLASSES },
  { id: "mechanical.automation", label: "Building Automation", parent: "mechanical", group: MEP, display: { colour: "#0e7490" }, sheetPrefixes: ["BA"] },
];
