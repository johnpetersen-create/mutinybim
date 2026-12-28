// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, canonicalBytes, draftElements, finish, guard, isLiveElement, recordsOfKinds, refuse, sha384Digest, TrackedReader,
  type BimElement, type ElementKindItem, type ModelElementBase, type ModelState, type PackCommand, type UnitSystem,
} from "@permitzip/bim-kernel";
import type { PackCommandDef } from "@permitzip/bim-pack/runtime";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { designFloorMember, ENGINEERED_KINDS, FLOOR_DESIGN_ROLES, floorMemberPasses, WOOD_FLOOR_MEMBER_CALC_ID, WOOD_FLOOR_MEMBER_VERSION } from "./floor-member-design";
import { designRoofMember, ROOF_DESIGN_ROLES, roofMemberPasses, WOOD_ROOF_MEMBER_CALC_ID, WOOD_ROOF_MEMBER_VERSION } from "./roof-member-design";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { loadingStandardIds, structuralLoadingStandardOfRecord } from "../governing-loading-standard";
import { pathMemberGeometry } from "../gravity-transfer/path-members";
import { isGravityTransfer } from "../gravity-transfer/transfer-settings";
import { WOOD_BEAM_COLUMN_CALC_ID, WOOD_BEAM_COLUMN_VERSION } from "../wood-member/beam-column";
import { runWoodBeamColumn } from "../wood-member/beam-column-calc";
import { WOOD_MEMBER_CALC_ID, WOOD_MEMBER_VERSION } from "../wood-member/wood-member";
import { runWoodMember } from "../wood-member/wood-member-calc";
import { runWoodSlopedMember, WOOD_SLOPED_MEMBER_CALC_ID, WOOD_SLOPED_MEMBER_VERSION } from "../wood-engineering/sloped-member";
import { slopedMemberGeometryOf, statedOnSlope } from "./sloped-member-geometry";
import { copiedValuesIn, memberValuesIssue } from "../wood-products/member-catalog";
import { designHeader, framingHeaderSize, WOOD_HEADER_DESIGN_CALC_ID, WOOD_HEADER_DESIGN_VERSION } from "./header-design";
import { ndsCodeOfRecord, ndsCodeOfRecordIds, type NdsCodeOfRecord } from "./nds-edition";
import { studPasses, WOOD_STUD_CALC_ID, WOOD_STUD_VERSION, woodStud } from "./stud-design";

/**
 * A stored wood design: one header design or one stud design for a wall
 * framing set, as its own model element (as `struct.pad_calc_record` is for
 * a footing), so it saves, merges and undoes with the model.
 *
 * The save command does not take the caller's word for the result: it runs
 * the calculation again on the stored input and records what it finds, and it
 * refuses a design whose geometry (span, bearing, room for the header, stud
 * length and size) differs from what the framing gives now. Afterwards a
 * reader compares the framing's geometry with the stored one: when they
 * differ, the design is stale. Saving a design never changes the framing;
 * applying a header size is a separate, explicit change.
 *
 * The NDS edition is the project's: the save refuses a model with no
 * confirmed NDS Code of Record, and an input that names another edition or
 * source than that record. The record keeps which Code of Record it ran
 * under; when that record is superseded, or its edition or source changes,
 * the design is stale.
 */

export const WOOD_DESIGN_RECORD = "struct.wood_design_record";
export const SAVE_WOOD_DESIGN = "struct.save_wood_design";
export const DELETE_WOOD_DESIGN = "struct.delete_wood_design";
export const WOOD_DESIGN_RECORD_MAX_BYTES = 128 * 1024;

const MM_PER_IN = 25.4;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const id = z.string().trim().min(1).max(200);
const json = z.record(z.string(), z.unknown());

const row = z.object({
  size: z.string().max(80),
  outcome: z.string().max(20),
  reason: z.string().max(600),
  utilisation: z.number().nullable(),
}).strict();

const stored = {
  framingId: id,
  /** The opening a header design is for; null for a stud design. */
  openingId: id.nullable(),
  member: z.enum(["header", "stud", "floor_member", "roof_member", "path_member", "sloped_member"]),
  /** A floor or roof member design: the framing member's stable key. A gravity path member: its name on the path ("pack:W1/A"). Absent for headers and studs. */
  memberKey: id.optional(),
  calcId: z.string().max(120),
  calcVersion: z.string().max(40),
  input: json,
  inputFingerprint: z.string().max(200),
  /** The part of the input that comes from the framing, and its digest. */
  geometry: json,
  geometryFingerprint: z.string().max(200),
  /** Header: selected or none_passes. Stud: passes or fails. */
  status: z.string().max(40),
  /** The selected or checked size. */
  selected: z.string().max(80).nullable(),
  /** The size as the framing writes it ("2-2x10"), when it can: what applying the design sets. */
  framingSize: z.string().max(40).nullable(),
  governing: z.string().max(200).nullable(),
  maxUtilisation: z.number().nullable(),
  rows: z.array(row).max(200),
  savedAt: z.string().max(40),
  revision: z.string().max(40),
  /** The NDS Code of Record the design ran under. */
  codeOfRecord: z.object({ determinationId: id, version: z.number().int().min(0), edition: z.string().max(20), source: z.string().max(300) }).strict(),
};
const record = z.object({ kind: z.literal(WOOD_DESIGN_RECORD), ...stored });
export type WoodDesignRecord = z.output<typeof record>;

const saveCommand = z.object({
  type: z.literal(SAVE_WOOD_DESIGN),
  id,
  framingId: id,
  openingId: id.nullable(),
  member: z.enum(["header", "stud", "floor_member", "roof_member", "path_member", "sloped_member"]),
  memberKey: id.optional(),
  input: json,
  savedAt: z.string().max(40),
  revision: z.string().max(40),
}).strict();
const deleteCommand = z.object({ type: z.literal(DELETE_WOOD_DESIGN), id }).strict();
export type SaveWoodDesignCommand = z.input<typeof saveCommand>;

