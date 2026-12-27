// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CORNER_DETAILS, readBeamPockets, readFixtureBacking, readPlateSplices, TEE_DETAILS, type FramingDetails } from "./wall-framing-details";
import { lumberOf, type FramingSettings, type OpeningOverride, type StudPack } from "./wall-framing-members";

/**
 * Where a wall's framing settings are stored, and how they are read back.
 *
 * One framing set per framed wall: a `component` of category `wall_framing`
 * and class `struct.wall_framing`. It stores only what the engineer chose
 * (sizes, spacing, plate count, bearing classification, per-opening
 * overrides) and the id of its wall. The studs, plates and headers are never
 * stored: they are worked out from the wall each time they are drawn,
 * scheduled or checked, so they follow every architectural edit. The wall
 * itself is not touched, so architectural drawings read exactly as before.
 *
 * `struct.framing_saved` is written only when a person saves the framing as
 * parts: from then on the parts are the framing and the set draws nothing.
 */

export const WALL_FRAMING_CLASS = "struct.wall_framing";
export const WALL_FRAMING_CATEGORY = "wall_framing";

export const FRAMING_KEYS = {
  wall: "struct.framing_wall_id",
  studSize: "struct.framing_stud_size",
  studSpacing: "struct.framing_stud_spacing_mm",
  topPlates: "struct.framing_top_plates",
  bearing: "struct.framing_bearing",
  headerSize: "struct.framing_header_size",
  jacksPerSide: "struct.framing_jacks_per_side",
  kingsPerSide: "struct.framing_kings_per_side",
  sillPlies: "struct.framing_sill_plies",
  layoutFrom: "struct.framing_layout_from",
  openings: "struct.framing_openings",
  packs: "struct.framing_stud_packs",
  cornerDetail: "struct.framing_corner_detail",
  teeDetail: "struct.framing_tee_detail",
  ladderSpacing: "struct.framing_ladder_spacing_mm",
  splices: "struct.framing_plate_splices",
  backing: "struct.framing_backing",
  pockets: "struct.framing_beam_pockets",
  saved: "struct.framing_saved",
} as const;

/**
 * The fields the per-opening overrides are stored in. A component's text value holds at most 400 characters, so the
 * overrides are split by whole entries across these fields, each one a complete JSON object of its own: about twenty
 * overrides with the model's usual opening ids. More is refused in words, never cut short.
 */
export const FRAMING_OPENINGS_KEYS = [FRAMING_KEYS.openings, "struct.framing_openings_2", "struct.framing_openings_3", "struct.framing_openings_4"] as const;
export const FRAMING_OPENINGS_MAX_LENGTH = 400;
/** The saved record is a fixed-size digest and a count, never a list of part ids, so it fits the 400-character short-text limit on any wall. */
export const FRAMING_SAVED_MAX_LENGTH = 400;

/** The values a saved member part carries back to its framing set: which set, and which member. */
export const FRAMING_PART_KEYS = {
  set: "struct.framing_set_id",
  member: "struct.framing_member_key",
} as const;
export const DEFAULT_KINGS_PER_SIDE = 1;
export const DEFAULT_SILL_PLIES = 1;

const CLASSES = [WALL_FRAMING_CLASS];
const pset = (property: string) => ({ pset: "MutinyBIM_WallFraming", property });
const text = (key: string, label: string, description: string, property: string, maxLength = 80): PackParameterSet["parameters"][number] => ({ key, label, classes: CLASSES, valueType: "text", maxLength, group: "Wall framing", description, ifc: pset(property) });
const count = (key: string, label: string, description: string, property: string): PackParameterSet["parameters"][number] => ({ key, label, classes: CLASSES, valueType: "quantity", kind: "dimensionless", unit: "1", group: "Wall framing", description, ifc: pset(property) });

