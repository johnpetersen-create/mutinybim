// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, pointInPolygon, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { z } from "zod";
import type { UnderStairRegion } from "./enclosure";
import { liningAttachment, liningSpecification, readAttachment } from "./lining-attachment";
import { headroomUnder, undersideArea, type StairShape } from "./stair-shape";

/**
 * The space under a stair, by IRC 2021 R302.7: where it is enclosed and a door
 * or access panel opens into it, its walls, the stair's underside and any
 * soffits are covered on the enclosed side with 1/2 in. gypsum board. That is
 * a lining rule. It is not fireblocking (R302.11 item 3 still asks for the
 * blocks between the stringers), and a lining is not a fire-resistance rating.
 *
 * The walls round the space, their enclosed side and the doors into it are
 * read from the model. What lines each surface is stated.
 */
const FT = 304.8;
const source = z.string().trim().min(3).max(160);
const ident = z.string().trim().min(1).max(200);
export const UNDER_STAIR_SURFACES = ["walls", "underside", "soffits"] as const;
export type UnderStairSurface = (typeof UNDER_STAIR_SURFACES)[number];
const lining = z.strictObject({
  covers: z.array(z.enum(UNDER_STAIR_SURFACES)).min(1).max(3),
  material: z.enum(["gypsum_board", "other"]), text: z.string().trim().min(3).max(120).optional(), thicknessIn: z.number().positive().max(4),
  /** The face it is on: toward the space under the stair, or the other one. */
  side: z.enum(["enclosed", "outer"]),
  /** Only these walls. All of them when left out. */
  walls: z.array(ident).min(1).max(12).optional(),
  /** Its top, over the level's floor, where it stops short of the stair's underside. */
  topMm: z.number().min(0).max(40 * FT).optional(),
  /** Openings left in it: a grille, a cut-out, a hatch into the stringers. `closed` says how one is made good. */
  holes: z.array(z.strictObject({ at: z.enum(UNDER_STAIR_SURFACES), what: z.string().trim().min(3).max(80), widthMm: z.number().positive().max(20 * FT), heightMm: z.number().positive().max(20 * FT), closed: z.string().trim().min(3).max(120).optional() })).max(8).optional(),
  /** How it is put up, and the specification that says how it must be. */
  attachment: liningAttachment.optional(), specification: liningSpecification.optional(), source,
});
export const underStair = z.strictObject({
  kind: z.literal("under_stair"), stair: ident,
  /** open: nothing closes the space in. sealed: enclosed, with no door or panel into it. accessed: enclosed, with one. */
  space: z.enum(["open", "sealed", "accessed"]),
  /** The enclosed part in plan, where a wall divides the space or it stops short of the stair's ends. All of it when left out. */
  outline: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(3).max(24).optional(),
  /** Dropped or framed soffits inside the space, besides the stair's own underside. */
  soffits: z.boolean().optional(),
  linings: z.array(lining).max(6).optional(),
  /** A local amendment that asks for another thickness of gypsum board. */
  amended: z.strictObject({ text: z.string().trim().min(3).max(160), thicknessIn: z.number().positive().max(2), source }).optional(),
  source,
});
export type StatedUnderStair = z.infer<typeof underStair>;
const MODEL_CODE_IN = 0.5;
const IN = 25.4;
/** A 12.5 mm board is sold as 1/2 in. */
const DRAWN_MM = 0.3;
const areaText = (mm2: number): string => `${(mm2 / FT ** 2).toFixed(1)} sq ft (${(mm2 / 1e6).toFixed(2)} m²)`;

/** The board a wall's own layers put on one face, as the model has them. */
export interface DrawnFace { readonly gypsum: boolean; readonly thicknessMm: number; readonly name: string }
export interface FaceWall {
  readonly id: string; readonly start: Vec2; readonly end: Vec2; readonly thicknessMm: number; readonly heightMm: number;
  /** Its base and top over the stair's level, this far along it, where they aren't 0 and `heightMm`. */
  readonly spanAt?: (s: number) => { readonly baseMm: number; readonly topMm: number };
  /** Its outer layers, to the left and the right of its line. Absent where its layers aren't modeled or don't say. */
  readonly drawn?: { readonly left?: DrawnFace; readonly right?: DrawnFace };
  readonly openings: readonly { readonly id: string; readonly type?: string; readonly centerMm: number; readonly widthMm: number; readonly sillMm: number; readonly heightMm: number }[];
}
export interface UnderStairFace {
  readonly wall: string;
  /** Which way the covered face looks, in plan: toward the space under the stair. */
  readonly faces: "north" | "south" | "east" | "west";
  /** The part of the wall beside the space, on its enclosed face. */
  readonly a: Vec2;
  readonly b: Vec2;
  /** The highest the space is along it. */
  readonly heightMm: number;
  /** Less the openings in it. */
  readonly areaMm2: number;
  /** Doors and panels through it into the space. */
  readonly access: readonly string[];
  /** Its doors' and other openings' own area, which R302.7 doesn't line. */
  readonly openingAreaMm2: number;
  /** What the model's own layers put on this face. */
  readonly drawn?: DrawnFace;
  /** Its area over a height above the floor: what a board that stops there leaves bare. */
  readonly above: (zMm: number) => number;
}
/** An opening that starts higher than this over the floor is a window, not a way in. */
const ACCESS_SILL_MM = 2 * FT;
/** How far off a wall's face a stair may be drawn and the wall still close the space in: 6 in., for its finish and a gap. */
const LOOK_MM = 152.4;
/** Less headroom than this is the wedge at the foot of the stair, not a wall to line. */
const LEAST_MM = 50;

