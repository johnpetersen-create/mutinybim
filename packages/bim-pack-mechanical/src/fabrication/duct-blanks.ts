// SPDX-License-Identifier: Apache-2.0
import {
  asElementId, catalogElementId, fittingBody, lengthText, sizeLabel, stockSizeText, straightPiece, takeoffRimSpan, unitSystemOf,
  type ElementId, type ModelState, type RunFitting, type RunSegment, type UnitSystem,
} from "@permitzip/bim-kernel";
import { flatPatternAreaMm2, flatPatternBounds, flatPatternGeometryKey, type FlatPattern } from "@permitzip/bim-kernel/formats";
import { z } from "zod";
import type { MechanicalPackRead } from "../agent-tools";
import { cutListOfRecord, ductCutListSchema, DUCT_CUT_LIST_TYPE, issueWords, type DuctCutListSpec } from "./record";
import { roundBlank, sideBlank, straightBlank, transitionSides, type BlankShape } from "./unfold";

/** One line of the cut list: every blank cut to the same shape, and its flat pattern. */
export interface DuctBlank {
  readonly mark: string;
  /** How many to cut. */
  readonly qty: number;
  /** A straight, round or transition blank. */
  readonly piece: string;
  /** Duct size, near end then far end for a transition. */
  readonly size: string;
  /** Finished length along the duct, without the connector sheet. */
  readonly lengthMm: number;
  readonly gauge: string;
  readonly neutralDiameterMm?: number;
  /** The rectangle of sheet it is cut from. */
  readonly blankWidthMm: number;
  readonly blankLengthMm: number;
  /** Of one, inside the cut line. */
  readonly areaM2: number;
  /** Of one, before anything is formed. */
  readonly weightKg: number;
  /** The duct pieces it comes from. */
  readonly elementIds: readonly string[];
  readonly pattern: FlatPattern;
}

export interface NotLaidOut {
  readonly elementId: string;
  /** What it is, and which part of it. */
  readonly what: string;
  readonly reason: string;
}

export interface DuctBlanks {
  readonly spec: DuctCutListSpec;
  readonly blanks: readonly DuctBlank[];
  readonly totals: { readonly blanks: number; readonly areaM2: number; readonly weightKg: number };
  /** Everything asked for that has no blank, with why. */
  readonly notLaidOut: readonly NotLaidOut[];
  readonly basis: readonly string[];
}

export const DUCT_BLANK_BASIS = [
  "Measured at the modeled sheet metal size, with no bend deduction. Liner and insulation aren't on this list.",
  "Drawn looking at the outside of the duct.",
  "Seams, connectors and corner notches are the sizes given for this list. Check them against the shop's standard.",
] as const;

const cleanMm = (mm: number): number => Math.round(mm * 1000) / 1000;

/** Finished joint lengths: full joints from the start, and what is left. */
export function jointLengths(lengthMm: number, jointMm: number): number[] {
  const full = Math.floor((lengthMm + 0.01) / jointMm);
  const rest = cleanMm(lengthMm - full * jointMm);
  return [...Array.from({ length: full }, () => jointMm), ...(rest > 0.01 ? [rest] : [])];
}

interface PieceBlank { readonly name: string; readonly suffix: string; readonly shape: BlankShape }
/** Something made as one: a joint, or a fitting and its sides. Pieces with the same key get the same mark. */
interface Piece { readonly elementId: string; readonly letter: "S" | "T" | "R"; readonly neutralDiameterMm?: number; readonly dimensionsMm: readonly number[]; readonly size: string; readonly lengthMm: number; readonly blanks: readonly PieceBlank[] }

/** What the blanks are read from: the elements and the units its words print in. */
interface DuctModel { readonly elements: ModelState["elements"]; readonly settings: Partial<ModelState["settings"]> }