/** The framing set's values in the Structural parameter set: each one typed by a person, none designed. */
export function wallFramingParameters(): PackParameterSet["parameters"] {
  return [
    { ...text(FRAMING_KEYS.wall, "Framed wall", "Element id of the wall this framing frames.", "FramedWall"), copyReference: "elementId" },
    text(FRAMING_KEYS.studSize, "Stud size", "Nominal sawn size of studs and plates, as the engineer states it (2x4, 2x6). Not chosen or checked here.", "StudSize", 20),
    { key: FRAMING_KEYS.studSpacing, label: "Stud spacing", classes: CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: "Wall framing", description: "Common stud spacing, centre to centre, as the engineer states it.", ifc: pset("StudSpacing") },
    count(FRAMING_KEYS.topPlates, "Top plates", "1 or 2 top plates, as the engineer states it.", "TopPlates"),
    { key: FRAMING_KEYS.bearing, label: "Bearing classification", classes: CLASSES, valueType: "choice", choices: ["bearing", "non_bearing"], group: "Wall framing", description: "Whether the engineer classifies the wall as bearing. Never inferred from the model.", ifc: pset("Bearing") },
    text(FRAMING_KEYS.headerSize, "Header size", "The header over every opening unless an opening says otherwise, as the engineer states it (2-2x10: two plies of 2x10). Not sized here; a calc can check it.", "HeaderSize", 20),
    count(FRAMING_KEYS.jacksPerSide, "Jack studs per side", "Jack (trimmer) studs each side of an opening, as the engineer states it.", "JacksPerSide"),
    count(FRAMING_KEYS.kingsPerSide, "King studs per side", `Full-height studs each side of an opening. Unset: ${DEFAULT_KINGS_PER_SIDE}.`, "KingsPerSide"),
    count(FRAMING_KEYS.sillPlies, "Sill plates", `Flat sill plates under a window. Unset: ${DEFAULT_SILL_PLIES}.`, "SillPlies"),
    { key: FRAMING_KEYS.layoutFrom, label: "Layout from", classes: CLASSES, valueType: "choice", choices: ["start", "end"], group: "Wall framing", description: "Which end of the wall the common stud layout is counted from. Unset: start.", ifc: pset("LayoutFrom") },
    ...FRAMING_OPENINGS_KEYS.map((key, i) => text(key, i === 0 ? "Opening overrides" : `Opening overrides (${i + 1})`, i === 0 ? "Per-opening changes as compact JSON keyed by opening id: header_size, jacks_per_side, kings_per_side, sill_plies, skip. Overrides that don't fit continue in the next opening overrides field." : "More per-opening changes, as in the first opening overrides field.", i === 0 ? "OpeningOverrides" : `OpeningOverrides${i + 1}`, FRAMING_OPENINGS_MAX_LENGTH)),
    text(FRAMING_KEYS.packs, "Stud packs", "Stud packs under concentrated loads, as a JSON list: id, at_mm (centre from the wall's start) and plies. Put there by the engineer; each stud is the wall's stud size.", "StudPacks", 400),
    { key: FRAMING_KEYS.cornerDetail, label: "Corner detail", classes: CLASSES, valueType: "choice", choices: [...CORNER_DETAILS], group: "Wall framing", description: "The through wall's end at a corner, as stated: doubled (two studs), three_stud, or california (an end stud and one laid flat on the inside face). Unset: doubled.", ifc: pset("CornerDetail") },
    { key: FRAMING_KEYS.teeDetail, label: "Tee detail", classes: CLASSES, valueType: "choice", choices: [...TEE_DETAILS], group: "Wall framing", description: "What backs a wall that meets this one's face, as stated: two_stud (one each side), flat_stud (one laid flat behind it) or ladder (blocks between the studs). Unset: two_stud.", ifc: pset("TeeDetail") },
    { key: FRAMING_KEYS.ladderSpacing, label: "Ladder block spacing", classes: CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: "Wall framing", description: "Up the wall between a ladder tee's blocks, centre to centre, as stated.", ifc: pset("LadderBlockSpacing") },
    text(FRAMING_KEYS.splices, "Plate splices", "Where the plates are joined, as JSON: lap_mm (the least between a joint in one top plate and in the other, as stated) and lists lower, upper and bottom of distances from the wall's start in mm.", "PlateSplices", 400),
    text(FRAMING_KEYS.backing, "Fixture backing", "Flat blocking between the studs, as a JSON list: id, from_mm, to_mm, z_mm (its middle above the wall's base), size and side (left or right, looking from the wall's start).", "FixtureBacking", 400),
    text(FRAMING_KEYS.pockets, "Beam pockets", "Where beams end in the wall, as a JSON list: id, at_mm, width_mm, depth_mm, bearing_mm (the beam's underside above the wall's base) and plies (studs under it).", "BeamPockets", 400),
    text(FRAMING_KEYS.saved, "Saved as parts", "Written when the framing is saved as parts: a digest of what it was worked out from and how many parts were saved. The parts are then the framing.", "SavedAsParts", FRAMING_SAVED_MAX_LENGTH),
  ];
}

