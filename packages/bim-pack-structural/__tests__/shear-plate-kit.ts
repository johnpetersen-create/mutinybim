// SPDX-License-Identifier: Apache-2.0
import { executeCommand, withUpgradePolicy, asElementId, asRevision, DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import type { Command } from "@permitzip/bim-kernel/commands";
import type { ModelState } from "@permitzip/bim-kernel/types";
import type { ShearPlateRequest } from "../src/fabrication/request";

/** One beam between two columns, 20 ft apart unless `span` says otherwise, turned `turnDeg` in plan. Synthetic: nobody designed it. */
export interface FrameOptions {
  readonly turnDeg?: number; readonly span?: number; readonly beam?: string; readonly column?: string; readonly columnTurn?: number; readonly at?: readonly [number, number];
  readonly beamValues?: Readonly<Record<string, string | number>>; readonly columnValues?: Readonly<Record<string, string | number>>; readonly height?: number; readonly more?: readonly Command[];
}
const IN = 25.4;
export const TOP = 3657.6;

export function run(model: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

export function shearPlateFrame(o: FrameOptions = {}): ModelState {
  const { turnDeg = 90, span = 6096, beam = "W18X35", column = "W10X33", at = [0, 0], height = 4000 } = o, turn = (turnDeg * Math.PI) / 180;
  const end = { x: at[0] + span * Math.cos(turn), y: at[1] + span * Math.sin(turn) }, start = { x: at[0], y: at[1] }, levelId = asElementId("L1");
  const col = (id: string, position: { x: number; y: number }, mark: string): Command => ({
    type: "create_element", elementId: asElementId(id), levelId, kind: "column", classId: "struct.column_steel", material: "steel", placement: { kind: "point", position, rotationDeg: o.columnTurn ?? turnDeg + 90 },
    size: { heightMm: height }, values: { "struct.section": column, mark, ...o.columnValues },
  });
  const commands: Command[] = [
    { type: "create_level", levelId, name: "Level 1", elevationMm: 0 },
    col("colA", start, "C1"), col("colB", end, "C2"),
    { type: "create_element", elementId: asElementId("bm"), levelId, kind: "beam", classId: "struct.beam_steel", placement: { kind: "line", start, end }, baseOffsetMm: TOP, values: { "struct.section": beam, mark: "B1", ...o.beamValues } },
    ...(o.more ?? []),
  ];
  return commands.reduce(run, { modelId: "shear-plates", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS } as ModelState);
}

/** The trial's connection, in inches. The plate is on the west side of a beam that runs north. */
export const REQUEST: ShearPlateRequest = {
  beam: "bm", startColumn: "colA", endColumn: "colB", source: "Synthetic test values", columnFace: "flange", plateSide: [-1, 0],
  plateThickness: 0.4375 * IN, plateWidth: 5 * IN, plateHeight: 9 * IN, plateGrade: "A36", plateTopBelowBeamTop: 3 * IN,
  boltDiameter: 0.75 * IN, holeDiameter: 0.8125 * IN, boltGrade: "A325", boltLength: 2 * IN, boltRows: 3, boltPitch: 3 * IN, boltVerticalEdge: 1.5 * IN, boltLineFromColumn: 3 * IN, firstBoltBelowBeamTop: 4.5 * IN,
  weldType: "fillet_both_sides", weldSize: 0.3125 * IN, beamEndGap: 0.5 * IN, beamGrade: "A992", columnGrade: "A992", drawingUnits: "feet_inches", paper: "ANSI-B",
};
