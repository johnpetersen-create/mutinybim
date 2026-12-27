// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement } from "@permitzip/bim-kernel";
import { highestLevelOf, isWallBracing, WALL_BRACING_CATEGORY, WALL_BRACING_CLASS, wallBracingOf, wallBracingSets, wallBracingValues, type PanelConstruction, type WallBracingBasis, type WallBracingLine, type WallBracingStory } from "@permitzip/bim-pack-structural";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorkingIfAny } from "./working";

/**
 * structural.wallBracing / wallBracingOf / wallBracings: a house's prescriptive
 * wall bracing by IRC 2021 R602.10. The engineer names the lines and reads the
 * table lengths; the walls give the panels, spacing, ends and adjustment
 * factors, so moving a window or a wall changes the answer.
 */
export interface WallBracingSpec {
  readonly basis: WallBracingBasis;
  readonly stories: readonly WallBracingStory[];
  readonly lines: readonly WallBracingLine[];
  /** How panels are built, each named by a wall's `construction`. */
  readonly constructions?: readonly PanelConstruction[];
  /** Change this set; leave out to create one. */
  readonly id?: string;
}
export interface WallBracingLineInfo {
  readonly id: string; readonly level: string; readonly direction: "x" | "y" | "angled"; readonly length: Measure; readonly spacing: Measure | null;
  /** engineered: designed instead, by what the line's `designed` names. */ readonly status: "ok" | "short" | "not_worked_out" | "engineered"; readonly required: Measure | null; readonly governs: "wind" | "seismic" | "minimum" | null; readonly provided: Measure;
  readonly wind: Measure | null; readonly seismic: Measure | null;
  /** The adjustment factors used, as "what: factor". */
  readonly factors: { readonly wind: readonly string[]; readonly seismic: readonly string[] };
  readonly panels: readonly { readonly wall: string; readonly method: string; readonly length: Measure; readonly countsFor: Measure; readonly counted: boolean; readonly why: string | null;
    /** Methods of R602.10.6: the least length by Table R602.10.5. */
    readonly least: Measure | null;
    /** How it is built, item by item: what the code asks at least, what is there, and whether the model or the engineer says so. */
    readonly construction: readonly { readonly item: string; readonly need: string; readonly have: string | null; readonly from: "model" | "stated" | null; readonly status: "met" | "not_met" | "missing"; readonly clause: string }[];
    /** What is known, each kind apart. */
    readonly known: { readonly geometry: string; readonly detailing: string; readonly capacity: string; readonly byEngineer: readonly string[]; readonly notVerified: readonly string[] } }[];
}
export interface WallBracingInfo {
  readonly id: string;
  readonly codeOfRecord: { readonly ok: boolean; readonly text: string };
  readonly complete: boolean;
  readonly lines: readonly WallBracingLineInfo[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly line: string | null; readonly message: string; readonly ids: readonly string[] }[];
}

const SPEC = knownOptionKeys<WallBracingSpec>({ basis: true, stories: true, lines: true, constructions: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const mm = (v: number) => measure("length", Math.round(v * 10) / 10, "mm");
const feet = (v: number | null) => (v === null ? null : mm(v * 304.8));

function info(ctx: ScriptContext, el: BimElement): WallBracingInfo {
  const r = wallBracingOf(elementsOf(ctx), el, onWorkingIfAny(ctx, unitSystemOf)) ?? fail("structural.wallBracingOf", `${el.id} is not a wall bracing set.`);
  return {
    id: r.id, complete: r.complete, codeOfRecord: { ok: r.record.ok, text: r.record.ok ? `IRC ${r.record.record.edition} (${r.record.record.source})` : r.record.reason },
    lines: r.lines.map((l) => ({
      id: l.id, level: l.levelId, direction: l.dir, length: mm(l.to - l.from), spacing: l.spacingMm === null ? null : mm(l.spacingMm), status: l.status,
      required: feet(l.requiredFt), governs: l.governs, provided: mm(l.providedFt * 304.8), wind: feet(l.windFt), seismic: feet(l.seismicFt),
      factors: { wind: l.windFactors.map((f) => `${f.what}: ${Math.round(f.factor * 1000) / 1000}`), seismic: l.seismicFactors.map((f) => `${f.what}: ${Math.round(f.factor * 1000) / 1000}`) },
      panels: l.panels.map((p) => ({ wall: p.wallId, method: p.method, length: mm(p.lengthMm), countsFor: mm(p.creditMm), counted: p.counted, why: p.why, least: p.alternate?.leastIn ? mm(p.alternate.leastIn * 25.4) : null, construction: p.checks.map((c) => ({ item: c.what, need: c.need, have: c.have, from: c.from, status: c.status, clause: c.clause })), known: p.standing })),
    })),
    findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, line: f.line ?? null, message: f.message, ids: f.ids })),
  };
}

export const wallBracing = {
  /** State a house's braced wall lines and what their tables turn on. With the id of a set, rewrites it. Returns its id. */
  wallBracing(ctx: ScriptContext, spec: WallBracingSpec): string {
    const call = "structural.wallBracing";
    assertKnownOptions(spec, SPEC, call);
    const encoded = wallBracingValues(spec);
    if ("refused" in encoded) return fail(call, encoded.refused);
    const elements = elementsOf(ctx);
    const had = spec.id === undefined ? undefined : elements[spec.id];
    if (had) {
      if (!isWallBracing(had)) fail(call, `${had.id} is a ${had.kind}, not a wall bracing set.`);
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const walls = spec.lines.flatMap((l) => l.walls.map((w) => w.wall));
    const first = elements[walls[0] ?? ""];
    const levelId = highestLevelOf(elements, walls);
    if (first?.kind !== "wall" || !levelId) return fail(call, "its first line names no wall in the model. Read walls in the script's reads.");
    const id = spec.id ?? ctx.id("wall-bracing");
    ctx.edit({
      type: "create_element", elementId: id, levelId, kind: "component", category: WALL_BRACING_CATEGORY, classId: WALL_BRACING_CLASS,
      placement: { kind: "point", position: { x: first.start.x - 900, y: first.start.y - 900 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },
  /** Read a set: each line's length needed and provided, its factors and panels, and findings. */
  wallBracingOf(ctx: ScriptContext, id: string): WallBracingInfo {
    const el = elementsOf(ctx)[id];
    return el && isWallBracing(el) ? info(ctx, el) : fail("structural.wallBracingOf", `there is no wall bracing set ${id}. Read components in the script's reads.`);
  },
  /** Every wall bracing set in the model. */
  wallBracings(ctx: ScriptContext): WallBracingInfo[] { return wallBracingSets(elementsOf(ctx)).map((el) => info(ctx, el)); },
};
