// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  drawnPieces, endWords, isFloorFraming, isRoofFraming, isWallFraming, isWoodFabrication, issueOf, longSide, WOOD_FABRICATION_CATEGORY, WOOD_FABRICATION_CLASS, woodFabricationIssueValues, woodFabricationOf, woodFabricationValues, woodSchedulesOf,
  type EndKind, type PieceDesign, type PieceEnd, type PieceRevision, type WoodFabricationInput, type WoodScheduleKind,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.woodPieces: the pieces a shop cuts for wood framing. Lengths and
 * saw angles come from where each member stands and what it meets; wood,
 * hardware, nailing and designs from the sets that own them. It changes no
 * framing, and issuing a list records what the shop was given.
 */
export type WoodPiecesSpec = WoodFabricationInput & { readonly level?: string; readonly id?: string };
export interface WoodPieceEndInfo { readonly kind: EndKind; readonly to: string | null; /** Marked across the wide face, off square. */ readonly markDeg: number; /** The saw's tilt. */ readonly tiltDeg: number; readonly longSide: "left" | "right" | null; readonly words: string }
/** Inches throughout. */
export interface WoodPieceInfo {
  readonly mark: string; readonly role: string; readonly size: string; readonly plyOf: string | null; readonly count: number;
  /** The square-ended stick it is cut from, and its longest edge. */
  readonly cutFromIn: number; readonly longestIn: number;
  readonly ends: readonly [WoodPieceEndInfo, WoodPieceEndInfo];
  readonly seats: readonly { readonly on: string; readonly alongIn: number; readonly seatIn: number; readonly heelIn: number; readonly leftPlumbIn: number; readonly leftSquareIn: number }[];
  readonly backing: { readonly deg: readonly number[]; readonly dropIn: number } | null;
  readonly wood: string | null; readonly hardware: readonly string[]; readonly joints: readonly string[];
  /** Holes and notches for services, to the middle of each: along the member from the end that fromEnd names, before a slanted cut, and across its depth from the edge that fromEdge names (bottom, low, or a side of the plan). */
  readonly services: readonly { readonly set: string; readonly member: string; readonly service: string; readonly class: string; readonly hole: { readonly shape: "hole" | "notch" | "cut_through"; readonly fromEnd: string; readonly alongIn: number; readonly fromEdge: string; readonly upIn: number; readonly lengthIn: number; readonly heightIn: number; readonly diameterIn: number | null } | null }[];
  /** They aren't the ones issued. */
  readonly holesChanged: boolean;
  readonly design: PieceDesign; readonly designWhy: string; readonly revision: PieceRevision; readonly drawn: boolean;
  readonly members: readonly { readonly set: string; readonly key: string }[];
  readonly open: readonly string[];
}
export interface WoodPiecesInfo {
  readonly id: string; readonly complete: boolean; readonly stale: boolean; readonly issued: { readonly revision: string; readonly date: string } | null;
  readonly pieces: readonly WoodPieceInfo[];
  /** Issued marks the framing no longer has. */
  readonly gone: readonly { readonly mark: string; readonly count: number }[];
  readonly trusses: readonly { readonly mark: string; readonly count: number; readonly spanIn: number; readonly plies: number; readonly supplier: string | null }[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
}
export interface WoodSchedulesInfo {
  readonly rows: readonly { readonly kind: WoodScheduleKind; readonly set: string; readonly id: string; readonly quantity: number; readonly size: string; readonly source: string; readonly design: string; readonly revision: string }[];
  /** Kinds the model has nothing for. */
  readonly none: readonly WoodScheduleKind[];
}

const KEYS = knownOptionKeys<WoodPiecesSpec>({ framing: true, draw: true, level: true, id: true });
const ISSUE = knownOptionKeys<{ readonly revision: string; readonly date: string; readonly note?: string }>({ revision: true, date: true, note: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const inch = (mm: number) => Math.round((mm / 25.4) * 1000) / 1000;
const deg = (d: number) => Math.round(d * 100) / 100;
const framed = (el: BimElement | undefined): boolean => el !== undefined && (isWallFraming(el) || isFloorFraming(el) || isRoofFraming(el));
const endInfo = (e: PieceEnd, first: boolean): WoodPieceEndInfo => ({ kind: e.kind, to: e.to, markDeg: deg(e.faceDeg), tiltDeg: deg(e.tiltDeg), longSide: longSide(e, first), words: endWords(e, first) });

export const woodFabrication = {
  /** Name the framing whose pieces are cut, and which are drawn. With the id of a list, rewrites it and keeps what was issued. Returns its id. */
  woodPieces(ctx: ScriptContext, spec: WoodPiecesSpec): string {
    const call = "structural.woodPieces";
    assertKnownOptions(spec, KEYS, call);
    const { level, id: given, ...input } = spec;
    const encoded = woodFabricationValues(input);
    if ("refused" in encoded) return fail(call, encoded.refused);
    const elements = elementsOf(ctx);
    for (const s of input.framing) if (!framed(elements[s])) fail(call, `${s} is not a wood wall, floor or roof framing set.`);
    const had = given === undefined ? undefined : elements[given];
    if (had) {
      if (!isWoodFabrication(had)) fail(call, `${had.id} is not a wood piece list.`);
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const first = elements[input.framing[0] ?? ""];
    if (first?.kind !== "component" || first.placement?.kind !== "point") return fail(call, `${input.framing[0]} has no place on a level.`);
    if (level !== undefined && elements[level]?.kind !== "level") fail(call, `${level} is not a level.`);
    const id = given ?? ctx.id("wood-pieces");
    ctx.edit({
      type: "create_element", elementId: id, levelId: level ?? first.placement.levelId, kind: "component", category: WOOD_FABRICATION_CATEGORY, classId: WOOD_FABRICATION_CLASS,
      placement: { kind: "point", position: { x: first.placement.position.x - 2100, y: first.placement.position.y }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },
  /** Read a piece list: each mark with its cuts, wood, hardware, nailing, services, design and whether it is what was issued. */
  woodPiecesOf(ctx: ScriptContext, id: string): WoodPiecesInfo {
    const el = elementsOf(ctx)[id];
    const r = (el && woodFabricationOf(elementsOf(ctx), el, unitsOf(ctx))) ?? fail("structural.woodPiecesOf", `there is no wood piece list ${id}. Read components in the script's reads.`);
    const drawn = new Set(drawnPieces(r).map((p) => p.mark));
    return {
      id: r.id, complete: r.complete, stale: r.stale, issued: r.issued ? { revision: r.issued.revision, date: r.issued.date } : null,
      pieces: r.pieces.map((p) => ({
        mark: p.mark, role: p.role, size: p.size, plyOf: p.assembly, count: p.count, cutFromIn: inch(p.cuts.stickMm), longestIn: inch(p.cuts.longMm), ends: [endInfo(p.cuts.ends[0], true), endInfo(p.cuts.ends[1], false)] as const,
        seats: p.cuts.seats.map((s) => ({ on: s.on, alongIn: inch(s.atMm), seatIn: inch(s.seatMm), heelIn: inch(s.heelMm), leftPlumbIn: inch(s.overPlumbMm), leftSquareIn: inch(s.overSquareMm) })),
        backing: p.cuts.backing ? { deg: p.cuts.backing.deg.map(deg), dropIn: inch(p.cuts.backing.dropMm) } : null,
        wood: p.wood, hardware: p.hardware, joints: p.nailing, services: p.holes.map(({ place: h, ...x }) => ({ ...x, hole: h && { shape: h.shape, fromEnd: h.fromEnd, alongIn: inch(h.alongMm), fromEdge: h.fromEdge, upIn: inch(h.upMm), lengthIn: inch(h.lengthMm), heightIn: inch(h.heightMm), diameterIn: h.diameterMm === null ? null : inch(h.diameterMm) } })), holesChanged: p.holesChanged, design: p.design, designWhy: p.designWhy, revision: p.revision, drawn: drawn.has(p.mark), members: p.where, open: p.cuts.open,
      })),
      gone: r.gone, trusses: r.trusses.map((t) => ({ mark: t.mark, count: t.count, spanIn: inch(t.spanMm), plies: t.plies, supplier: t.supplier })),
      findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
    };
  },
  /** Record what the shop was given: every mark, its cuts and how many, as they are now. Refused while the list has errors. */
  issueWoodPieces(ctx: ScriptContext, id: string, as: { readonly revision: string; readonly date: string; readonly note?: string }): void {
    const call = "structural.issueWoodPieces";
    assertKnownOptions(as, ISSUE, call);
    const el = elementsOf(ctx)[id];
    const r = (el && woodFabricationOf(elementsOf(ctx), el, unitsOf(ctx))) ?? fail(call, `there is no wood piece list ${id}.`);
    const stop = r.findings.find((f) => f.severity === "error");
    if (stop) return fail(call, `it can't be issued yet. ${stop.message}`);
    const encoded = woodFabricationIssueValues(issueOf(r, as));
    if ("refused" in encoded) return fail(call, encoded.refused);
    ctx.edit({ type: "set_element_values", elementIds: [id], values: encoded.values });
  },
  /** One register for a piece list's framing: members, trusses, connections, anchors, shear walls, braced lines, diaphragms, sheathing, fire blocking and services, each with its design and revision. */
  woodSchedulesOf(ctx: ScriptContext, id: string): WoodSchedulesInfo {
    const el = elementsOf(ctx)[id];
    const r = (el && woodSchedulesOf(elementsOf(ctx), el, unitsOf(ctx))) ?? fail("structural.woodSchedulesOf", `there is no wood piece list ${id}. Read components in the script's reads.`);
    return { rows: r.rows, none: r.none };
  },
};