function segmentPieces(model: DuctModel, seg: RunSegment, spec: DuctCutListSpec, units: UnitSystem): { readonly pieces: Piece[]; readonly refused: NotLaidOut[] } {
  const { size } = seg;
  const label = `${sizeLabel(size, units)} duct`;
  const none = (reason: string) => ({ pieces: [], refused: [{ elementId: seg.id, what: label, reason }] });
  if (seg.domain !== "duct") return none("Only duct is laid flat here.");
  if (seg.flex) return none("Flexible duct isn't cut from sheet.");
  if (size.shape === "round" && !spec.round) return none("Only rectangular duct is enabled. For rolled straight round duct, specify the longitudinal seam and shop limits.");
  if (size.shape !== "rect" && size.shape !== "round") return none("Only rectangular duct and opted-in straight round duct can be laid flat. Order flat oval separately.");
  if (size.shape === "rect" && size.openWallMm !== undefined) return none("It is open along one side, and only closed duct is laid flat so far.");
  const { lengthMm, cutStart } = straightPiece(model.elements, seg);
  if (lengthMm < 1) return none("The fittings at its ends take up its whole length.");

  const openings: { readonly what: string; readonly span: { readonly start: number; readonly end: number } }[] = [];
  for (const id of seg.branches) {
    const f = model.elements[id];
    if (f?.kind !== "run_fitting") return none(`It carries ${id}, and where that cuts the duct isn't known.`);
    const span = takeoffRimSpan(model.elements, seg, f);
    if (!span) return none(`It carries ${f.label.toLowerCase()} ${id}, and where that cuts the duct isn't known.`);
    openings.push({ what: f.label.toLowerCase(), span });
  }

  const pieces: Piece[] = [];
  const refused: NotLaidOut[] = [];
  const lengths = jointLengths(lengthMm, spec.jointLengthMm);
  let from = cutStart;
  for (const [i, length] of lengths.entries()) {
    const to = from + length;
    const cut = openings.filter((o) => o.span.start < to - 0.01 && o.span.end > from + 0.01);
    const what = `${label}, joint ${i + 1} of ${lengths.length} (${lengthText(length, units)})`;
    from = to;
    if (cut.length > 0) {
      refused.push({ elementId: seg.id, what, reason: `Its opening for the ${[...new Set(cut.map((o) => o.what))].join(" and ")} isn't laid out yet. Cut it in the shop.` });
      continue;
    }
    if (size.shape === "round") {
      const made = roundBlank(size.diameter, length, spec);
      if (typeof made === "string") refused.push({ elementId: seg.id, what, reason: `It can't be laid flat: ${made}.` });
      else pieces.push({ elementId: seg.id, letter: "R", dimensionsMm: [size.diameter], size: `Dia ${stockSizeText(size.diameter, units)}`,
        lengthMm: length, neutralDiameterMm: made.neutralDiameterMm,
        blanks: [{ name: "Round joint", suffix: "", shape: made.shape }] });
      continue;
    }
    const shape = straightBlank(size, length, spec, units);
    if (typeof shape === "string") refused.push({ elementId: seg.id, what, reason: `It can't be laid flat: ${shape}.` });
    else pieces.push({ elementId: seg.id, letter: "S", dimensionsMm: [size.width, size.height], size: sizeLabel(size, units), lengthMm: length, blanks: [{ name: "Straight joint", suffix: "", shape }] });
  }
  return { pieces, refused };
}