/** The values on a saved member part, under the Structural framing parts class. */
export function framingPartParameters(partClassId: string): PackParameterSet["parameters"] {
  const classes = [partClassId];
  return [
    { key: FRAMING_PART_KEYS.set, label: "Wall framing set", classes, valueType: "text", maxLength: 80, group: "Wall framing", description: "Element id of the wall framing set this part was saved from.", ifc: pset("FramingSet"), copyReference: "elementId" },
    { key: FRAMING_PART_KEYS.member, label: "Framing member", classes, valueType: "text", maxLength: 120, group: "Wall framing", description: "Which member of the framing set this part is (its stable key: stud-3, D1-king-l1, top-1).", ifc: pset("FramingMember") },
  ];
}

type Values = Readonly<Record<string, unknown>>;
const valuesOf = (el: BimElement): Values => ((el as { values?: Values }).values ?? {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const whole = (v: unknown, lo: number, hi: number): number | null => { const n = num(v); return n !== null && Number.isInteger(n) && n >= lo && n <= hi ? n : null; };

/** True when this element is a wall framing set. */
export function isWallFraming(el: BimElement | undefined): boolean {
  return !!el && el.kind === "component" && (el as { classId?: string }).classId === WALL_FRAMING_CLASS;
}

const PACKS_SCHEMA = z.array(z.strictObject({ id: z.string().trim().min(1).max(24).regex(/^[A-Za-z0-9_.-]+$/, "is letters, digits, _ . or -"), at_mm: z.number().finite().min(-1000).max(1_000_000), plies: z.number().int().min(1).max(6) })).max(12);

/** The stored stud packs, or why they can't be read. */
export function readStudPacks(raw: unknown): { readonly packs: readonly StudPack[]; readonly problem: string | null } {
  if (raw === undefined || raw === null || raw === "") return { packs: [], problem: null };
  let value: unknown = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { return { packs: [], problem: "the stud packs are not valid JSON" }; }
  }
  const r = PACKS_SCHEMA.safeParse(value);
  if (!r.success) return { packs: [], problem: `the stud packs can't be read: ${r.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ")}` };
  const ids = r.data.map((p) => p.id);
  if (new Set(ids).size !== ids.length) return { packs: [], problem: "two stud packs have the same id" };
  return { packs: r.data.map((p) => ({ id: p.id, atMm: p.at_mm, plies: p.plies })).sort((a, b) => a.atMm - b.atMm), problem: null };
}

/** The packs as stored, or why they don't fit. */
export function studPackValue(packs: readonly StudPack[]): { readonly value: string | null } | { readonly refused: string } {
  if (packs.length === 0) return { value: null };
  const value = JSON.stringify([...packs].sort((a, b) => a.atMm - b.atMm).map((p) => ({ id: p.id, at_mm: Math.round(p.atMm * 10) / 10, plies: p.plies })));
  const read = readStudPacks(value);
  if (read.problem) return { refused: read.problem };
  return value.length > 400 ? { refused: `${packs.length} stud packs take ${value.length} characters, more than the 400 a wall's framing holds. Use shorter ids or fewer packs.` } : { value };
}

export interface SavedFraming {
  /** `sha384:<hex>` of what the saved framing was worked out from. */
  readonly signature: string;
  /** How many parts were saved. */
  readonly count: number;
  /** Saved with the older 32-bit signature: it can't be checked against the wall, so it reads as out of date. */
  readonly legacy?: true;
}

export interface ReadFramingSettings {
  readonly wallId: string | null;
  readonly settings: FramingSettings;
  /** Stored values that could not be read, in words (a bad JSON, an out-of-range count). */
  readonly problems: readonly string[];
  /** Keep lint identity separate from the messages in the saved framing signature. */
  readonly problemDetails: readonly { readonly subject: string; readonly message: string }[];
  readonly saved: SavedFraming | null;
  /** A saved record is stored and can't be read: read as saved and out of date. */
  readonly savedDamaged: boolean;
}

/** One opening override from its stored JSON object, or the reason it can't be read. */
function readOverride(id: string, raw: unknown): OpeningOverride | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return `the override for opening ${id} is not an object`;
  const o = raw as Record<string, unknown>;
  const out: { -readonly [K in keyof OpeningOverride]: OpeningOverride[K] } = {};
  for (const k of Object.keys(o)) if (!["header_size", "jacks_per_side", "kings_per_side", "sill_plies", "skip"].includes(k)) return `the override for opening ${id} has an unknown field ${k}`;
  if (o.header_size !== undefined) {
    const header = str(o.header_size);
    if (!header) return `opening ${id}: header_size must be text`;
    out.headerSize = header;
  }
  for (const [k, field, lo, hi] of [["jacks_per_side", "jacksPerSide", 0, 4], ["kings_per_side", "kingsPerSide", 1, 4], ["sill_plies", "sillPlies", 1, 3]] as const) {
    if (o[k] === undefined) continue;
    const n = whole(o[k], lo, hi);
    if (n === null) return `opening ${id}: ${k} must be a whole number from ${lo} to ${hi}`;
    out[field] = n;
  }
  if (o.skip !== undefined) { if (typeof o.skip !== "boolean") return `opening ${id}: skip must be true or false`; out.skip = o.skip; }
  return out;
}

