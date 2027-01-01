// SPDX-License-Identifier: Apache-2.0
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type { ScriptExportRequest } from "./output";

/** `structural.exportShearPlateFabrication`: the drawings, checks and files are the Structural add-on's. */
export interface ShearPlateFabricationSpec {
  /** A level steel beam. Its section, place and grade come from the model. */
  readonly beam: string;
  /** The steel columns at the beam's start and end. */
  readonly startColumn: string;
  readonly endColumn: string;
  /** Where the connection's sizes come from, such as a drawing or calculation. Printed in the report. */
  readonly source: string;
  readonly columnFace: "flange";
  /** The side of the beam's web the plates are on, as a direction in plan: `{ x: -1, y: 0 }` is west. */
  readonly plateSide: { readonly x: number; readonly y: number };
  readonly plate: { readonly thickness: Measure; readonly width: Measure; readonly height: Measure; readonly grade: string; readonly topBelowBeamTop: Measure };
  readonly bolts: {
    readonly diameter: Measure; readonly hole: Measure; readonly grade: string; readonly length: Measure; readonly rows: number; readonly pitch: Measure;
    /** From the plate's top and bottom edges to the nearest bolt. */
    readonly verticalEdge: Measure;
    readonly lineFromColumn: Measure; readonly firstBelowBeamTop: Measure;
  };
  readonly weld: { readonly type: "fillet_both_sides"; readonly size: Measure };
  /** Between the column's face and the beam's end. */
  readonly beamEndGap: Measure;
  /** Needed only where the model states no grade. One that disagrees with the model is refused. */
  readonly beamGrade?: string;
  readonly columnGrade?: string;
  readonly drawingUnits: "feet_inches" | "millimeters";
  readonly paper: "A3" | "A2" | "ANSI-B" | "ANSI-C" | "ANSI-D";
  readonly label?: string;
  readonly fileName?: string;
}

export interface ShearPlateFabricationReport {
  readonly status: "NOT FOR FABRICATION";
  readonly note: string;
  /** `TEMP-` marks are provisional. Never use one as a piece mark. */
  readonly pieces: readonly { readonly provisionalMark: string; readonly piece: "beam" | "plate"; readonly profile: string; readonly grade: string; readonly quantity: number; readonly lengthMm: number; readonly weightKg: number }[];
  readonly bolts: { readonly count: number; readonly diameterMm: number; readonly lengthMm: number; readonly grade: string };
  readonly checks: readonly { readonly check: string; readonly passed: true }[];
  readonly warnings: readonly string[];
  /** What nobody has checked. Read it to the person before they use the files. */
  readonly notCovered: readonly string[];
  readonly files: readonly string[];
}

const SPEC_KEYS = knownOptionKeys<ShearPlateFabricationSpec>({
  beam: true, startColumn: true, endColumn: true, source: true, columnFace: true, plateSide: true, plate: true, bolts: true, weld: true, beamEndGap: true,
  beamGrade: true, columnGrade: true, drawingUnits: true, paper: true, label: true, fileName: true,
});
const SIDE_KEYS = knownOptionKeys<ShearPlateFabricationSpec["plateSide"]>({ x: true, y: true });
const PLATE_KEYS = knownOptionKeys<ShearPlateFabricationSpec["plate"]>({ thickness: true, width: true, height: true, grade: true, topBelowBeamTop: true });
const BOLT_KEYS = knownOptionKeys<ShearPlateFabricationSpec["bolts"]>({ diameter: true, hole: true, grade: true, length: true, rows: true, pitch: true, verticalEdge: true, lineFromColumn: true, firstBelowBeamTop: true });
const WELD_KEYS = knownOptionKeys<ShearPlateFabricationSpec["weld"]>({ type: true, size: true });
const CALL = "structural.exportShearPlateFabrication", TARGET = "struct.shear_plate_fabrication";

/** The host saves a file under the script's name for it, so that name has to carry the warning whatever the script asks for. */
const zipName = (asked: string | undefined, other: string): string => {
  const stem = (asked ?? "").replace(/\.zip$/i, "").replace(/^NOT[-_ ]FOR[-_ ]FABRICATION/i, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[._-]+|[.-]+$/g, "");
  return `NOT-FOR-FABRICATION_${stem || other}.zip`;
};

export function exportShearPlateFabrication(ctx: ScriptContext, spec: ShearPlateFabricationSpec): ShearPlateFabricationReport {
  assertKnownOptions(spec, SPEC_KEYS, CALL);
  const { plate, bolts, weld, plateSide } = spec;
  if (!plate || !bolts || !weld || !plateSide) throw new ScriptRunError(`${CALL}: give plate, bolts, weld and plateSide. The model doesn't hold them, so none is assumed.`);
  assertKnownOptions(plate, PLATE_KEYS, `${CALL} plate`);
  assertKnownOptions(bolts, BOLT_KEYS, `${CALL} bolts`);
  assertKnownOptions(weld, WELD_KEYS, `${CALL} weld`);
  assertKnownOptions(plateSide, SIDE_KEYS, `${CALL} plateSide`);
  const mm = (m: Measure, what: string): number => {
    if (typeof m !== "object" || m === null || m.kind !== "length") throw new ScriptRunError(`${CALL}: ${what} is a length, e.g. units.in(3).`);
    // Inches turned to millimeters pick up noise in the last digits. A nanometer is well under any size here.
    return Number(measureIn(m, "mm").toFixed(6));
  };
  const input = {
    beam: spec.beam, startColumn: spec.startColumn, endColumn: spec.endColumn, source: spec.source, columnFace: spec.columnFace, plateSide: [plateSide.x, plateSide.y],
    plateThickness: mm(plate.thickness, "plate.thickness"), plateWidth: mm(plate.width, "plate.width"), plateHeight: mm(plate.height, "plate.height"), plateGrade: plate.grade, plateTopBelowBeamTop: mm(plate.topBelowBeamTop, "plate.topBelowBeamTop"),
    boltDiameter: mm(bolts.diameter, "bolts.diameter"), holeDiameter: mm(bolts.hole, "bolts.hole"), boltGrade: bolts.grade, boltLength: mm(bolts.length, "bolts.length"), boltRows: bolts.rows, boltPitch: mm(bolts.pitch, "bolts.pitch"),
    boltVerticalEdge: mm(bolts.verticalEdge, "bolts.verticalEdge"), boltLineFromColumn: mm(bolts.lineFromColumn, "bolts.lineFromColumn"), firstBoltBelowBeamTop: mm(bolts.firstBelowBeamTop, "bolts.firstBelowBeamTop"),
    weldType: weld.type, weldSize: mm(weld.size, "weld.size"), beamEndGap: mm(spec.beamEndGap, "beamEndGap"),
    ...(spec.beamGrade === undefined ? {} : { beamGrade: spec.beamGrade }), ...(spec.columnGrade === undefined ? {} : { columnGrade: spec.columnGrade }),
    drawingUnits: spec.drawingUnits, paper: spec.paper,
  };
  // The read makes and checks every file, so a request that can't be built fails here and leaves no export behind.
  const report = ctx.read<ShearPlateFabricationReport>(TARGET, input);
  const request: ScriptExportRequest = {
    target: TARGET, scope: { kind: "elements", ids: [spec.beam, spec.startColumn, spec.endColumn] }, options: input,
    label: `NOT FOR FABRICATION: ${spec.label?.trim() || "shear plate files"}`.slice(0, 160),
    fileName: zipName(spec.fileName, "shear-plates"),
  };
  ctx.export(request);
  return report;
}

export const steelFabrication = { exportShearPlateFabrication };