function fittingPieces(model: DuctModel, f: RunFitting, spec: DuctCutListSpec, units: UnitSystem): { readonly pieces: Piece[]; readonly refused: NotLaidOut[] } {
  const label = f.label || f.fittingType;
  const none = (reason: string) => ({ pieces: [], refused: [{ elementId: f.id, what: label, reason }] });
  if (f.domain !== "duct") return none("Only duct is laid flat here.");
  if (f.fittingType !== "transition" || f.host) return none("Only straight duct and flat-sided rectangular transitions are laid flat so far. Lay this fitting out in the shop.");
  const body = fittingBody(model.elements, f);
  if (!body.family) return none("What it is made as isn't known. Its system or fitting type isn't in the model.");
  const sides = transitionSides(body);
  if (typeof sides === "string") return none(`It can't be laid flat: ${sides}.`);
  const blanks: PieceBlank[] = [];
  const letters = new Map<string, string>();
  for (const side of sides) {
    const shape = sideBlank(side, spec, units);
    if (typeof shape === "string") return none(`It can't be laid flat: ${shape}.`);
    const key = flatPatternGeometryKey(shape);
    const letter = letters.get(key) ?? String.fromCharCode(65 + letters.size);
    letters.set(key, letter);
    blanks.push({ name: side.name, suffix: `-${letter}`, shape });
  }
  const [near, far] = body.tubes[0]?.rings ?? [];
  const ends = [near, far].map((r) => (r ? sizeLabel({ shape: "rect", width: 2 * Math.hypot(r.a.x, r.a.y, r.a.z), height: 2 * Math.hypot(r.b.x, r.b.y, r.b.z) }, units) : "?"));
  return { pieces: [{ elementId: f.id, letter: "T", dimensionsMm: sides.slice(0, 2).flatMap(s => [s.nearMm, s.farMm]), size: ends.join(" to "), lengthMm: cleanMm(body.lengthMm ?? 0), blanks }], refused: [] };
}

/** Lay the listed duct flat. Everything in the list comes back as a blank or in `notLaidOut`. */
export function ductBlanks(model: DuctModel, spec: DuctCutListSpec): DuctBlanks {
  const units = unitSystemOf(model);
  const pieces: Piece[] = [];
  const notLaidOut: NotLaidOut[] = [];
  for (const id of spec.elements) {
    const el = model.elements[asElementId(id)];
    if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") {
      notLaidOut.push({ elementId: id, what: id, reason: el ? "It isn't duct or a duct fitting." : "It isn't in the model any more." });
      continue;
    }
    const made = el.kind === "run_segment" ? segmentPieces(model, el, spec, units) : fittingPieces(model, el, spec, units);
    pieces.push(...made.pieces);
    notLaidOut.push(...made.refused);
  }

  const marks = new Map<string, string>();
  const counts = { S: 0, T: 0, R: 0 };
  const rows = new Map<string, { readonly piece: Piece; readonly shape: BlankShape; readonly names: Set<string>; readonly ids: Set<string>; qty: number }>();
  for (const piece of pieces) {
    // The printed size can round dimensions. Compare the finished part and every shop operation.
    const key = JSON.stringify([piece.letter, piece.dimensionsMm.map(cleanMm), piece.lengthMm, piece.blanks.map((b) => flatPatternGeometryKey(b.shape))]);
    let mark = marks.get(key);
    if (mark === undefined) {
      mark = `${spec.marks}-${piece.letter}${(counts[piece.letter] += 1)}`;
      marks.set(key, mark);
    }
    for (const blank of piece.blanks) {
      const row = rows.get(mark + blank.suffix) ?? { piece, shape: blank.shape, names: new Set<string>(), ids: new Set<string>(), qty: 0 };
      row.qty += 1;
      row.names.add(blank.name);
      row.ids.add(piece.elementId);
      rows.set(mark + blank.suffix, row);
    }
  }

  const { gauge, thicknessMm, densityKgM3 } = spec.sheet;
  const blanks = [...rows].map(([mark, { piece, shape, names, ids, qty }]): DuctBlank => {
    const { min, max } = flatPatternBounds(shape);
    const areaM2 = flatPatternAreaMm2(shape) / 1e6;
    return {
      mark, qty,
      ...(piece.neutralDiameterMm === undefined ? {} : { neutralDiameterMm: piece.neutralDiameterMm }),
      piece: piece.letter === "S" ? "Straight joint" : piece.letter === "R" ? "Round joint" : `Transition, ${[...names].join(" and ")}`,
      size: piece.size, lengthMm: piece.lengthMm, gauge,
      blankWidthMm: cleanMm(max.x - min.x), blankLengthMm: cleanMm(max.y - min.y),
      areaM2, weightKg: areaM2 * (thicknessMm / 1000) * densityKgM3,
      elementIds: [...ids],
      // The mark alone tells a shop which line of the list it is. The quantity lives on the list, where it can change.
      pattern: { ...shape, mark, notes: [`${piece.size}  ${gauge}`, ...(piece.neutralDiameterMm ? [`Roll Dn ${stockSizeText(piece.neutralDiameterMm, units)}`] : [])] },
    };
  });
  const sum = (of: (b: DuctBlank) => number): number => blanks.reduce((n, b) => n + b.qty * of(b), 0);
  const basis = spec.round ? [
    "Outside view. Exclude liner and insulation. Rectangular pieces use no bend deduction.",
    `Round: modeled ${spec.round.diameter} diameter. Roll at mid-thickness. Width = pi x neutral diameter + pocket + flange.`,
    `Round limits: ${stockSizeText(spec.round.minimumJointLengthMm, units)} to ${stockSizeText(spec.jointLengthMm, units)} long, ${stockSizeText(spec.round.maxBlankWidthMm, units)} maximum blank width.`,
    "One longitudinal seam. Plain ends with separate couplings. Confirm shop allowances before cutting.",
  ] : DUCT_BLANK_BASIS;
  return { spec, blanks, totals: { blanks: sum(() => 1), areaM2: sum((b) => b.areaM2), weightKg: sum((b) => b.weightKg) }, notLaidOut, basis };
}