/** Each wall face that looks into the space under a stair, how much of it does, and what opens through it. */
export function underStairFaces(shape: StairShape, walls: readonly FaceWall[], size: string | null, within?: readonly Vec2[]): UnderStairFace[] {
  const head = (p: Vec2): number => (within && !pointInPolygon(p, within, 5) ? 0 : headroomUnder(shape, p, size) ?? 0);
  return walls.flatMap((w): UnderStairFace[] => {
    const len = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);
    if (len < 1) return [];
    const d = { x: (w.end.x - w.start.x) / len, y: (w.end.y - w.start.y) / len };
    return ([1, -1] as const).flatMap((side): UnderStairFace[] => {
      const n = { x: -d.y * side, y: d.x * side };
      const at = (s: number, off: number): Vec2 => ({ x: w.start.x + d.x * s + n.x * off, y: w.start.y + d.y * s + n.y * off });
      // A stair is often drawn a little off its wall: look in as far as that.
      const high = (s: number): number => Math.min(w.heightMm, Math.max(...[10, 60, LOOK_MM].map((off) => head(at(s, w.thicknessMm / 2 + off)))));
      const steps = Math.max(8, Math.ceil(len / 25));
      const ds = len / steps;
      let [first, last, area, tall, holes] = [Infinity, -Infinity, 0, 0, 0];
      const strips: { readonly h: number; readonly s: number }[] = [];
      /** The openings in one strip, between two heights. */
      const openIn = (s: number, z0: number, z1: number): number => w.openings.reduce((t, o) => (Math.abs(s - o.centerMm) < o.widthMm / 2 ? t + Math.max(0, Math.min(z1, o.sillMm + o.heightMm) - Math.max(z0, o.sillMm)) : t), 0);
      for (let i = 0; i < steps; i++) {
        const s = (i + 0.5) * ds;
        const h = high(s);
        if (h < LEAST_MM) continue;
        tall = Math.max(tall, h);
        first = Math.min(first, s - ds / 2);
        last = Math.max(last, s + ds / 2);
        const open = openIn(s, 0, h);
        area += Math.max(0, h - open) * ds;
        holes += Math.min(h, open) * ds;
        strips.push({ h, s });
      }
      if (last - first < 150) return [];
      const access = w.openings.filter((o) => o.sillMm < ACCESS_SILL_MM && high(o.centerMm) >= LEAST_MM).map((o) => o.id);
      const drawn = side === 1 ? w.drawn?.left : w.drawn?.right;
      return [{ wall: w.id, faces: Math.abs(n.x) > Math.abs(n.y) ? (n.x > 0 ? "east" : "west") : n.y > 0 ? "north" : "south", a: at(first, w.thicknessMm / 2), b: at(last, w.thicknessMm / 2), heightMm: tall, areaMm2: area, access, openingAreaMm2: holes, ...(drawn ? { drawn } : {}),
        above: (z) => strips.reduce((t, x) => t + (x.h > z ? Math.max(0, x.h - z - openIn(x.s, z, x.h)) * ds : 0), 0) }];
    });
  });
}

/** A piece of a surface nothing suitable covers. `areaMm2` is null where the model can't measure it. */
export interface BarePiece { readonly what: string; readonly areaMm2: number | null }
export interface UnderStairCover {
  readonly surface: UnderStairSurface; readonly areaMm2: number | null; readonly by: string | null; readonly problem: string | null;
  readonly bare: readonly BarePiece[];
  /** How the board is put up, as stated. R302.7 itself asks nothing of it. */
  readonly attachment: string;
}
export interface UnderStairRead {
  readonly stair: string;
  readonly applies: boolean;
  /** The space as the walls close it in: its gaps, and what opens into it. */
  readonly regions: readonly UnderStairRegion[];
  readonly doors: readonly { readonly id: string; readonly areaMm2: number }[];
  readonly faces: readonly UnderStairFace[];
  readonly requiredIn: number;
  readonly covers: readonly UnderStairCover[];
  readonly footprints: readonly (readonly Vec2[])[];
  readonly z: number;
}
/** A board's thickness as it is sold: in a sheet's units, or both when the reading doesn't know them. */
function thick(v: number, units?: UnitSystem): string {
  const metric = fineLengthText(v * 25.4, "metric"), sold = ({ 0.375: "3/8\"", 0.5: "1/2\"", 0.625: "5/8\"" })[v] ?? fineLengthText(v * 25.4);
  return units === "metric" ? metric : units ? sold : `${sold} (${metric})`;
}