/** Opening overrides from their stored JSON; the problems in words. A damaged value reads as no overrides and a problem, never as an empty value written back. */
export function readOpeningOverrides(raw: unknown): { readonly overrides: Readonly<Record<string, OpeningOverride>>; readonly problems: readonly string[] } {
  const problems: string[] = [];
  const overrides = parseOpeningOverrides(raw, (message) => problems.push(message));
  return { overrides, problems };
}

function parseOpeningOverrides(raw: unknown, report: (message: string, id?: string) => void): Record<string, OpeningOverride> {
  if (raw === undefined || raw === null || raw === "") return {};
  let parsed: unknown;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    report("the opening overrides are not valid JSON");
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    report("the opening overrides must be an object keyed by opening id");
    return {};
  }
  const overrides: Record<string, OpeningOverride> = {};
  for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
    const r = readOverride(id, v);
    if (typeof r === "string") report(r, id);
    else overrides[id] = r;
  }
  return overrides;
}

function overrideRow(o: OpeningOverride): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (o.headerSize !== undefined) row.header_size = o.headerSize;
  if (o.jacksPerSide !== undefined) row.jacks_per_side = o.jacksPerSide;
  if (o.kingsPerSide !== undefined) row.kings_per_side = o.kingsPerSide;
  if (o.sillPlies !== undefined) row.sill_plies = o.sillPlies;
  if (o.skip !== undefined) row.skip = o.skip;
  return row;
}

/** The entries in id order (code unit order, as `Array.prototype.sort` with no comparator), so the same overrides store the same text. */
const byId = (overrides: Readonly<Record<string, OpeningOverride>>) => Object.entries(overrides).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** The overrides as one compact JSON object in the stored field names, keys sorted so the same overrides store the same text. */
export function encodeOpeningOverrides(overrides: Readonly<Record<string, OpeningOverride>>): string {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [id, o] of byId(overrides)) out[id] = overrideRow(o);
  return JSON.stringify(out);
}

/**
 * The overrides as the values of {@link FRAMING_OPENINGS_KEYS}: whole entries packed in id order, each field a JSON
 * object of at most 400 characters, unused fields null (cleared). Null when they don't fit in the four fields.
 */