/** The model records the blanks come from, for redrawing when one changes. */
export function ductBlankSources(elements: ModelState["elements"], spec: DuctCutListSpec): ElementId[] {
  const out = new Set<ElementId>();
  const add = (id: string | undefined): void => {
    const el = id === undefined ? undefined : elements[asElementId(id)];
    if (el) out.add(el.id);
  };
  for (const id of spec.elements) {
    add(id);
    const el = elements[asElementId(id)];
    if (el?.kind === "run_segment") for (const near of [el.systemId, el.links.start?.elementId, el.links.end?.elementId, ...el.branches]) add(near);
    if (el?.kind === "run_fitting") for (const near of [el.systemId, ...el.ports.map((p) => p.link?.elementId)]) add(near);
  }
  return [...out];
}

/** The saved list with this name or record id, or why it can't be read. */
export function savedCutList(elements: ModelState["elements"], ref: string): { readonly id: ElementId; readonly name: string; readonly spec: DuctCutListSpec } | string {
  const el = elements[asElementId(ref)] ?? elements[catalogElementId(DUCT_CUT_LIST_TYPE, ref)];
  if (el?.kind !== "service_catalog" || el.entry.type !== DUCT_CUT_LIST_TYPE) return `There is no duct cut list "${ref}" in this model`;
  const read = cutListOfRecord(el.entry);
  return typeof read === "string" ? `The duct cut list "${ref}" can't be read: ${read}` : { id: el.id, ...read };
}

const INPUT = z.union([z.strictObject({ saved: z.string().trim().min(1).max(200) }), z.strictObject({ list: ductCutListSchema })]);

/** `mechanical.duct_blanks`: a cut list and its flat patterns, from a saved record or from settings given here. Nothing is saved. */
export const DUCT_BLANKS_READ: MechanicalPackRead = {
  id: "mechanical.duct_blanks",
  label: "Rectangular and straight round duct laid flat, with a cut list",
  run(model, input, scope) {
    const missing = ["run_segment", "run_fitting", "mep_system"].filter((kind) => scope && !scope.holdsAll(kind));
    if (missing.length > 0) return { refused: `cut lengths depend on what each duct joins. Add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds and run it again.` };
    const list = typeof input === "object" && input !== null && "list" in input ? ductCutListSchema.safeParse(input.list) : null;
    if (list && !list.success) return { refused: `the shop settings don't fit. ${issueWords(list.error)}.` };
    const parsed = INPUT.safeParse(input);
    if (!parsed.success) return { refused: "give a saved list's name, or a list." };
    if ("list" in parsed.data) return ductBlanks(model, parsed.data.list);
    const saved = savedCutList(model.elements, parsed.data.saved);
    return typeof saved === "string" ? { refused: `${saved}.` } : ductBlanks(model, saved.spec);
  },
};
