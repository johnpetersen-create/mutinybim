// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, lengthText, type UnitSystem } from "@permitzip/bim-kernel";
import { z } from "zod";

/**
 * What a shear plate fabrication package is asked for: two ends of one beam, each bolted to a single plate that is
 * shop-welded to a column flange. The beam and columns come from the model. Everything else is stated here, because the
 * model does not hold it, and nothing has a default. Millimeters. Flat, so it also travels as export options.
 */
const size = z.number().finite().positive();
const label = z.string().trim().min(1).max(40).regex(/^[\x20-\x7e]+$/, "use plain letters, digits and signs");
const id = z.string().min(1);

export const SHEAR_PLATE_PAPERS = ["A3", "A2", "ANSI-B", "ANSI-C", "ANSI-D"] as const;
export const SHEAR_PLATE_UNITS = ["feet_inches", "millimeters"] as const;

const shape = {
  beam: id, startColumn: id, endColumn: id,
  /** Where the connection's sizes come from: the drawing, calculation or person. */
  source: z.string().trim().min(1).max(200),
  columnFace: z.literal("flange", "only a plate on the column's flange is covered"),
  /** Which side of the beam's web the plate is on, as a direction in plan (x east, y north). */
  plateSide: z.tuple([z.number().finite(), z.number().finite()]),
  plateThickness: size, plateWidth: size, plateHeight: size, plateGrade: label,
  /** Down from the top of the beam to the top of the plate. */
  plateTopBelowBeamTop: size,
  boltDiameter: size, holeDiameter: size, boltGrade: label, boltLength: size,
  boltRows: z.number().int().min(2, "2 to 12 rows are covered").max(12, "2 to 12 rows are covered"),
  boltPitch: size,
  /** From the plate's top and bottom edges to the nearest bolt. */
  boltVerticalEdge: size,
  boltLineFromColumn: size, firstBoltBelowBeamTop: size,
  weldType: z.literal("fillet_both_sides", "only a fillet weld on both sides of the plate is covered"),
  weldSize: size,
  /** Between the column's face and the beam's end. */
  beamEndGap: size,
  /** Needed only where the model states no `struct.grade`. */
  beamGrade: label.optional(), columnGrade: label.optional(),
  drawingUnits: z.enum(SHEAR_PLATE_UNITS), paper: z.enum(SHEAR_PLATE_PAPERS),
};

export type ShearPlateUnits = (typeof SHEAR_PLATE_UNITS)[number];
export interface ShearPlateRequest {
  readonly beam: string; readonly startColumn: string; readonly endColumn: string; readonly source: string;
  readonly columnFace: "flange"; readonly plateSide: readonly [number, number];
  readonly plateThickness: number; readonly plateWidth: number; readonly plateHeight: number; readonly plateGrade: string; readonly plateTopBelowBeamTop: number;
  readonly boltDiameter: number; readonly holeDiameter: number; readonly boltGrade: string; readonly boltLength: number;
  readonly boltRows: number; readonly boltPitch: number; readonly boltVerticalEdge: number; readonly boltLineFromColumn: number; readonly firstBoltBelowBeamTop: number;
  readonly weldType: "fillet_both_sides"; readonly weldSize: number; readonly beamEndGap: number;
  readonly beamGrade?: string | undefined; readonly columnGrade?: string | undefined;
  readonly drawingUnits: ShearPlateUnits; readonly paper: (typeof SHEAR_PLATE_PAPERS)[number];
}

/** Strict: a misspelled or extra setting is refused, never ignored. */
export const SHEAR_PLATE_REQUEST: z.ZodType<ShearPlateRequest> = z.strictObject(shape);

/** The stated lengths that are printed on the sheets, by name. */
const PRINTED = ["plateThickness", "plateWidth", "plateHeight", "boltDiameter", "holeDiameter", "boltLength", "boltPitch", "boltVerticalEdge", "boltLineFromColumn", "firstBoltBelowBeamTop", "weldSize"] as const;

/** Every size agrees with the others when none of them differs by more than this, mm. */
export const SAME_MM = 0.01;
const same = (a: number, b: number): boolean => Math.abs(a - b) <= SAME_MM;
export const printStep = (units: ShearPlateUnits): number => (units === "feet_inches" ? 25.4 / 16 : 1);

/** What is wrong with a request on its own, in words and in the model's units. Empty when it can be used. */
export function requestProblems(r: ShearPlateRequest, units: UnitSystem): readonly string[] {
  const out: string[] = [], text = (mm: number) => lengthText(mm, units), apart = (a: number, b: number) => `${fineLengthText(Math.abs(a - b), units)} apart`;
  const no = (bad: boolean, words: string) => { if (bad) out.push(words); };
  no(new Set([r.beam, r.startColumn, r.endColumn]).size !== 3, "beam, startColumn and endColumn must be three different members");
  no(Math.hypot(...r.plateSide) < 1e-6, "plateSide must point somewhere");
  const height = (r.boltRows - 1) * r.boltPitch + 2 * r.boltVerticalEdge;
  no(!same(height, r.plateHeight), `plateHeight is ${text(r.plateHeight)}, but the rows, pitch and vertical edge add up to ${text(height)}, ${apart(r.plateHeight, height)}`);
  const first = r.plateTopBelowBeamTop + r.boltVerticalEdge;
  no(!same(first, r.firstBoltBelowBeamTop), `firstBoltBelowBeamTop is ${text(r.firstBoltBelowBeamTop)}, but the plate's top and vertical edge put it at ${text(first)}, ${apart(r.firstBoltBelowBeamTop, first)}`);
  const radius = r.holeDiameter / 2;
  no(r.holeDiameter <= r.boltDiameter, "holeDiameter must be larger than boltDiameter");
  no(r.holeDiameter >= 2 * r.boltDiameter, "holeDiameter is twice the bolt or more. Check the units");
  no(r.boltPitch <= r.holeDiameter, "boltPitch puts one hole over the next");
  no(r.boltVerticalEdge <= radius, "boltVerticalEdge puts a hole through the plate's edge");
  no(r.plateWidth - r.boltLineFromColumn <= radius, "boltLineFromColumn puts the holes through the plate's outer edge");
  no(r.boltLineFromColumn - r.beamEndGap <= radius, "boltLineFromColumn and beamEndGap put the holes through the beam's end");
  no(r.weldSize > r.plateThickness, "weldSize is larger than the plate's thickness. Check the units");
  // A sheet that prints 2 13/16 in for a stated 71 mm would quietly change the size. Say so instead.
  const step = printStep(r.drawingUnits);
  for (const key of PRINTED) {
    const off = Math.abs(r[key] - Math.round(r[key] / step) * step);
    no(off > 1e-6, `${key} is ${fineLengthText(off, units)} away from ${r.drawingUnits === "feet_inches" ? "a sixteenth of an inch" : "a whole millimeter"}, so a sheet cannot print it exactly. Use another size or the other drawingUnits`);
  }
  return out;
}

/** Zod's findings as one line each. */
export function schemaProblems(error: z.ZodError): readonly string[] {
  return error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`);
}