export function openingOverrideValues(overrides: Readonly<Record<string, OpeningOverride>>): Record<string, string | null> | null {
  const chunks: string[] = [];
  let cur: Record<string, Record<string, unknown>> = {};
  for (const [id, o] of byId(overrides)) {
    const row = overrideRow(o);
    const next = { ...cur, [id]: row };
    if (JSON.stringify(next).length <= FRAMING_OPENINGS_MAX_LENGTH) { cur = next; continue; }
    if (Object.keys(cur).length === 0) return null; // one entry alone is too long
    chunks.push(JSON.stringify(cur));
    cur = { [id]: row };
    if (JSON.stringify(cur).length > FRAMING_OPENINGS_MAX_LENGTH) return null;
  }
  if (Object.keys(cur).length > 0) chunks.push(JSON.stringify(cur));
  if (chunks.length > FRAMING_OPENINGS_KEYS.length) return null;
  return Object.fromEntries(FRAMING_OPENINGS_KEYS.map((k, i) => [k, chunks[i] ?? null]));
}

/** The saved record as stored on the framing set. Stored text can hold anything: a record that doesn't match reads as damaged. */
const SAVED_SCHEMA = z.looseObject({ signature: z.string(), count: z.number().int().nonnegative() });
/** A current saved signature: the sha384 of what the framing was worked out from. */
const SIGNATURE_PATTERN = /^sha384:[0-9a-f]{96}$/;
/** A signature from before the sha384 record: 32-bit FNV-1a, 8 hex digits. It can't be checked, so it never reads as current. */
const LEGACY_SIGNATURE_PATTERN = /^[0-9a-f]{8}$/;

function readSaved(raw: unknown): SavedFraming | null {
  const s = str(raw);
  if (!s) return null;
  let value: unknown;
  try {
    value = JSON.parse(s);
  } catch {
    return null;
  }
  const parsed = SAVED_SCHEMA.safeParse(value);
  if (!parsed.success) return null;
  const { signature, count } = parsed.data;
  if (LEGACY_SIGNATURE_PATTERN.test(signature)) return { signature, count, legacy: true };
  // Any other signature is damaged: read as saved and out of date by the caller, never as current.
  return SIGNATURE_PATTERN.test(signature) ? { signature, count } : null;
}

export function encodeSaved(saved: SavedFraming): string {
  return JSON.stringify({ signature: saved.signature, count: saved.count });
}

