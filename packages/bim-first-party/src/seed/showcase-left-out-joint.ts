// SPDX-License-Identifier: Apache-2.0
import { landImport, planIfcImport, type ImportPort, type ImportProduct, type ImportSource, type ModelState } from "@permitzip/bim-kernel";

/**
 * On G-912: an imported duct whose neighbour stays on the linked model. The file joins a 3 m duct to a piece 50 mm
 * long, which is too short for routing, so only the duct lands, open at that end. Nobody edited it, so the quantities it
 * kept from its file still describe it.
 */
const SOURCE = "showcase-left-out-joint";
const STOREY = `${SOURCE}-level-1`;
const SYSTEM = `${SOURCE}-supply`;
const DUCT = "3lEfToUtDuCt0dQX3x8vUa";
const SHORT = "3lEfToUtShOrT0dQX3x8vU";
export const LEFT_OUT_JOINT_DUCT_ID = `imp.${SOURCE}.${DUCT}`;
export const LEFT_OUT_JOINT_SHORT_ID = `imp.${SOURCE}.${SHORT}`;
/** The duct's system: kept off the Showcase's air schematics, as other demo systems are. */
export const LEFT_OUT_JOINT_SYSTEM_ID = `imp.${SOURCE}.${SYSTEM}`;

/** North of G-912's partition, well clear of the buildings. */
const [X0, Y0, Z] = [-200_000, 253_000, 3000];

function piece(globalId: string, name: string, from: number, to: number, port: ImportPort): ImportProduct {
  const at = (x: number, y: number, z: number) => ({ x: X0 + x, y: Y0 + y, z });
  const bounds = { min: at(from, -150, Z - 100), max: at(to, 150, Z + 100) };
  return {
    sourceId: globalId, entity: "IfcDuctSegment", physical: true, predefinedType: null, objectType: null, name, longName: null, tag: null, storeyId: STOREY,
    typeId: null, typeName: null, hostId: null, groupIds: [SYSTEM],
    geometry: {
      extrusions: [{ base: [at(from, -150, Z - 100), at(from, 150, Z - 100), at(from, 150, Z + 100), at(from, -150, Z + 100)], along: { x: to - from, y: 0, z: 0 }, rectangle: { x: 200, y: 300 } }],
      bounds, unread: null,
    },
    placement: { origin: { x: 0, y: 0, z: 0 }, xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds },
    properties: { Mechanical: { "System Classification": "Supply Air", "System Name": "Supply Air 912" } },
    keptSets: [{ name: "Qto_DuctSegmentBaseQuantities", kind: "quantities", properties: [{ name: "Length", value: { kind: "quantity", quantity: "length", value: to - from, unit: "mm" } }] }],
    overall: { width: null, height: null }, material: null, ports: [port],
  };
}

export function leftOutJointSource(): ImportSource {
  const port = (id: string, to: string): ImportPort => ({ id, name: id.slice(-6), position: null, flow: "SOURCEANDSINK", connectedTo: [to], direction: null, across: null, domain: null });
  return {
    id: SOURCE, label: "G-912 duct with a short piece (synthetic IFC)", disciplines: ["mechanical"], storeys: [{ sourceId: STOREY, name: "Level 1", elevationMm: 0 }],
    groups: [{ sourceId: SYSTEM, entity: "IfcDistributionSystem", name: "Supply Air 912", predefinedType: "AIRCONDITIONING", objectType: "Supply Air", memberIds: [DUCT, SHORT] }],
    products: [piece(DUCT, "Duct 300x200", 0, 3000, port(`${DUCT}-p1`, `${SHORT}-p1`)), piece(SHORT, "Duct 300x200, 50 long", 3000, 3050, port(`${SHORT}-p1`, `${DUCT}-p1`))],
    unreadable: [],
  };
}

/** The Showcase with the duct landed as the importer lands it, and the short piece left on the linked model. */
export function showcaseLeftOutJoint(model: ModelState): ModelState {
  const plan = planIfcImport(leftOutJointSource(), { model, referenceId: SOURCE, sourceKey: SOURCE });
  const duct = plan.records.find((r) => r.id === LEFT_OUT_JOINT_DUCT_ID);
  if (duct?.kind !== "run_segment" || duct.links.end?.elementId !== LEFT_OUT_JOINT_SHORT_ID) throw new Error(`G-912: the file's joint wasn't read (${JSON.stringify(plan.report.classes)})`);
  const landed = landImport(model, plan.records);
  if (landed.dropped.length !== 1 || landed.dropped[0]?.id !== LEFT_OUT_JOINT_SHORT_ID || landed.dependents.length > 0) throw new Error(`G-912: only the short piece should stay linked (${JSON.stringify([...landed.dropped, ...landed.dependents])})`);
  return landed.model;
}