/** What R302.7 asks of an enclosed, accessed space, surface by surface, against what is stated to line it, face by face. `soffits`: the ones the model draws in it. */
export function underStairCovers(said: StatedUnderStair, shape: StairShape, faces: readonly UnderStairFace[], size: string | null, within?: readonly Vec2[], soffits: readonly { readonly id: string; readonly areaMm2: number }[] = []): { readonly requiredIn: number; readonly covers: UnderStairCover[] } {
  const requiredIn = said.amended?.thicknessIn ?? MODEL_CODE_IN;
  const surfaces = UNDER_STAIR_SURFACES.filter((s) => s !== "soffits" || said.soffits === true || soffits.length > 0);
  type Lining = NonNullable<StatedUnderStair["linings"]>[number];
  const wrong = (l: Lining): string | null => (l.side !== "enclosed" ? "its lining is on the outer side, not the enclosed one" : l.material !== "gypsum_board" ? `it is lined with ${l.text ?? "another material"}, not gypsum board` : l.thicknessIn < requiredIn - 1e-6 ? `its gypsum board is ${thick(l.thicknessIn)} thick, under the ${thick(requiredIn)} asked for` : null);
  return {
    requiredIn,
    covers: surfaces.map((surface): UnderStairCover => {
      const areaMm2 = surface === "walls" ? faces.reduce((t, f) => t + f.areaMm2, 0) : surface === "underside" ? undersideArea(shape, size, within) : soffits.length ? soffits.reduce((t, c) => t + c.areaMm2, 0) : null;
      const on = (said.linings ?? []).filter((l) => l.covers.includes(surface));
      const good = on.filter((l) => wrong(l) === null);
      const problems: string[] = [];
      const bare: BarePiece[] = [];
      const used = new Set<Lining>();
      if (surface === "walls" && faces.length) {
        // Every face for itself: a board on three walls of four leaves the fourth bare.
        for (const f of faces) {
          const here = (l: Lining) => l.walls === undefined || l.walls.includes(f.wall);
          const l = good.filter(here).sort((a, b) => (b.topMm ?? Infinity) - (a.topMm ?? Infinity))[0];
          const word = `the ${f.faces} face of ${f.wall}`;
          if (!l) {
            const other = on.find(here);
            bare.push({ what: word, areaMm2: f.areaMm2 });
            if (other) problems.push(`${wrong(other) ?? ""}`);
            continue;
          }
          used.add(l);
          const left = l.topMm === undefined ? 0 : f.above(l.topMm);
          if (left > 100) bare.push({ what: `${word} over the board's top`, areaMm2: left });
          if (f.drawn && (!f.drawn.gypsum || f.drawn.thicknessMm < requiredIn * IN - DRAWN_MM)) problems.push(`the model's own layers put ${fineLengthText(f.drawn.thicknessMm)} (${fineLengthText(f.drawn.thicknessMm, "metric")}) of ${f.drawn.name} on ${word}`);
        }
        const strangers = [...new Set(on.flatMap((l) => l.walls ?? []))].filter((id) => !faces.some((f) => f.wall === id));
        if (strangers.length) problems.push(`a lining is stated on ${strangers.join(", ")}, which has no face in the space`);
      } else if (good[0]) used.add(good[0]);
      else { const l = on[0]; if (l) problems.push(wrong(l) ?? ""); bare.push({ what: surface === "underside" ? "the whole underside" : surface === "soffits" ? "the soffits" : "the walls", areaMm2 }); }
      for (const l of used) {
        for (const h of l.holes ?? []) if (h.at === surface && h.closed === undefined) bare.push({ what: `a hole in it, ${h.what}`, areaMm2: h.widthMm * h.heightMm });
      }
      // How each board is put up is its own question: one that is too thin still answers it.
      const put = on.map((l) => readAttachment(l.attachment, l.specification));
      problems.push(...put.flatMap((x) => x.problems));
      const told = [...new Set(problems)];
      const [first] = used;
      if (bare.length) told.push(on.length ? `bare: ${bare.map((b) => `${b.what}${b.areaMm2 === null ? "" : `, ${areaText(b.areaMm2)}`}`).join("; ")}` : "nothing is stated to cover it");
      const attachment = [...new Set(put.map((x) => x.text))].join("; ") || "-";
      if (told.length || !first) return { surface, areaMm2, by: null, problem: told.join("; ") || "nothing is stated to cover it", bare, attachment };
      return { surface, areaMm2, by: `${thick(first.thicknessIn)} gypsum board on the enclosed side (${first.source})`, problem: null, bare, attachment };
    }),
  };
}
export const boardText = (requiredIn: number, units?: UnitSystem): string => `${thick(requiredIn, units)} gypsum board`;