/** A framing set's settings as the framing reads them. Required values that are absent stay null; the framing then says what to state. */
export function readFramingSettings(el: BimElement): ReadFramingSettings {
  const v = valuesOf(el);
  const problemDetails: { subject: string; message: string }[] = [];
  const problem = (subject: string, message: string) => problemDetails.push({ subject, message });
  const studLabel = str(v[FRAMING_KEYS.studSize]);
  const studSize = studLabel ? lumberOf(studLabel) : null;
  if (studLabel && !studSize) problem(FRAMING_KEYS.studSize, `the stud size "${studLabel}" is not a sawn size this framing reads (2x3 to 2x12)`);
  const spacing = num(v[FRAMING_KEYS.studSpacing]);
  if (spacing !== null && !(spacing > 0)) problem(FRAMING_KEYS.studSpacing, "the stud spacing must be more than 0");
  const topRaw = v[FRAMING_KEYS.topPlates];
  const top = whole(topRaw, 1, 2);
  if (topRaw !== undefined && top === null) problem(FRAMING_KEYS.topPlates, "the number of top plates must be 1 or 2");
  const bearingRaw = str(v[FRAMING_KEYS.bearing]);
  const bearing = bearingRaw === "bearing" || bearingRaw === "non_bearing" ? bearingRaw : null;
  if (bearingRaw && !bearing) problem(FRAMING_KEYS.bearing, `the bearing classification "${bearingRaw}" must be bearing or non_bearing`);
  const jacksRaw = v[FRAMING_KEYS.jacksPerSide];
  const jacks = whole(jacksRaw, 0, 4);
  if (jacksRaw !== undefined && jacks === null) problem(FRAMING_KEYS.jacksPerSide, "jack studs per side must be a whole number from 0 to 4");
  const kingsRaw = v[FRAMING_KEYS.kingsPerSide];
  const kings = whole(kingsRaw, 1, 4);
  if (kingsRaw !== undefined && kings === null) problem(FRAMING_KEYS.kingsPerSide, "king studs per side must be a whole number from 1 to 4");
  const sillRaw = v[FRAMING_KEYS.sillPlies];
  const sill = whole(sillRaw, 1, 3);
  if (sillRaw !== undefined && sill === null) problem(FRAMING_KEYS.sillPlies, "sill plates must be a whole number from 1 to 3");
  const layout = str(v[FRAMING_KEYS.layoutFrom]);
  if (layout && layout !== "start" && layout !== "end") problem(FRAMING_KEYS.layoutFrom, `layout from "${layout}" must be start or end`);
  const merged: Record<string, OpeningOverride> = {};
  for (const key of FRAMING_OPENINGS_KEYS) {
    // A malformed field has no opening id. The same id can also occur in several stored fields.
    const report = (message: string, id?: string) => problem(id === undefined ? key : `${key}/override:${JSON.stringify(id)}`, message);
    const overrides = parseOpeningOverrides(v[key], report);
    for (const [id, o] of Object.entries(overrides)) {
      if (id in merged) report(`opening ${id} has two overrides`, id);
      else merged[id] = o;
    }
  }
  const packs = readStudPacks(v[FRAMING_KEYS.packs]);
  if (packs.problem) problem(FRAMING_KEYS.packs, packs.problem);
  const choice = <T extends string>(key: string, what: string, of: readonly T[]): T | undefined => {
    const raw = str(v[key]);
    const hit = of.find((x) => x === raw);
    if (raw && !hit) problem(key, `the ${what} detail "${raw}" must be ${of.join(", ")}`);
    return hit;
  };
  const corner = choice(FRAMING_KEYS.cornerDetail, "corner", CORNER_DETAILS);
  const tee = choice(FRAMING_KEYS.teeDetail, "tee", TEE_DETAILS);
  const ladder = num(v[FRAMING_KEYS.ladderSpacing]);
  if (ladder !== null && !(ladder > 0)) problem(FRAMING_KEYS.ladderSpacing, "the ladder block spacing must be more than 0");
  const [splices, backing, pockets] = [readPlateSplices(v[FRAMING_KEYS.splices]), readFixtureBacking(v[FRAMING_KEYS.backing]), readBeamPockets(v[FRAMING_KEYS.pockets])];
  for (const [key, r] of [[FRAMING_KEYS.splices, splices], [FRAMING_KEYS.backing, backing], [FRAMING_KEYS.pockets, pockets]] as const) if (r.problem) problem(key, r.problem);
  const details: FramingDetails = {
    ...(corner ? { corner } : {}), ...(tee ? { tee } : {}), ...(ladder !== null && ladder > 0 ? { ladderSpacingMm: ladder } : {}),
    ...(splices.value ? { splices: splices.value } : {}), ...(backing.value?.length ? { backing: backing.value } : {}), ...(pockets.value?.length ? { pockets: pockets.value } : {}),
  };
  const ov = { overrides: merged };
  // A saved record that can't be read still means the framing was saved: read it as saved and out of date, so the
  // derived members are never drawn over saved parts, and say so.
  const savedRaw = v[FRAMING_KEYS.saved];
  let saved = readSaved(savedRaw);
  if (!saved && str(savedRaw)) {
    saved = { signature: "", count: 0 };
  }
  return {
    wallId: str(v[FRAMING_KEYS.wall]),
    settings: {
      studSize,
      studSpacingMm: spacing !== null && spacing > 0 ? spacing : null,
      topPlates: top === 1 || top === 2 ? top : null,
      bearing,
      headerSize: str(v[FRAMING_KEYS.headerSize]),
      jacksPerSide: jacks,
      kingsPerSide: kings ?? DEFAULT_KINGS_PER_SIDE,
      sillPlies: sill ?? DEFAULT_SILL_PLIES,
      layoutFrom: layout === "end" ? "end" : "start",
      openings: ov.overrides,
      // Only when there are some, so framing saved before packs existed still matches its signature.
      ...(packs.packs.length ? { packs: packs.packs } : {}),
      ...(Object.keys(details).length ? { details } : {}),
    },
    problems: problemDetails.map((p) => p.message),
    problemDetails,
    saved,
    savedDamaged: saved !== null && saved.signature === "",
  };
}