export interface WoodDesignRecordElement extends ModelElementBase, WoodDesignRecord {
  readonly kind: typeof WOOD_DESIGN_RECORD;
}
const storedElement = z.custom<BimElement>((v) => typeof v === "object" && v !== null && record.safeParse(v).success && typeof Reflect.get(v, "id") === "string", { message: "not a wood design record" });

export function readWoodDesignRecord(el: object): (WoodDesignRecord & { readonly id: string }) | null {
  const r = record.safeParse(el);
  const recordId: unknown = Reflect.get(el, "id");
  return r.success && typeof recordId === "string" ? { ...r.data, id: recordId } : null;
}

/** Every live wood design record for a framing set, or all of them. */
export function woodDesignRecords(elements: Readonly<Record<string, BimElement>>, framingId?: string): (WoodDesignRecord & { readonly id: string })[] {
  const out: (WoodDesignRecord & { readonly id: string })[] = [];
  // The kind index, reused across revisions: the review rule asks on every edit, and a pass over every element is 50-160 ms at 250k.
  for (const el of recordsOfKinds(elements, [WOOD_DESIGN_RECORD])) {
    if (!isLiveElement(el)) continue;
    const r = readWoodDesignRecord(el);
    if (r && (framingId === undefined || r.framingId === framingId)) out.push(r);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** The record id of a framing set's header design for an opening, or its stud design. */
export const woodDesignRecordId = (framingId: string, openingId: string | null): string => `${framingId}--${openingId ? `header-${openingId}` : "studs"}`;

/** The record id of a floor member's design: the framing set and the member's key, with characters an id avoids replaced. */
export const floorDesignRecordId = (framingId: string, memberKey: string): string => `${framingId}--floor-${memberKey.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/** The record id of a roof member's design. */
export const roofDesignRecordId = (framingId: string, memberKey: string): string => `${framingId}--roof-${memberKey.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/** The record id of a sloped member's design with its axial force, or of a tied rafter pair's (by its rafter tie). */
export const slopedDesignRecordId = (framingId: string, memberKey: string): string => `${framingId}--sloped-${memberKey.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/** The record id of the design of a member on a gravity path. */
export const pathDesignRecordId = (transferId: string, memberKey: string): string => `${transferId}--path-${memberKey.replace(/[^A-Za-z0-9_-]/g, "_")}`;

type MemberKind = "header" | "stud" | "floor_member" | "roof_member" | "path_member" | "sloped_member";
const keyed = (m: MemberKind) => m === "floor_member" || m === "roof_member" || m === "path_member" || m === "sloped_member";
/** These calcs take a strict input with no member_key of their own. */
const nameless = (m: MemberKind) => m === "path_member" || m === "sloped_member";
const isPathBeam = (memberKey: string | undefined) => memberKey?.startsWith("beam:") === true;

const isPlainRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The struct.save_wood_design command for a header (`openingId` given) or the studs (`openingId` null). The input is
 * copied as JSON, without undefined fields; the command works out the result itself. `savedAt` is the caller's, so
 * scripts and tests pass a fixed time.
 */
export function saveWoodDesignCommand(spec: { readonly framingId: string; readonly openingId: string | null; readonly memberKey?: string; readonly roof?: boolean; readonly path?: boolean; readonly sloped?: boolean; readonly input: unknown; readonly savedAt: string; readonly revision: string }): PackCommand {
  const copy: unknown = JSON.parse(JSON.stringify(spec.input ?? {}));
  return {
    type: SAVE_WOOD_DESIGN,
    id: spec.memberKey ? (spec.path ? pathDesignRecordId : spec.sloped ? slopedDesignRecordId : spec.roof ? roofDesignRecordId : floorDesignRecordId)(spec.framingId, spec.memberKey) : woodDesignRecordId(spec.framingId, spec.openingId),
    framingId: spec.framingId,
    openingId: spec.openingId,
    member: spec.memberKey ? (spec.path ? "path_member" : spec.sloped ? "sloped_member" : spec.roof ? "roof_member" : "floor_member") : spec.openingId ? "header" : "stud",
    ...(spec.memberKey ? { memberKey: spec.memberKey } : {}),
    input: isPlainRecord(copy) ? copy : {},
    savedAt: spec.savedAt,
    revision: spec.revision,
  };
}

// ---------------------------------------------------------------- geometry from the framing

export interface HeaderGeometry {
  readonly mark: string;
  readonly clear_span_in: number;
  readonly bearing_length_in: number;
  readonly max_depth_in: number;
  readonly max_breadth_in: number;
}
export interface StudGeometry {
  readonly nominal: string;
  readonly length_in: number;
}
export type Refused = { readonly refused: string };
export const isRefused = (v: object): v is Refused => typeof Reflect.get(v, "refused") === "string";

type Elements = Readonly<Record<string, BimElement>>;

/** What the framing says about one opening's header: span, bearing on the jacks, room under the top plates, wall depth. Plus the header size it uses now. */
export function headerGeometryOf(elements: Elements, framing: BimElement, openingId: string, units?: UnitSystem): { readonly geometry: HeaderGeometry; readonly currentSize: string | null; readonly jacksPerSide: number } | Refused {
  const read = wallFramingOf(elements, framing, units);
  if (!read) return { refused: `${framing.id} is not a wall framing set.` };
  if (read.duplicateOf) return { refused: `${framing.id} duplicates framing set ${read.duplicateOf} on the same wall: design with that one.` };
  const opening = elements[openingId];
  if (opening?.kind !== "opening") return { refused: `There is no opening ${openingId}.` };
  const mark = opening.mark ? opening.mark : openingId;
  const jacks = read.members.filter((m) => m.role === "jack_stud" && m.openingId === openingId);
  const stud = read.settings.settings.studSize;
  if (read.settings.settings.openings[openingId]?.skip) return { refused: `${mark} is left unframed by its override: there is no header to design.` };
  const left = jacks.filter((m) => m.key.includes("-jack-l"));
  if (jacks.length === 0 || left.length === 0 || !stud) return { refused: `${mark} has no jack studs in the framing, so its header has no stated bearing. Set jacksPerSide on the framing first.` };
  const head = Math.min(...jacks.map((m) => m.zTop));
  const plates = read.members.filter((m) => m.role === "top_plate");
  if (plates.length === 0) return { refused: `${framing.id} has no top plates in the framing.` };
  const plateBottom = Math.min(...plates.map((m) => m.zBottom));
  const header = read.members.find((m) => m.role === "header" && m.openingId === openingId);
  return {
    geometry: {
      mark: `${mark} header`,
      clear_span_in: r3(opening.width / MM_PER_IN),
      bearing_length_in: r3((left.length * stud.thicknessMm) / MM_PER_IN),
      max_depth_in: r3((plateBottom - head) / MM_PER_IN),
      max_breadth_in: r3(stud.depthMm / MM_PER_IN),
    },
    currentSize: header ? header.assembly ?? header.size : null,
    jacksPerSide: left.length,
  };
}

/** What the framing says about its common studs: their size and length between the plates. */
export function studGeometryOf(elements: Elements, framing: BimElement, units?: UnitSystem): { readonly geometry: StudGeometry; readonly spacingIn: number | null; readonly bearing: string | null } | Refused {
  const read = wallFramingOf(elements, framing, units);
  if (!read) return { refused: `${framing.id} is not a wall framing set.` };
  if (read.duplicateOf) return { refused: `${framing.id} duplicates framing set ${read.duplicateOf} on the same wall: design with that one.` };
  const studs = read.members.filter((m) => m.role === "stud");
  const s = read.settings.settings;
  if (studs.length === 0 || !s.studSize) return { refused: `${framing.id} has no common studs in the framing: state the stud size and spacing first.` };
  return {
    geometry: { nominal: s.studSize.label, length_in: r3(Math.max(...studs.map((m) => m.lengthMm)) / MM_PER_IN) },
    spacingIn: s.studSpacingMm === null ? null : r3(s.studSpacingMm / MM_PER_IN),
    bearing: s.bearing,
  };
}

type MemberEnd = "seat" | "unstated" | "hung" | "none";
/** What a framed member's two ends give its design. */
interface EndBearings {
  /** The bearing to design with, in inches: the shortest of the framing's seats and the stated length. Null while an end still needs one. */
  readonly bearingIn: number | null;
  /** The ends the framing gives no length for, in words: "the start, hung from H-hole1; the end, on wE-1". Null when it gives both. */
  readonly statedAt: string | null;
}

/**
 * A member is designed only with both ends carried and a bearing length known at each. A seat comes from the framing. In
 * a hanger, or on a wall or beam the framing gives no length for, the engineer states it, and it never lengthens a seat
 * the framing does give. An end on nothing is refused.
 */
function endBearingsOf(m: { readonly key: string; readonly bearsOn?: readonly [string, string]; readonly bearingMm?: readonly [number, number]; readonly ends?: readonly [MemberEnd, MemberEnd] }, statedIn: unknown): EndBearings | Refused {
  const { ends, bearsOn, bearingMm } = m;
  if (!ends || !bearsOn || !bearingMm) return { refused: `${m.key} does not say what its ends bear on.` };
  const open = (["start", "end"] as const).filter((_e, i) => ends[i] === "none");
  if (open.length) return { refused: `${m.key} has nothing under its ${open.join(" or its ")}, so it is not designed. Put a post there, or list the wall or beam it bears on.` };
  const seats = bearingMm.filter((_b, i) => ends[i] === "seat").map((b) => b / MM_PER_IN);
  const unknown = (["start", "end"] as const).flatMap((e, i) => (ends[i] === "seat" ? [] : [`the ${e}, ${ends[i] === "hung" ? "hung from" : "on"} ${bearsOn[i]}`]));
  if (unknown.length === 0) return { bearingIn: r3(Math.min(...seats)), statedAt: null };
  const stated = typeof statedIn === "number" && Number.isFinite(statedIn) && statedIn > 0 ? statedIn : null;
  return { bearingIn: stated === null ? null : r3(Math.min(stated, ...seats)), statedAt: unknown.join("; ") };
}

export interface FramedMemberGeometry {
  readonly geometry: Record<string, string | number>;
  /** What the engineer must still state before the member can be designed, or null. */
  readonly bearingNeeded: string | null;
}

/**
 * What the floor framing says about one member for its design: role, span between bearing centres, plies, dressed size,
 * bearing. `statedBearingIn` is the engineer's bearing length at the ends the framing gives none for.
 */
export function floorMemberGeometryOf(elements: Elements, framing: BimElement, memberKey: string, statedBearingIn?: unknown): FramedMemberGeometry | Refused {
  const read = floorFramingOf(elements, framing);
  if (!read) return { refused: `${framing.id} is not a floor framing set.` };
  if (read.duplicateOf) return { refused: `${framing.id} duplicates floor framing set ${read.duplicateOf}: design with that one.` };
  const m = read.members.find((x) => x.key === memberKey);
  if (!m) return { refused: `Floor framing ${framing.id} has no member ${memberKey} now.` };
  if (!(FLOOR_DESIGN_ROLES as readonly string[]).includes(m.role)) return { refused: `${memberKey} is a ${m.role.replace("_", " ")}: only joists, tail joists, trimmers, headers and girder pieces are designed here.` };
  const joist = read.settings.settings.joist;
  if (joist?.kind === "cfs" && m.role !== "girder") return { refused: `${memberKey} is ${joist.label}, cold-formed steel: check it with struct.cfs_member.` };
  const product = m.role !== "girder" && joist && joist.kind !== "sawn" ? joist : null;
  const kind = product ? ENGINEERED_KINDS.find((x) => x === product.kind) : undefined;
  if (product && !kind) return { refused: `${memberKey} is ${product.label}, a ${product.kind.replace("_", " ")}: it is not designed as a floor member here.` };
  if (m.spanMm === undefined || !(m.spanMm > 0)) return { refused: `${memberKey} has no span between bearings.` };
  if (m.overhangMm || m.between) return { refused: `${memberKey} ${m.overhangMm ? "cantilevers past its support" : "runs over more than two supports"}: this design is for a simple span. Carry the floor in a gravity path and design it there with structural.designPathMember, which takes the overhang and every support.` };
  const plies = m.assembly ? Number(/^(\d+)-/.exec(m.assembly)?.[1] ?? 1) : 1;
  const ends = endBearingsOf(m, statedBearingIn);
  if (isRefused(ends)) return ends;
  const geometry: Record<string, string | number> = {
    member_key: memberKey,
    role: m.role,
    span_ft: r3(m.spanMm / 304.8),
    plies,
    // Girders and headers run across the joists: one ply's thickness is along the joists. Plies are drawn one member each.
    thickness_in: r3((m.role === "girder" || m.role === "header" ? m.u1 - m.u0 : m.v1 - m.v0) / MM_PER_IN),
    depth_in: r3((m.z1 - m.z0) / MM_PER_IN),
    ...(product && kind ? { product: `${product.label} by ${product.manufacturer ?? "an unnamed maker"}${product.series ? `, ${product.series}` : ""}`, product_kind: kind } : {}),
    ...(ends.bearingIn === null ? {} : { bearing_length_in: ends.bearingIn }),
    ...(ends.statedAt === null ? {} : { stated_bearing_at: ends.statedAt }),
  };
  return { geometry, bearingNeeded: ends.bearingIn === null ? `bearing_length_in: state the bearing length at ${ends.statedAt}. The framing gives none there.` : null };
}

/**
 * What the roof framing says about one member for its design: role, horizontal span between bearing centres, slope,
 * plies, dressed size, seat. Only members a simply supported beam describes: hips, jacks, rafters on a ridge board,
 * continuous members and trusses are refused in words. `statedSeatIn` is the engineer's seat in a hanger.
 */
export function roofMemberGeometryOf(elements: Elements, framing: BimElement, memberKey: string, statedSeatIn?: unknown): FramedMemberGeometry | Refused {
  const read = roofFramingOf(elements, framing);
  if (!read) return { refused: `${framing.id} is not a roof framing set.` };
  if (read.duplicateOf) return { refused: `${framing.id} duplicates roof framing set ${read.duplicateOf}: design with that one.` };
  if (read.system === "trusses") return { refused: `Roof ${read.roofId ?? ""} is framed with manufactured trusses: they are designed by their supplier, and not here.` };
  const m = read.members.find((x) => x.key === memberKey);
  if (!m) return { refused: `Roof framing ${framing.id} has no member ${memberKey} now.` };
  const rafter = read.settings.settings.rafter;
  if (rafter?.kind === "cfs" && m.role !== "ridge_beam") return { refused: `${memberKey} is ${rafter.label}, cold-formed steel: check it with struct.cfs_member.` };
  if (m.role === "hip_rafter" || m.role === "jack_rafter" || m.role === "valley_rafter" || m.role === "purlin") return { refused: `${memberKey} is a ${m.role.replace("_", " ")}: its load comes from the members on it, so it is not designed here from a stated line load. Carry the roof with structural.gravityTransfer and design it with structural.designPathMember.` };
  if (m.role === "rafter_tie") return { refused: `${memberKey} is a rafter tie: structural.designSlopedMember checks it with the pair it holds.` };
  if (!(ROOF_DESIGN_ROLES as readonly string[]).includes(m.role)) return { refused: `${memberKey} is a ${m.role.replace("_", " ")}: only rafters, tail rafters, trimmers, headers and ridge beam pieces are designed here.` };
  if (m.bearsOn?.some((on) => /^RG\d/.test(on))) return { refused: `${memberKey} leans on a ridge board: it pushes out on its wall, which rafter ties must hold (structural.designRafterTies), so it is not a beam on two supports. Make the ridge a beam to design the rafters as beams.` };
  if (m.bearsOn?.includes("nothing") || m.bearsOn?.includes("apex")) return { refused: `${memberKey} has an end on nothing that carries it.` };
  if ((m.supportCount ?? 2) > 2) return { refused: `${memberKey} runs over ${m.supportCount} supports: continuous members are not designed here. Cut it over the interior support, or design it by hand.` };
  if (m.spanMm === undefined || !(m.spanMm > 0)) return { refused: `${memberKey} has no span between bearings.` };
  const plies = m.assembly ? Number(/^(\d+)-/.exec(m.assembly)?.[1] ?? 1) : 1;
  // A roof member sits on a wall or post with a seat the framing works out, or hangs off a ridge beam, header or trimmer.
  const endOf = (b: number): MemberEnd => (b > 0 ? "seat" : m.role === "ridge_beam" ? "none" : "hung");
  const [low = 0, high = 0] = m.bearingMm ?? [];
  const ends = endBearingsOf({ ...m, ends: [endOf(low), endOf(high)] }, statedSeatIn);
  if (isRefused(ends)) return ends;
  const geometry: Record<string, string | number> = {
    member_key: memberKey,
    role: m.role,
    horizontal_span_ft: r3(m.spanMm / 304.8),
    slope: Math.round(Math.abs(m.slope) * 10000) / 10000,
    plies,
    thickness_in: r3(m.widthMm / MM_PER_IN),
    depth_in: r3(m.depthMm / MM_PER_IN),
    ...(ends.bearingIn === null ? {} : { bearing_seat_in: ends.bearingIn }),
    ...(ends.statedAt === null ? {} : { stated_bearing_at: ends.statedAt }),
  };
  return { geometry, bearingNeeded: ends.bearingIn === null ? `bearing_seat_in: state the seat length at ${ends.statedAt}. The framing gives none there.` : null };
}

/** An ASCE 7 edition as the calcs name it, from however the project recorded it: "2016", "7-16", "16". Null for one they don't implement. */
export function asce7EditionOf(edition: string | null | undefined): "2016" | "2022" | null {
  const m = /^(?:ASCE(?:\/SEI)?\s*)?(?:7-)?(?:20)?(16|22)$/i.exec((edition ?? "").trim());
  return m?.[1] === "16" ? "2016" : m?.[1] === "22" ? "2022" : null;
}

const SIDE_WIDTH = "side_width_ft";
/** What the calc input says about a path member, to hold against the model: a beam's supports without the bearing lengths the engineer adds. */
const statedOnPath = (input: Readonly<Record<string, unknown>>, k: string): unknown => (k === "supports" && Array.isArray(input.supports) ? input.supports.map((s: unknown) => (isPlainRecord(s) ? { at_ft: s.at_ft, name: s.name } : s)) : input[k]);

/** The project's ASCE 7 edition as the calcs take it, or why there is none. */
function asce7Now(elements: Elements): { readonly asce7: { readonly edition: "2016" | "2022"; readonly source_reference: string } } | Refused {
  const std = structuralLoadingStandardOfRecord({ elements });
  const edition = asce7EditionOf(std.edition);
  if (std.status !== "recorded" || !edition) return { refused: `The loads are combined only under a confirmed ASCE 7-16 or 7-22 Code of Record. ${std.message}` };
  return { asce7: { edition, source_reference: std.sourceReference ?? "the project's ASCE 7 Code of Record" } };
}

const digest = (v: unknown): string => sha384Digest(canonicalBytes(v));

function geometryNow(elements: Elements, framing: BimElement, member: MemberKind, openingId: string | null, units?: UnitSystem, memberKey?: string, input: Readonly<Record<string, unknown>> = {}): Record<string, unknown> | Refused {
  if (member === "path_member") {
    if (!memberKey) return { refused: "A gravity path design names its member." };
    const g = pathMemberGeometry(elements, framing, memberKey, units);
    if (isRefused(g)) return g;
    const std = asce7Now(elements);
    if (isRefused(std)) return std;
    const { mark: _mark, ...rest } = g.geometry;
    // The width the side pressure is spread over isn't an input, but a changed stud spacing makes the design stale.
    return { ...rest, ...(g.kind === "column" && g.sideWidthFt !== null ? { [SIDE_WIDTH]: g.sideWidthFt } : {}), ...std };
  }
  if (member === "sloped_member") {
    if (!memberKey) return { refused: "A sloped member design names its member, or the tie of its pair." };
    const g = slopedMemberGeometryOf(elements, framing, memberKey);
    if (isRefused(g)) return g;
    const std = asce7Now(elements);
    return isRefused(std) ? std : { ...g, ...std };
  }
  if (member === "roof_member") {
    if (!memberKey) return { refused: "A roof member design names its member." };
    const g = roofMemberGeometryOf(elements, framing, memberKey, input.bearing_seat_in);
    if (isRefused(g)) return g;
    return g.bearingNeeded ? { refused: g.bearingNeeded } : { ...g.geometry };
  }
  if (member === "floor_member") {
    if (!memberKey) return { refused: "A floor member design names its member." };
    const g = floorMemberGeometryOf(elements, framing, memberKey, input.bearing_length_in);
    if (isRefused(g)) return g;
    return g.bearingNeeded ? { refused: g.bearingNeeded } : { ...g.geometry };
  }
  if (member === "header") {
    if (!openingId) return { refused: "A header design names its opening." };
    const g = headerGeometryOf(elements, framing, openingId, units);
    if (isRefused(g)) return g;
    const { mark: _mark, ...rest } = g.geometry;
    return rest;
  }
  const g = studGeometryOf(elements, framing, units);
  return isRefused(g) ? g : { ...g.geometry };
}

/** The geometry fields a design input must carry, from the framing: a header's span, bearing, depth and breadth limits; a stud's size and length. */
export const GEOMETRY_KEYS = { header: ["clear_span_in", "bearing_length_in", "max_depth_in", "max_breadth_in"], stud: ["nominal", "length_in"], floor_member: ["member_key", "role", "span_ft", "plies", "thickness_in", "depth_in", "bearing_length_in", "stated_bearing_at", "product", "product_kind"], roof_member: ["member_key", "role", "horizontal_span_ft", "slope", "plies", "thickness_in", "depth_in", "bearing_seat_in", "stated_bearing_at"] } as const;

export interface WoodDesignState {
  /** The framing's geometry differs from the design's, the framing set is gone, or the calc has a newer version. */
  readonly stale: boolean;
  readonly reasons: readonly string[];
  /** Header designs: whether the framing uses the selected size. Null for a stud design, or a header with no framing size. */
  readonly applied: boolean | null;
  readonly currentSize: string | null;
}

const codeLine = (c: NdsCodeOfRecord | WoodDesignRecord["codeOfRecord"]) => `NDS ${c.edition} (${c.source})`;

/** How the project's NDS Code of Record differs from the one a design ran under, or null when it is the same. */
export function codeOfRecordChange(elements: Elements, ranUnder: WoodDesignRecord["codeOfRecord"]): string | null {
  const now = ndsCodeOfRecord(elements);
  if (!now.ok) return `The design ran under ${codeLine(ranUnder)}, and now: ${now.reason}`;
  const n = now.record;
  if (n.determinationId === ranUnder.determinationId && n.version === ranUnder.version && n.edition === ranUnder.edition && n.source === ranUnder.source) return null;
  if (n.edition !== ranUnder.edition) return `The NDS Code of Record changed since the design: NDS ${ranUnder.edition}, now NDS ${n.edition}.`;
  if (n.source !== ranUnder.source) return `The NDS Code of Record's source changed since the design: now ${n.source} (was ${ranUnder.source}).`;
  return `The NDS Code of Record was replaced since the design: ${ranUnder.determinationId} v${ranUnder.version}, now ${n.determinationId} v${n.version}.`;
}

const said = (v: unknown): string => JSON.stringify(v) ?? "not stated";

/** Whether a stored design still describes the framing and the project's NDS Code of Record. */
export function woodDesignState(elements: Elements, r: WoodDesignRecord, units?: UnitSystem): WoodDesignState {
  const framing = elements[r.framingId];
  const kindOk = r.member === "path_member" ? isGravityTransfer(framing) : r.member === "roof_member" || r.member === "sloped_member" ? isRoofFraming(framing) : r.member === "floor_member" ? isFloorFraming(framing) : isWallFraming(framing);
  if (!framing || !kindOk) return { stale: true, reasons: [`The framing set ${r.framingId} is gone.`], applied: null, currentSize: null };
  const reasons: string[] = [];
  const code = codeOfRecordChange(elements, r.codeOfRecord);
  if (code) reasons.push(code);
  const version = r.member === "path_member" ? (isPathBeam(r.memberKey) ? WOOD_MEMBER_VERSION : WOOD_BEAM_COLUMN_VERSION) : r.member === "sloped_member" ? WOOD_SLOPED_MEMBER_VERSION : r.member === "header" ? WOOD_HEADER_DESIGN_VERSION : r.member === "floor_member" ? WOOD_FLOOR_MEMBER_VERSION : r.member === "roof_member" ? WOOD_ROOF_MEMBER_VERSION : WOOD_STUD_VERSION;
  if (r.calcVersion !== version) reasons.push(`The design was run with ${r.calcId} ${r.calcVersion}; this release is ${version}.`);
  const now = geometryNow(elements, framing, r.member, r.openingId, units, r.memberKey, r.input);
  if (isRefused(now)) reasons.push(now.refused);
  else if (digest(now) !== r.geometryFingerprint) {
    const changed = Object.keys({ ...now, ...r.geometry }).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(r.geometry[k]));
    reasons.push(`The framing changed since the design: ${changed.map((k) => `${k} was ${said(r.geometry[k])}, now ${said(now[k])}`).join("; ")}.`);
  }
  // Values copied from a wood member catalog: a design made with an older record of it is out of date.
  for (const { set } of copiedValuesIn(r.input)) { const issue = memberValuesIssue(elements, set); if (issue?.stale) reasons.push(issue.message); }
  let applied: boolean | null = null;
  let currentSize: string | null = null;
  if (r.member === "header" && r.openingId) {
    const g = headerGeometryOf(elements, framing, r.openingId, units);
    currentSize = isRefused(g) ? null : g.currentSize;
    applied = r.framingSize ? currentSize === r.framingSize : null;
  }
  return { stale: reasons.length > 0, reasons, applied, currentSize };
}

// ---------------------------------------------------------------- commands

export const WOOD_DESIGN_RECORD_ROW: ElementKindItem = {
  kind: WOOD_DESIGN_RECORD,
  label: "Wood header or stud design",
  nature: "intent",
  upgrade: { newForOlderPeers: true },
  read: (el) => (readWoodDesignRecord(el) ? { ok: true } : { ok: false, reason: "Store the framing set, the member, the calc input and its result." }),
};

/** Run the design on the stored input: what the record keeps. Never trusts a result the caller sends. */
function resultOf(member: MemberKind, input: Record<string, unknown>, memberKey?: string): Pick<WoodDesignRecord, "calcId" | "calcVersion" | "status" | "selected" | "framingSize" | "governing" | "maxUtilisation" | "rows"> | Refused {
  if (member === "path_member") {
    const beam = isPathBeam(memberKey);
    const out = beam ? runWoodMember(input) : runWoodBeamColumn(input);
    const of = (k: string) => out.values.find((x) => x.key === k)?.value;
    const status = of("status");
    // A design with something left open is saved as incomplete, never as passing; one that never ran isn't saved.
    if (!out.detail || (status !== "passes" && status !== "fails" && status !== "incomplete")) return { refused: `The design is incomplete, so it is not saved: ${out.issues.filter((x) => x.severity === "error").slice(0, 4).map((x) => x.message).join("; ")}.` };
    const size = String(of("size") ?? "").slice(0, 80);
    const util = of("max_utilisation");
    return {
      calcId: beam ? WOOD_MEMBER_CALC_ID : WOOD_BEAM_COLUMN_CALC_ID, calcVersion: beam ? WOOD_MEMBER_VERSION : WOOD_BEAM_COLUMN_VERSION, status,
      selected: size, framingSize: null, governing: String(of("governing") ?? "").slice(0, 200) || null, maxUtilisation: typeof util === "number" ? r3(util) : null,
      rows: [...out.detail.open.map((x) => ({ size, outcome: "open", reason: x.slice(0, 600), utilisation: null })), ...out.detail.checks.map((x) => ({ size, outcome: x.utilisation <= 1 + 1e-9 ? "within" : "over", reason: `${x.label}: ${x.words}`.slice(0, 600), utilisation: r3(x.utilisation) }))].slice(0, 200),
    };
  }
  if (member === "sloped_member") {
    const out = runWoodSlopedMember(input);
    const of = (k: string) => out.values.find((x) => x.key === k)?.value;
    const status = of("status");
    if (!out.detail || (status !== "passes" && status !== "fails" && status !== "incomplete")) return { refused: `The design is incomplete, so it is not saved: ${out.issues.filter((x) => x.severity === "error").slice(0, 4).map((x) => x.message).join("; ")}.` };
    const util = of("max_utilisation");
    const size = out.detail.members[0]?.size.slice(0, 80) ?? "";
    return {
      calcId: WOOD_SLOPED_MEMBER_CALC_ID, calcVersion: WOOD_SLOPED_MEMBER_VERSION, status, selected: size, framingSize: null,
      governing: String(of("governing") ?? "").slice(0, 200) || null, maxUtilisation: typeof util === "number" ? r3(util) : null,
      rows: [...out.detail.open.map((x) => ({ size, outcome: "open", reason: x.slice(0, 600), utilisation: null })), ...out.detail.checks.map((x) => ({ size, outcome: x.utilisation <= 1 + 1e-9 ? "within" : "over", reason: `${x.label}: ${x.words}`.slice(0, 600), utilisation: r3(x.utilisation) }))].slice(0, 200),
    };
  }
  if (member === "roof_member") {
    const d = designRoofMember(input);
    if (!d.ok) return { refused: `The roof member design is incomplete, so it is not saved: ${d.missing.slice(0, 4).join("; ")}.` };
    const util = d.output.values.find((x) => x.key === "max_utilisation");
    const gov = d.output.values.find((x) => x.key === "governing");
    const size = `${d.beam.plies}-${d.beam.thickness_in}x${d.beam.depth_in} in.`;
    return {
      calcId: WOOD_ROOF_MEMBER_CALC_ID, calcVersion: WOOD_ROOF_MEMBER_VERSION, status: roofMemberPasses(d) ? "passes" : "fails",
      selected: size, framingSize: null,
      governing: typeof gov?.value === "string" ? gov.value.slice(0, 200) : null,
      maxUtilisation: typeof util?.value === "number" ? r3(util.value) : null,
      rows: d.output.steps.slice(0, 200).map((st) => ({ size, outcome: "step", reason: `${st.label}: ${st.detail}`.slice(0, 600), utilisation: null })),
    };
  }
  if (member === "floor_member") {
    const d = designFloorMember(input);
    if (!d.ok) return { refused: `The floor member design is incomplete, so it is not saved: ${d.missing.slice(0, 4).join("; ")}.` };
    const util = d.output.values.find((x) => x.key === "max_utilisation");
    const gov = d.output.values.find((x) => x.key === "governing");
    const size = `${d.beam.plies}-${d.beam.thickness_in}x${d.beam.depth_in} in.`;
    return {
      calcId: WOOD_FLOOR_MEMBER_CALC_ID, calcVersion: WOOD_FLOOR_MEMBER_VERSION, status: floorMemberPasses(d) ? "passes" : "fails",
      selected: size, framingSize: null,
      governing: typeof gov?.value === "string" ? gov.value.slice(0, 200) : null,
      maxUtilisation: typeof util?.value === "number" ? r3(util.value) : null,
      rows: d.output.steps.slice(0, 200).map((st) => ({ size, outcome: "step", reason: `${st.label}: ${st.detail}`.slice(0, 600), utilisation: null })),
    };
  }
  if (member === "header") {
    const r = designHeader(input);
    if (r.status === "incomplete") return { refused: `The header design is incomplete, so it is not saved: ${r.missing.slice(0, 4).join("; ")}.` };
    const sel = r.selected;
    return {
      calcId: WOOD_HEADER_DESIGN_CALC_ID, calcVersion: WOOD_HEADER_DESIGN_VERSION, status: r.status,
      selected: sel?.size.label ?? null, framingSize: sel ? framingHeaderSize(sel) : null,
      governing: sel?.governing ? sel.governing.label : null, maxUtilisation: sel?.governing ? r3(sel.governing.utilisation) : null,
      rows: r.candidates.slice(0, 200).map((c) => ({ size: c.size.label.slice(0, 80), outcome: c.outcome, reason: c.reason.slice(0, 600), utilisation: c.governing ? r3(c.governing.utilisation) : null })),
    };
  }
  const s = woodStud(input);
  if (!s.ok) return { refused: `The stud design is incomplete, so it is not saved: ${s.missing.slice(0, 4).join("; ")}.` };
  const worst = s.result.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const ok = studPasses(s.result);
  return {
    calcId: WOOD_STUD_CALC_ID, calcVersion: WOOD_STUD_VERSION, status: ok ? "passes" : "fails",
    selected: s.result.size.label, framingSize: null, governing: worst.label, maxUtilisation: r3(worst.utilisation),
    rows: s.result.checks.map((c) => ({ size: s.result.size.label, outcome: c.utilisation <= 1 + 1e-9 ? "within" : "over", reason: `${c.label}: ${c.words}`.slice(0, 600), utilisation: r3(c.utilisation) })),
  };
}

export const SAVE_WOOD_DESIGN_COMMAND: PackCommandDef = {
  type: SAVE_WOOD_DESIGN,
  schema: saveCommand,
  execute(model, raw) {
    return guard(() => {
      const parsed = saveCommand.safeParse(raw);
      if (!parsed.success) refuse("invalid_value", `The wood design is not valid: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}.`);
      const c = parsed.data;
      if (JSON.stringify(c.input).length > WOOD_DESIGN_RECORD_MAX_BYTES) refuse("invalid_value", `The wood design input is larger than ${WOOD_DESIGN_RECORD_MAX_BYTES / 1024} KiB.`);
      if ((c.member === "header") !== (c.openingId !== null)) refuse("invalid_value", "A header design names its opening; a stud or floor member design names none.");
      if (keyed(c.member) !== (c.memberKey !== undefined)) refuse("invalid_value", "A floor or roof member design names its member key; a header or stud design names none.");
      if (keyed(c.member) && !nameless(c.member) && c.input.member_key !== c.memberKey) refuse("invalid_value", `The design's member_key ${JSON.stringify(c.input.member_key)} is not the member ${c.memberKey} it is saved for.`);
      const reader = new TrackedReader(model);
      const framing = reader.get(asElementId(c.framingId));
      if (c.member === "path_member") {
        if (!isLiveElement(framing) || !isGravityTransfer(framing)) refuse("element_not_found", "Choose an existing gravity transfer set.", [asElementId(c.framingId)]);
      } else if (c.member === "roof_member" || c.member === "sloped_member") {
        if (!isLiveElement(framing) || !isRoofFraming(framing)) refuse("element_not_found", "Choose an existing roof framing set.", [asElementId(c.framingId)]);
      } else if (c.member === "floor_member") {
        if (!isLiveElement(framing) || !isFloorFraming(framing)) refuse("element_not_found", "Choose an existing floor framing set.", [asElementId(c.framingId)]);
      } else if (!isLiveElement(framing) || !isWallFraming(framing)) refuse("element_not_found", "Choose an existing wall framing set.", [asElementId(c.framingId)]);
      const now = geometryNow(model.elements, framing, c.member, c.openingId, undefined, c.memberKey, c.input);
      if (isRefused(now)) return refuse("invalid_value", now.refused);
      const geometry: Record<string, unknown> = { ...now };
      const onSlope = c.member === "sloped_member" ? statedOnSlope(c.input) : null;
      const differs = (c.member === "path_member" || c.member === "sloped_member" ? Object.keys(geometry).filter((k) => k !== SIDE_WIDTH) : GEOMETRY_KEYS[c.member]).filter((k) => JSON.stringify(onSlope ? onSlope[k] : c.member === "path_member" ? statedOnPath(c.input, k) : c.input[k]) !== JSON.stringify(geometry[k]));
      if (c.member === "path_member" && !("axial_windows" in geometry) && c.input.axial_windows !== undefined) differs.push("axial_windows");
      if (differs.length > 0) refuse("invalid_value", `The design's ${differs.join(", ")} differ from the framing (${differs.map((k) => `${k} ${JSON.stringify(geometry[k])}`).join(", ")}). Design again from the framing as it is.`);
      const code = ndsCodeOfRecord(model.elements);
      if (!code.ok) return refuse("invalid_value", code.reason);
      reader.get(asElementId(code.record.determinationId));
      const named: unknown = c.input.nds;
      const edition: unknown = isPlainRecord(named) ? named.edition : undefined;
      const source: unknown = isPlainRecord(named) ? named.source_reference : undefined;
      if (edition !== code.record.edition || source !== code.record.source) {
        refuse("invalid_value", `The design names ${typeof edition === "string" ? `NDS ${edition}` : "no NDS edition"}${typeof source === "string" ? ` (${source})` : ""}, but the project's NDS Code of Record is ${codeLine(code.record)}. Design again under the project's record.`);
      }
      const result = resultOf(c.member, c.input, c.memberKey);
      if (isRefused(result)) return refuse("invalid_value", result.refused);
      const key = asElementId(c.id);
      const existing = reader.find(key);
      const other = woodDesignRecords(model.elements, c.framingId).find((r) => r.member === c.member && r.openingId === c.openingId && r.memberKey === c.memberKey && r.id !== c.id);
      if (other) refuse("already_exists", `This ${c.member} already has design record ${other.id}; save to that id.`, [asElementId(other.id)]);
      if (existing && isLiveElement(existing) && String(existing.kind) !== WOOD_DESIGN_RECORD) refuse("already_exists", `${c.id} is another kind of element.`, [key]);
      const working = draftElements(model.elements);
      const base = existing && isLiveElement(existing) ? { id: existing.id, version: existing.version, authoredRev: existing.authoredRev } : { id: key, version: 0, authoredRev: {} };
      const el: WoodDesignRecordElement = {
        ...base,
        kind: WOOD_DESIGN_RECORD,
        framingId: c.framingId, openingId: c.openingId, member: c.member, ...(c.memberKey ? { memberKey: c.memberKey } : {}),
        input: c.input, inputFingerprint: digest(c.input),
        geometry, geometryFingerprint: digest(geometry),
        ...result,
        savedAt: c.savedAt, revision: c.revision,
        codeOfRecord: { ...code.record },
        ...(framing.partition && { partition: framing.partition }),
      };
      working[key] = storedElement.parse(el);
      return finish(reader, working, [key], [], () => [], {
        summary: [`${existing ? "Updated" : "Saved"} the ${c.member} design ${c.id} (${el.status}${el.selected ? `, ${el.selected}` : ""})`],
      });
    });
  },
};

export const DELETE_WOOD_DESIGN_COMMAND: PackCommandDef = {
  type: DELETE_WOOD_DESIGN,
  schema: deleteCommand,
  execute(model, raw) {
    return guard(() => {
      const parsed = deleteCommand.safeParse(raw);
      if (!parsed.success) refuse("invalid_value", "Name the wood design record to remove.");
      const reader = new TrackedReader(model);
      const key = asElementId(parsed.data.id);
      const el = reader.get(key);
      if (!isLiveElement(el) || String(el.kind) !== WOOD_DESIGN_RECORD) refuse("element_not_found", "Choose an existing wood design record.", [key]);
      const working = draftElements(model.elements);
      delete working[key];
      return finish(reader, working, [], [], () => [], { removedIds: [key], summary: [`Removed wood design record ${parsed.data.id}`] });
    });
  },
};

/** The ids a framing set's designs depend on beyond the framing: its records, the Code of Record each ran under and the project's now. For lint and calc blocks. */
export function woodDesignDependencies(model: Pick<ModelState, "elements">, framingId: string): string[] {
  const records = woodDesignRecords(model.elements, framingId);
  const codes = new Set(records.map((r) => r.codeOfRecord.determinationId));
  for (const id of ndsCodeOfRecordIds(model.elements)) codes.add(id);
  if (records.some((r) => r.member === "path_member" || r.member === "sloped_member")) for (const id of loadingStandardIds(model.elements)) codes.add(id);
  for (const r of records) for (const { from } of copiedValuesIn(r.input)) if (from) codes.add(from.catalog);
  return [...records.map((r) => r.id), ...[...codes].filter((id) => model.elements[id])];
}
