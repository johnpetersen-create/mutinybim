// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, fineLengthText, levelOf, lengthText, querySurfaceElevation, querySurfaceProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { footingPlanOutline, footingTopMm } from "../bodies";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { readFootingSteps, toWorld } from "../footing-outline";
import { masonryWallOf } from "../masonry/masonry-wall-from-model";
import { masonryWallIndex } from "../masonry/masonry-wall-settings";
import { isWallFooting } from "../stem-walls";
import { framingSetsByWall } from "../wall-material";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { lateralSystemOf, LB_N } from "../lateral";
import { plateWasherFault } from "../wood-design/sole-plate";
import { concreteBodies, concreteUnder, footingDepthAt, seatedNear, toEdgeMm, type ConcreteBody } from "./concrete-under";
import { depthCheck, placeSillBolts, platePieces, shortWallBolts, type AnchorCriteria, type DepthCheck } from "./embedment";
import { isFoundationDepth, readFoundationDepthSettings, type FoundationDepthSettings, type FoundationGrade } from "./foundation-depth-settings";
import { checkFrostInsulation, type InsulationRead } from "./frost-insulation";
import { checkHoldDown, pathStatus, type HoldDownBase, type HoldDownForces, type HoldDownLink, type HoldDownSpec } from "./hold-down";
import { checkSillAnchor, type AnchorItem, type AnchorPlace } from "./sill-anchor";
import { drainageOf, type DrainageRead } from "./site-drainage";
import { checkSteppedLine, type SteppedLineRead } from "./stepped-foundation";
import { nearestGroundMm, SLOPE_REACH_MM, SLOPE_SEEN_MM, slopesAlong, type GroundPoint, type SlopeRead } from "./slopes";

/**
 * A foundation depth review read against its model: the cover over each
 * listed footing from the real ground, the depths it is held to, and the
 * bolts through each sill plate. Every view goes through here.
 */

type Elements = Readonly<Record<string, BimElement>>;
const IN = 25.4;
const IRC_RULE = "R403.1.4 footing depth and R403.1.6 sill anchorage";
const IRC_RULES = [{ family: "irc", edition: "2021", rule: IRC_RULE }] as const;
/** IRC 2021 R403.1.4: exterior footings, below undisturbed ground. */
const IRC_MIN_DEPTH_IN = 12;
/** IRC 2021 R403.1.6: bolt size, embedment, spacing, end distance and count for wood sills, before any seismic change. */
const IRC_SILL = { diameterIn: 0.5, embedIn: 7, spacingIn: 72, endMaxIn: 12, endDiameters: 7, perPiece: 2 } as const;

/** R403.1.6.1: earthquake changes to sill bolts. The plate washer of R602.11.1 is SDPWS's own, `PLATE_WASHER`. */
const IRC_SEISMIC = { spacingIn: 48, overStories: 2 } as const;
/** R403.1.4.1 exceptions: free-standing accessory buildings, by floor area and eave height. */
const ACCESSORY = { accessory_light_frame: { areaFt2: 600, eaveFt: 10 }, accessory_other: { areaFt2: 400, eaveFt: 10 } } as const;
/** A footing this near a listed one, on its level, is taken to be the same job. */
const NEARBY_MM = 20 * 304.8;

export const FOUNDATION_DEPTH_NOT_CHECKED = "Not checked: soil bearing, settlement, frost heave of adjoining work, whether a slope is stable or drained, a frost-protected design to ASCE 32, the strength of a wood plate bent across its grain (none is published), an eccentric hold-down's bending of its post, and any footing, wall or hold-down not listed.";

export interface FoundationDepthFinding { readonly code: string; readonly severity: "error" | "warning" | "info"; readonly message: string; readonly ids: readonly string[]; readonly at?: Vec2 }
export interface FootingDepthRead {
  readonly id: string; readonly mark: string; readonly place: "exterior" | "interior"; readonly bottomMm: number; readonly lowestGradeMm: number | null;
  /** From the lowest ground beside it down to its bottom. Its shallowest bottom, where it steps. */
  readonly coverMm: number | null;
  readonly at: Vec2 | null;
  /** The deepest ground beside it over its bottom there, so a slope along it can be read. */
  readonly mostCoverMm: number | null;
  /** The shortest way from its bottom edge out to the ground, any direction. */
  readonly nearestGroundMm: number | null;
  readonly frost: DepthCheck; readonly minimum: DepthCheck; readonly basis: string;
  readonly slope: FootingSlope;
}
/** Ground sloping steeper than 1 in 3 near a footing, against IRC 2021 R403.1.7. `worst`: the one with the least to spare. */
export interface FootingSlope { readonly status: "met" | "short" | "excepted" | "not_checked" | "not_applicable"; readonly worst: SlopeRead | null; readonly at: Vec2 | null; readonly seenMm: number | null; readonly why: string }
export interface SillBolt { readonly wallId: string; readonly plate: string; readonly at: Vec2; readonly plateBottomMm: number; readonly plateTopMm: number; /** The concrete it goes into, or null when none was found under it. */ readonly intoId: string | null; /** Its concrete, steel and plate checks, where a design is stated. */ readonly checks: readonly AnchorItem[]; /** Over all its checks. A bolt placed by a spacing rule alone is not checked. */ readonly strength: "met" | "over" | "not_checked" }
export interface SillPlateRead { readonly wallId: string; readonly plate: string; readonly lengthMm: number; readonly bolts: number; readonly widestGapMm: number; readonly why: string | null; /** Bolts in block walls are laid out and checked by the masonry design, whose words these are. */ readonly byMasonry?: { readonly id: string; readonly status: "ok" | "over" | "not_checked"; readonly why: string } }
/** One hold-down from the wall to the footing. `status`: "met" only with every link named and met. */
export interface HoldDownRead {
  readonly id: string; readonly wallId: string; readonly at: Vec2 | null; readonly plateBottomMm: number | null; readonly intoId: string | null; readonly footingId: string | null;
  readonly forces: HoldDownForces; readonly links: readonly HoldDownLink[]; readonly checks: readonly AnchorItem[]; readonly status: "met" | "over" | "not_checked";
}
export interface SteppedRead extends SteppedLineRead { readonly line: string; readonly sill: string; readonly cripple: string }
export interface FoundationDepthRead {
  readonly id: string; readonly settings: FoundationDepthSettings | null; readonly code: CodeRecordRead;
  readonly footings: readonly FootingDepthRead[]; readonly plates: readonly SillPlateRead[]; readonly bolts: readonly SillBolt[]; readonly criteria: AnchorCriteria | null;
  /** Where long plates are cut. */
  readonly joints: readonly { readonly wallId: string; readonly at: Vec2 }[];
  /** Footings nearby that nobody listed or left out. */
  readonly unreviewed: readonly string[];
  readonly holdDowns: readonly HoldDownRead[];
  readonly stepped: readonly SteppedRead[];
  /** Each null where the review states none. */
  readonly insulation: InsulationRead | null;
  readonly drainage: DrainageRead | null;
  readonly findings: readonly FoundationDepthFinding[];
  /** Everything listed was checked. Not a finding that it passed. */
  readonly complete: boolean;
  readonly dependsOn: readonly string[];
}

const boxOf = (o: readonly Vec2[]) => [Math.min(...o.map((p) => p.x)), Math.min(...o.map((p) => p.y)), Math.max(...o.map((p) => p.x)), Math.max(...o.map((p) => p.y))] as const;
const markOf = (el: BimElement): string => {
  const v = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  const mark = v?.mark ?? v?.["struct.wall_mark"];
  return typeof mark === "string" && mark ? mark : el.id;
};

type Ground = { readonly ok: true; readonly coverMm: number; readonly mostMm: number; readonly groundMm: number; readonly bottomMm: number; readonly at: Vec2 } | { readonly ok: false; readonly why: string };

/** The least cover all round a footing, over every surface given: exact between corners, not sampled. Where its bottom steps, the bottom there. */
function groundBeside(elements: Elements, f: BimElement & { readonly kind: "component" }, outline: readonly Vec2[], topMm: number, grade: FoundationGrade | undefined): Ground {
  if (!grade) return { ok: false, why: "No ground is given: name the ground surfaces or state its elevation." };
  if (!outline.length) return { ok: false, why: "The footing has no outline." };
  let worst: { cover: number; z: number; bottom: number; at: Vec2 } | null = null;
  let most = -Infinity;
  const take = (z: number, bottom: number, at: Vec2) => { most = Math.max(most, z - bottom); if (!worst || z - bottom < worst.cover - 1e-6) worst = { cover: z - bottom, z, bottom, at }; };
  // A footing given no thickness has no bottom. Its caller has said so.
  const steps = readFootingSteps(f.values), turn = f.placement?.kind === "point" ? f.placement.rotationDeg ?? 0 : 0;
  const corners = steps.kind === "ok" ? steps.steps.slice(1).flatMap((st) => st.outlines.flatMap((o) => o.map((p) => toWorld(p, f.position, turn)))) : [];
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length] ?? a, l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1e-3) continue;
    const d = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    const cuts = [0, l, ...corners.flatMap((c) => { const s = (c.x - a.x) * d.x + (c.y - a.y) * d.y; return s > 1 && s < l - 1 && Math.abs((c.y - a.y) * d.x - (c.x - a.x) * d.y) < 1 ? [s] : []; })].sort((x, y) => x - y);
    const at = (s: number) => ({ x: a.x + d.x * s, y: a.y + d.y * s });
    const spans = cuts.slice(1).flatMap((to, k) => { const from = cuts[k] ?? to; return to - from > 1e-3 ? [{ from, to, bottom: topMm - (footingDepthAt(elements, f, at((from + to) / 2)) ?? 0) }] : []; });
    if ("elevationIn" in grade) { for (const p of spans) take(grade.elevationIn * IN, p.bottom, at(p.from)); continue; }
    for (const id of grade.surfaces) {
      const surface = elements[id];
      if (!surface) return { ok: false, why: `The ground surface ${id} is not in the model.` };
      const pieces = querySurfaceProfile(elements, a, b, { elementId: surface.id });
      if (!pieces) return { ok: false, why: `${id} is not a ground surface that can be cut.` };
      if (pieces.some((p) => p.conflicting)) return { ok: false, why: `The ground surface ${id} disagrees with itself beside the footing.` };
      let to = 0;
      for (const p of pieces) {
        if (p.fromMm > to + 1) break;
        to = Math.max(to, p.toMm);
        const run = p.toMm - p.fromMm;
        const z = (s: number) => (run < 1e-9 ? p.fromElevationMm : p.fromElevationMm + ((p.toElevationMm - p.fromElevationMm) * (s - p.fromMm)) / run);
        for (const q of spans) { const [x, y] = [Math.max(q.from, p.fromMm), Math.min(q.to, p.toMm)]; if (x <= y) for (const e of [x, y]) take(z(e), q.bottom, at(e)); }
      }
      if (to < l - 1) return { ok: false, why: `The ground surface ${id} doesn't reach all round the footing.` };
    }
  }
  const w = worst as { cover: number; z: number; bottom: number; at: Vec2 } | null;
  return w ? { ok: true, coverMm: w.cover, mostMm: most, groundMm: w.z, bottomMm: w.bottom, at: w.at } : { ok: false, why: "No ground was found beside the footing." };
}

interface Outward { readonly slopes: readonly { readonly read: SlopeRead; readonly at: Vec2 }[]; readonly nearMm: number; readonly nearAt: Vec2 | null; readonly seenMm: number }
/** Each cut fans out from the side, so a slope at any angle to it is met within 11 degrees of square, and is then measured along its own fall line. */
const FAN = [0, 22.5, 45, 67.5, -22.5, -45, -67.5].map((d) => [Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180)] as const);
/** The plan direction the ground falls or rises fastest at a point, or null where its own plane can't be read there. */
function fallLine(elements: Elements, id: BimElement["id"], p: Vec2): { readonly dir: Vec2; readonly slope: number } | null {
  const H = 5, z = (x: number, y: number) => querySurfaceElevation(elements, x, y, { elementId: id, includeSlope: false })?.elevationMm ?? null;
  const [l, r, b, t] = [z(p.x - H, p.y), z(p.x + H, p.y), z(p.x, p.y - H), z(p.x, p.y + H)];
  if (l === null || r === null || b === null || t === null) return null;
  const g = { x: (r - l) / (2 * H), y: (t - b) / (2 * H) }, slope = Math.hypot(g.x, g.y);
  return slope < 1e-9 ? null : { dir: { x: g.x / slope, y: g.y / slope }, slope };
}
/** A cut 11 degrees off a slope reads it flatter by 2 percent. Anything this steep along a cut has its own fall line looked up. */
const NEAR_STEEP = 0.3;
/** The ground cut out from a footing's sides: from every corner, and at most 8 ft apart between. */
function groundOutward(elements: Elements, f: BimElement & { readonly kind: "component" }, outline: readonly Vec2[], topMm: number, surfaces: readonly string[]): Outward {
  const turn = outline.reduce((n, p, i) => { const q = outline[(i + 1) % outline.length] ?? p; return n + p.x * q.y - q.x * p.y; }, 0) >= 0 ? 1 : -1;
  const slopes: { read: SlopeRead; at: Vec2 }[] = [];
  let near = Infinity, nearAt: Vec2 | null = null, seen = Infinity;
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length] ?? a, l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1) continue;
    const d = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, out = { x: d.y * turn, y: -d.x * turn }, n = Math.max(1, Math.ceil(l / (8 * 304.8)));
    for (let k = 0; k <= n; k++) {
      const p = { x: a.x + (d.x * l * k) / n, y: a.y + (d.y * l * k) / n };
      const bottom = topMm - (footingDepthAt(elements, f, { x: p.x - out.x, y: p.y - out.y }) ?? 0);
      for (const id of surfaces) {
        const surface = elements[id];
        if (!surface) continue;
        const falls: Vec2[] = [];
        // Along a fall line the ground behind the face counts too: a footing may stand part way down a slope.
        const cut = (w: Vec2, square: boolean, behindMm: number) => {
          const pieces = querySurfaceProfile(elements, { x: p.x - w.x * behindMm, y: p.y - w.y * behindMm }, { x: p.x + w.x * SLOPE_REACH_MM, y: p.y + w.y * SLOPE_REACH_MM }, { elementId: surface.id }) ?? [];
          let line: GroundPoint[] = [];
          let to = -Infinity;
          for (const q of pieces) {
            const [from, end] = [q.fromMm - behindMm, q.toMm - behindMm];
            // A gap or a disagreement ends the reading past the face, and starts it again behind it.
            if (q.conflicting || (line.length && from > to + 1)) { if (end > 1 && line.length) break; line = []; if (q.conflicting) continue; }
            if (!line.length) { if (from > 1) break; line.push({ s: from, z: q.fromElevationMm }); }
            line.push({ s: end, z: q.toElevationMm });
            to = end;
          }
          to = Math.max(0, to);
          // How far the ground is seen: square out from the side only.
          if (square) seen = Math.min(seen, to);
          if (!behindMm) for (const [k, v] of line.slice(1).entries()) {
            const u = line[k], run = u ? v.s - u.s : 0;
            if (!u || run < 20 || Math.abs(v.z - u.z) < NEAR_STEEP * run) continue;
            const f = fallLine(elements, surface.id, { x: p.x + (w.x * (u.s + v.s)) / 2, y: p.y + (w.y * (u.s + v.s)) / 2 });
            if (!f) continue;
            // Along the ground's own fall, whichever way of it leads out from this side.
            const s = f.dir.x * out.x + f.dir.y * out.y, dir = s < 0 ? { x: -f.dir.x, y: -f.dir.y } : f.dir;
            if (Math.abs(s) > 1e-3 && !falls.some((o) => o.x * dir.x + o.y * dir.y > 0.99999)) falls.push(dir);
          }
          for (const read of slopesAlong(line, bottom, topMm)) slopes.push({ read, at: p });
          if (behindMm) return;
          const m = nearestGroundMm(line, bottom);
          if (m < near) { near = m; nearAt = p; }
        };
        for (const [c, t] of FAN) cut({ x: out.x * c + d.x * t, y: out.y * c + d.y * t }, t === 0, 0);
        for (const w of falls) cut(w, false, SLOPE_REACH_MM);
      }
    }
  }
  return { slopes, nearMm: near, nearAt, seenMm: seen };
}

const cache = new WeakMap<Elements, Map<string, FoundationDepthRead>>();
export function foundationDepthOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): FoundationDepthRead | null {
  if (!isFoundationDepth(el)) return null;
  const all = cache.get(elements) ?? new Map<string, FoundationDepthRead>();
  cache.set(elements, all);
  const key = `${el.id}|${units}`;
  let hit = all.get(key);
  if (!hit) all.set(key, (hit = build(elements, el, units)));
  return hit;
}

function build(elements: Elements, el: BimElement, units: UnitSystem): FoundationDepthRead {
  const { settings: s, problems } = readFoundationDepthSettings(el);
  const code = codeRecordFor(elements, "irc", IRC_RULE, IRC_RULES);
  const findings: FoundationDepthFinding[] = problems.map((p) => ({ code: "settings", severity: "error", message: `${p}. State the review again.`, ids: [el.id] }));
  const deps = new Set<string>([el.id, ...codeRecordIds(elements, "irc")]);
  const empty = { id: el.id, settings: s, code, footings: [], plates: [], bolts: [], criteria: null, joints: [], unreviewed: [], holdDowns: [], stepped: [], insulation: null, drainage: null, complete: false };
  if (!s) return { ...empty, findings: findings.length ? findings : [{ code: "settings", severity: "error", message: "This foundation depth review states nothing yet.", ids: [el.id] }], dependsOn: [...deps] };
  const add = (c: string, severity: FoundationDepthFinding["severity"], message: string, ids: readonly string[] = [el.id], at?: Vec2) => { findings.push({ code: c, severity, message, ids, ...(at ? { at } : {}) }); };
  const say = (mm: number) => lengthText(mm, units);
  const fine = (mm: number) => fineLengthText(mm, units);

  const frostMm = s.frost?.status === "confirmed" ? s.frost.depthIn * IN : null;
  const noFrost = s.frost ? "The frost depth given is for information only. Confirm it with the building official." : "No frost depth is stated.";
  if (!s.frost) add("no-frost", "warning", "No frost depth is stated, so none is checked. Get it from the building official.");
  else if (s.frost.status === "informational") add("frost-informational", "warning", `The frost depth of ${say(s.frost.depthIn * IN)} is for information only. It checks nothing until it is confirmed.`);
  if (!s.jurisdiction) add("no-jurisdiction", "warning", "No jurisdiction is stated. Frost depth and local changes to the code are set by it.");
  if (!s.geotechnical) add("no-geotechnical", "info", "No geotechnical report is stated. Its least bearing depth, if any, is not checked.");

  const minimumMm = s.minimum ? s.minimum.depthIn * IN : code.ok ? IRC_MIN_DEPTH_IN * IN : null;
  const minimumBasis = s.minimum ? s.minimum.source : "IRC 2021 R403.1.4";
  const noMinimum = code.ok ? "" : `No least depth is stated, and the code's isn't used: ${code.reason}`;
  if (minimumMm === null) add("no-minimum", "warning", noMinimum);

  const grades = [s.grade, ...s.footings.map((f) => f.grade)].filter((g): g is FoundationGrade => g !== undefined);
  for (const g of grades) if ("surfaces" in g) for (const id of g.surfaces) deps.add(id);
  if (grades.some((g) => "surfaces" in g && g.surfaces.length === 1)) add("one-surface", "info", "Depth is measured from one ground surface. Name the undisturbed ground too if the finished ground is higher.");

  const insulation = checkFrostInsulation(s.insulation), insulated = s.footings.some((f) => f.exception?.kind === "insulated_shallow");
  if (insulated && insulation.status !== "met") {
    const bad = insulation.items.filter((i) => i.status === "short"), waits = insulation.items.filter((i) => i.status === "not_checked");
    if (bad.length) add("insulation-short", "error", `The frost insulation doesn't meet IRC 2021 R403.3: ${bad.map((i) => i.label).join("; ")}.`);
    if (waits.length) add("insulation-open", "warning", `Frost insulation, not checked: ${waits.map((i) => i.label).join("; ")}.`);
  } else if (s.insulation && !insulated) add("insulation-unused", "info", "Frost insulation is stated and no footing is excepted for it.");

  const footings: FootingDepthRead[] = [];
  for (const f of s.footings) {
    deps.add(f.id);
    const footing = elements[f.id];
    const outline = footing && isWallFooting(footing) ? footingPlanOutline(footing) : null;
    const top = footing && outline ? footingTopMm(elements, footing) : null;
    if (footing?.kind !== "component" || !outline || top === null) { add("no-footing", "error", `${f.id} is ${footing ? "not a footing that can be measured" : "not in the model"}.`, [el.id, f.id]); continue; }
    if (footing.typeId) deps.add(footing.typeId);
    const mark = markOf(footing);
    const thick = footingDepthAt(elements, footing, outline[0] ?? footing.position);
    if (thick === null) { add("no-thickness", "error", `${mark} has no thickness, so its bottom isn't known.`, [f.id]); continue; }
    const grade = f.grade ?? s.grade;
    const ground = groundBeside(elements, footing, outline, top, grade);
    const coverMm = ground.ok ? ground.coverMm : null;
    const noCover = ground.ok ? "" : ground.why;
    const x = f.exception;
    let frost: DepthCheck = x ? { status: "excepted", requiredMm: frostMm, why: `${x.kind.replace(/_/g, " ")}: ${x.source}` } : depthCheck(coverMm, noCover, frostMm, noFrost, s.frost?.source ?? "");
    const cold = (f.beside ?? []).filter((b) => b.condition !== "heated");
    if (x?.kind === "insulated_shallow") {
      // Insulation changes the depth asked for. It doesn't do away with it.
      const asked = Math.max(x.depthIn ?? -1, insulation.depthIn ?? -1);
      if (asked < 0) add("insulated-depth", "warning", `${mark}: state exception.depthIn, the least depth its frost insulation design gives (IRC 2021 R403.3 or ASCE 32).`, [f.id]);
      frost = depthCheck(coverMm, noCover, asked < 0 ? null : asked * IN, "The least depth with this insulation isn't stated.", `insulated shallow: ${x.source}`);
      // Deep enough is half of it: the insulation has to be what was asked for, on a heated building.
      if (frost.status === "met" && (insulation.status !== "met" || cold.length)) frost = { ...frost, status: "not_checked", why: cold.length ? `An unheated space stands against it (${cold[0]?.space ?? ""}), which IRC 2021 R403.3 leaves out.` : "Deep enough, but its insulation isn't shown to be what the code asks for." };
    } else if (x?.kind === "accessory_light_frame" || x?.kind === "accessory_other") {
      const most = ACCESSORY[x.kind], over = x.areaFt2 === undefined || x.eaveFt === undefined ? "its area and eave height aren't stated" : x.areaFt2 > most.areaFt2 ? `it is ${x.areaFt2} ft2` : x.eaveFt > most.eaveFt ? `its eave is ${x.eaveFt} ft high` : null;
      if (over !== null) {
        add("accessory-limits", "warning", `${mark}: the frost exception for a free-standing accessory building stops at ${most.areaFt2} ft2 and a ${most.eaveFt} ft eave (IRC 2021 R403.1.4.1), and ${over}. Frost depth is checked instead.`, [f.id]);
        frost = depthCheck(coverMm, noCover, frostMm, noFrost, s.frost?.source ?? "");
      }
    } else if (x?.kind === "heated_space" && cold.length) {
      add("heated-beside-cold", "warning", `${mark}: a heated space is its reason to leave out frost depth, and ${cold[0]?.space ?? "a space"} beside it is ${cold[0]?.condition ?? "unheated"}. Frost depth is checked instead.`, [f.id]);
      frost = depthCheck(coverMm, noCover, frostMm, noFrost, s.frost?.source ?? "");
    }
    // Frost comes in from an unheated space beside it too, down from the ground there.
    if (frost.requiredMm !== null && frost.status === "met") for (const c of cold) {
      if (c.groundIn === undefined) { frost = { ...frost, status: "not_checked", why: `The ground in ${c.space}, which is ${c.condition}, isn't stated.` }; add("side-space", "warning", `${mark}: ${c.space} beside it is ${c.condition}. State beside.groundIn, the ground there: frost comes in from it too.`, [f.id]); continue; }
      const there = c.groundIn * IN - highestBottomMm(elements, footing, outline, top);
      if (frost.requiredMm !== null && there < frost.requiredMm - 0.05) { frost = { ...frost, status: "short", why: `${say(there)} below the ground in ${c.space}, which is ${c.condition} (${c.source}).` }; add("side-space", "error", `${mark} bears ${say(there)} below the ground in ${c.space}, which is ${c.condition}, and ${say(frost.requiredMm ?? 0)} is asked for (frost depth).`, [f.id]); }
    }
    const minimum: DepthCheck = f.place === "interior" ? { status: "not_applicable", requiredMm: null, why: "An interior footing: the least depth is for exterior ones." } : depthCheck(coverMm, noCover, minimumMm, noMinimum, minimumBasis);
    const at = ground.ok ? ground.at : null;
    if (!ground.ok) add("no-ground", "warning", `${mark}: ${ground.why}`, [f.id]);
    const asked = Math.max(...[frost, minimum].flatMap((c) => (c.status === "short" && c.requiredMm !== null && coverMm !== null && coverMm < c.requiredMm - 0.05 ? [c.requiredMm] : [])), -1);
    if (asked >= 0 && coverMm !== null) add(coverMm < 0 ? "above-ground" : "short", "error", coverMm < 0
      ? `${mark}: its bottom is ${say(-coverMm)} above the lowest ground beside it.`
      : `${mark} bears ${say(coverMm)} below the lowest ground beside it, and ${say(asked)} is asked for (${frost.status === "short" && frost.requiredMm === asked ? "frost depth" : "least depth"}).`, [f.id], at ?? undefined);

    // Out from its sides: slopes, and frost coming in under the ground beside it.
    const surfaces = grade && "surfaces" in grade && ground.ok ? grade.surfaces : [];
    const out = surfaces.length ? groundOutward(elements, footing, outline, top, surfaces) : null;
    const sideMm = out && Number.isFinite(out.nearMm) ? out.nearMm : null;
    if (sideMm !== null && frost.status === "met" && frost.requiredMm !== null && sideMm < frost.requiredMm - 1) add("side-frost", "warning", `${mark} is deep enough straight down, but the ground comes within ${say(sideMm)} of its bottom from the side, nearer than the ${say(frost.requiredMm)} frost depth.`, [f.id], out?.nearAt ?? undefined);
    const spare = (r: SlopeRead) => r.distanceMm - r.requiredMm;
    // Rising ground is measured to the building's face (R403.1.7.1), so it is the outside footings' to answer.
    const mine = out?.slopes.filter((q) => f.place === "exterior" || q.read.kind === "descending") ?? [];
    // One that runs off the ground given may be high enough to ask for the most the code can, 40 ft or 15 ft.
    const endless = mine.some((q) => q.read.open && q.read.distanceMm < (q.read.kind === "descending" ? 40 : 15) * 304.8);
    const worst = mine.reduce<(typeof mine)[number] | null>((m, q) => (!m || spare(q.read) < spare(m.read) ? q : m), null) ?? null;
    const none = { worst: null, at: null, seenMm: out?.seenMm ?? null };
    let slope: FootingSlope;
    if (!out) slope = { ...none, status: "not_checked", why: grade && "elevationIn" in grade ? "The ground is one stated elevation, so a slope beyond it isn't seen." : "The ground isn't known." };
    else if (worst) {
      const r = worst.read, ok = spare(r) >= -1, alt = f.slopeAlternate, words = `${r.kind === "descending" ? "ground falling" : "ground rising"} ${say(r.heightMm)}${r.open ? " or more" : ""}, ${say(r.distanceMm)} from its face where ${say(r.requiredMm)} is asked for`;
      // A stated distance is held to. Words alone record what the official accepted.
      const altMm = typeof alt === "object" ? alt.setbackIn * IN : null, accepted = alt !== undefined && (altMm === null || r.distanceMm >= altMm - 1);
      const said = typeof alt === "object" ? `${say(alt.setbackIn * IN)} by ${alt.report}, accepted by ${alt.approval}` : alt ?? "";
      slope = { worst: r, at: worst.at, seenMm: out.seenMm, status: ok ? (r.open || endless ? "not_checked" : "met") : accepted ? "excepted" : "short", why: ok || alt === undefined ? words : accepted ? `${words}. Accepted instead: ${said}` : `${words}, and it is nearer than the ${said}` };
      if (slope.status === "short") add("slope-setback", "error", `${mark}: ${words} (IRC 2021 R403.1.7).`, [f.id], worst.at);
      else if (slope.status === "not_checked") add("slope-open", "warning", `${mark}: a slope beside it runs off the end of the ground given, so its height isn't known.`, [f.id], worst.at);
    } else slope = { ...none, status: out.seenMm >= SLOPE_SEEN_MM ? "met" : "not_checked", why: out.seenMm >= SLOPE_SEEN_MM ? "No ground steeper than 1 in 3 near it." : `No ground steeper than 1 in 3 in the ${say(out.seenMm)} the surface covers.` };
    footings.push({ id: f.id, mark, place: f.place, bottomMm: ground.ok ? ground.bottomMm : top - thick, lowestGradeMm: ground.ok ? ground.groundMm : null, coverMm, at, mostCoverMm: ground.ok ? ground.mostMm : null, nearestGroundMm: sideMm, frost, minimum, basis: noCover, slope });
  }
  if (footings.some((f) => f.slope.worst)) add("slope-stability", "info", s.slopeStability ? `Whether the slope is stable isn't checked here. The report says: ${s.slopeStability.conclusion} (${s.slopeStability.source}).` : "Whether the slope near these footings is stable isn't checked here, and no report on it is stated. That is a geotechnical question.", footings.filter((f) => f.slope.worst).map((f) => f.id));
  const unseen = footings.filter((f) => f.slope.status === "not_checked" && f.slope.worst === null && f.slope.seenMm !== null);
  if (unseen.length) add("slope-extent", "info", `The ground stops ${say(Math.min(...unseen.map((f) => f.slope.seenMm ?? 0)))} from a footing. A slope past that, up to 40 ft out, isn't seen.`, unseen.map((f) => f.id));

  // Any other footing close by on the same level.
  const known = new Set([...s.footings.map((f) => f.id), ...(s.leftOut ?? []).map((f) => f.id)]);
  const boxes = s.footings.flatMap((f) => { const e = elements[f.id], o = e && isWallFooting(e) ? footingPlanOutline(e) : null; return e && o?.length ? [{ level: levelOf(elements, e)?.id, o: boxOf(o) }] : []; });
  const unreviewed = elementsOfKind(elements, "component").filter((e) => !known.has(e.id) && isWallFooting(e)).filter((e) => {
    const o = footingPlanOutline(e), level = levelOf(elements, e)?.id;
    if (!o?.length) return false;
    const b = boxOf(o);
    return boxes.some((q) => q.level === level && b[0] - q.o[2] < NEARBY_MM && q.o[0] - b[2] < NEARBY_MM && b[1] - q.o[3] < NEARBY_MM && q.o[1] - b[3] < NEARBY_MM);
  }).map((e) => e.id);
  if (unreviewed.length) add("unreviewed", "warning", `${unreviewed.length} footing${unreviewed.length === 1 ? "" : "s"} within 20 ft ${unreviewed.length === 1 ? "is" : "are"} not reviewed: ${unreviewed.slice(0, 4).map((x) => markOf(elements[x] ?? el)).join(", ")}${unreviewed.length > 4 ? " and more" : ""}. List them, or leave them out with a reason.`, unreviewed);

  const spots = new Map((s.holdDowns ?? []).map((h) => [h.id, holdDownSpot(elements, h, deps)] as const));
  const anchors = s.anchors ? sillAnchors(elements, s.anchors, spots, code, deps, add, fine) : { plates: [], bolts: [], criteria: null, joints: [], open: false };
  const holdDowns = (s.holdDowns ?? []).map((h) => holdDownOf(elements, h, spots.get(h.id) ?? "it has no place", [...anchors.bolts.map((b) => b.at), ...[...spots].flatMap(([id, o]) => (id !== h.id && typeof o === "object" ? [o.at] : []))], s.anchors?.monolithic !== undefined, deps, units));
  for (const h of holdDowns) {
    if (h.status === "met") continue;
    const over = h.links.filter((l) => l.status === "over"), waits = h.links.filter((l) => l.status === "not_checked"), ids = [h.wallId, ...(h.footingId ? [h.footingId] : [])];
    if (over.length) add("hold-down-over", "error", `Hold-down ${h.id}: ${over.map((l) => `${l.label.toLowerCase()} doesn't pass${l.ratio === null ? "" : `, ${l.ratio.toFixed(2)} of its strength`}`).join("; ")}.`, ids, h.at ?? undefined);
    if (waits.length) add("hold-down-open", "warning", `Hold-down ${h.id} isn't resolved. Not checked: ${waits.map((l) => l.label.toLowerCase()).join("; ")}.`, ids, h.at ?? undefined);
  }
  const stepped = (s.stepped ?? []).map((l): SteppedRead => {
    const [sill, cripple] = [l.sill, l.cripple].map((w) => { deps.add(w); return plateLineOf(elements, w, deps); });
    const head = { line: l.line, sill: l.sill, cripple: l.cripple };
    if (typeof sill === "string" || typeof cripple === "string" || !sill || !cripple) return { ...head, status: "not_checked", variesMm: 0, items: [], why: typeof sill === "string" ? sill : typeof cripple === "string" ? cripple : "" };
    const heights = [sill, cripple].map((w) => l.floorIn * IN - w.plateBottomMm);
    // The step is at the end of the bolted sill that is nearer the cripple wall.
    const mid = cripple.toPlan((cripple.u0 + cripple.u1) / 2), far = (u: number) => { const p = sill.toPlan(u); return Math.hypot(p.x - mid.x, p.y - mid.y); };
    const stepU = far(sill.u0) < far(sill.u1) ? sill.u0 : sill.u1, step = sill.toPlan(stepU), mine = anchors.bolts.filter((b) => b.wallId === l.sill);
    const q = s.anchors?.seismic?.category;
    return { ...head, ...checkSteppedLine({
      leastHeightMm: Math.min(...heights), mostHeightMm: Math.max(...heights), seismicApplies: q === undefined || q === "E" ? null : ["D0", "D1", "D2"].includes(q),
      sillLengthMm: sill.u1 - sill.u0, boltsFromStepMm: mine.length ? mine.map((b) => Math.hypot(b.at.x - step.x, b.at.y - step.y)) : null, lapFt: l.lapFt, crippleBracing: l.crippleBracing,
    }, say) };
  });
  for (const l of stepped) {
    const bad = l.items.filter((i) => i.status === "short"), waits = l.items.filter((i) => i.status === "not_checked");
    if (bad.length) add("stepped-short", "error", `Wall line ${l.line} on its stepped foundation: ${bad.map((i) => `${i.label.toLowerCase()} (${i.why})`).join("; ")}`, [l.sill, l.cripple]);
    if (waits.length || l.status === "not_checked") add("stepped-open", "warning", `Wall line ${l.line} on its stepped foundation, not checked: ${waits.length ? waits.map((i) => i.label.toLowerCase()).join("; ") : l.why}`, [l.sill, l.cripple]);
  }
  const drainage = s.drainage ? drainageOf(elements, s.drainage, s.footings.filter((f) => f.place === "exterior").map((f) => f.id), deps) : null;
  if (!drainage) add("no-drainage-point", "info", "No street gutter or drainage inlet is stated, so the foundation's height over it isn't checked (IRC 2021 R403.1.7.3, graded sites).");
  else if (drainage.status === "short") for (const r of drainage.rows) { if (r.topMm !== null && r.topMm < r.neededMm - 0.5) add("foundation-low", "error", `The foundation on ${markOf(elements[r.footingId] ?? el)} tops out ${say(r.neededMm - r.topMm)} lower than IRC 2021 R403.1.7.3 asks for over the ${s.drainage?.to.replace("_", " ") ?? "gutter"}.`, [r.footingId]); }
  else if (drainage.status === "not_checked") add("drainage-open", "warning", `The foundation's height over the ${s.drainage?.to.replace("_", " ") ?? "gutter"} isn't checked: ${drainage.why}`);
  return {
    id: el.id, settings: s, code, footings, plates: anchors.plates, bolts: anchors.bolts, criteria: anchors.criteria, joints: anchors.joints, unreviewed, holdDowns, stepped, insulation: s.insulation || insulated ? insulation : null, drainage, findings,
    complete: !problems.length && footings.length === s.footings.length && footings.every((f) => f.frost.status !== "not_checked" && f.minimum.status !== "not_checked") && !unreviewed.length && !anchors.open
      && holdDowns.every((h) => h.links.length > 0 && h.links.every((l) => l.status !== "not_checked")) && stepped.every((l) => l.status !== "not_checked" && l.items.every((i) => i.status !== "not_checked")) && drainage?.status !== "not_checked",
    dependsOn: [...deps],
  };
}

/** The highest any part of a footing's bottom stands. */
function highestBottomMm(elements: Elements, f: BimElement & { readonly kind: "component" }, outline: readonly Vec2[], topMm: number): number {
  const steps = readFootingSteps(f.values);
  return topMm - Math.min(...(steps.kind === "ok" ? steps.steps.map((t) => t.thicknessMm) : [footingDepthAt(elements, f, outline[0] ?? f.position) ?? 0]));
}

interface PlateLine { readonly wall: BimElement & { readonly kind: "wall" }; readonly d: Vec2; readonly across: Vec2; readonly u0: number; readonly u1: number; readonly plateBottomMm: number; readonly toPlan: (u: number) => Vec2 }
/** A framed wall's bottom plates taken end to end, or why it has none. */
function plateLineOf(elements: Elements, wallId: string, deps: Set<string>): PlateLine | string {
  deps.add(wallId);
  const wall = elements[wallId], set = framingSetsByWall(elements).get(wallId)?.[0], read = set ? wallFramingOf(elements, set) : null;
  const plates = read?.members.filter((m) => m.role === "bottom_plate") ?? [];
  if (wall?.kind !== "wall" || !read || !set || !plates.length) return `${wallId} is ${wall?.kind === "wall" ? "not framed, so it has no plate" : "not a wall in the model"}.`;
  for (const id of [set.id, ...read.dependsOn]) deps.add(id);
  const l = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y) || 1, d = { x: (wall.end.x - wall.start.x) / l, y: (wall.end.y - wall.start.y) / l }, across = { x: -d.y, y: d.x };
  const lowest = Math.min(...plates.map((m) => m.z0)), low = plates.filter((m) => m.z0 < lowest + 1), first = low[0];
  const v = first ? (first.v0 + first.v1) / 2 : 0;
  return {
    wall, d, across, u0: Math.min(...low.map((m) => m.u0)), u1: Math.max(...low.map((m) => m.u1)), plateBottomMm: (levelOf(elements, wall)?.elevationMm ?? 0) + (first?.zBottom ?? 0),
    toPlan: (u) => ({ x: wall.start.x + d.x * u + across.x * v, y: wall.start.y + d.y * u + across.y * v }),
  };
}

interface HoldDownSpot { readonly wallId: string; readonly u: number; readonly at: Vec2; readonly line: PlateLine }
function holdDownSpot(elements: Elements, h: HoldDownSpec, deps: Set<string>): HoldDownSpot | string {
  const line = plateLineOf(elements, h.wall, deps);
  if (typeof line === "string") return line;
  if (h.offsetIn * IN > line.u1 - line.u0) return `Its offset runs past the other end of ${h.wall}.`;
  const u = h.end === "start" ? line.u0 + h.offsetIn * IN : line.u1 - h.offsetIn * IN;
  return { wallId: h.wall, u, at: line.toPlan(u), line };
}

/**
 * The nearest other anchor each way along a row, inches. One off the row, round
 * a corner say, counts at its true distance when it is near enough to share the
 * concrete, and on both sides when it is more beside the row than along it.
 */
function besideIn(at: Vec2, d: Vec2, others: readonly Vec2[], embedIn: number, diameterIn: number): readonly [number, number] {
  // Breakout reaches 1.5 embedments from each. Bond reaches 10 da sqrt(tau / 1100), under 22 da at the greatest bond taken here.
  const reach = Math.max(3 * embedIn, 44 * diameterIn);
  let left = Infinity, right = Infinity;
  for (const o of others) {
    const v = { x: (o.x - at.x) / IN, y: (o.y - at.y) / IN }, along = v.x * d.x + v.y * d.y, off = Math.abs(v.x * d.y - v.y * d.x), far = Math.hypot(along, off);
    if (off > 1 && far > reach) continue;
    if (along <= 0 || off > along) left = Math.min(left, far);
    if (along >= 0 || off > -along) right = Math.min(right, far);
  }
  return [left, right];
}

/** The concrete round an anchor at a point: out to each face and each end of what the plate sits on. */
function concreteRound(bodies: readonly ConcreteBody[], at: Vec2, plateBottomMm: number, d: Vec2, across: Vec2, deps: Set<string>): Pick<AnchorPlace, "faceNearIn" | "faceFarIn" | "endLeftIn" | "endRightIn"> {
  const seat = seatedNear(bodies, at, plateBottomMm, 3000).filter((o) => !o.masonry);
  for (const o of seat) deps.add(o.id);
  const reach = (x: number, y: number) => toEdgeMm(seat, at, { x, y }, 1800) / IN, sides = [reach(across.x, across.y), reach(-across.x, -across.y)];
  return { faceNearIn: Math.min(...sides), faceFarIn: Math.max(...sides), endLeftIn: reach(-d.x, -d.y), endRightIn: reach(d.x, d.y) };
}

/** Tension and the load the other way at a segment's end, from the lateral system that carries it, at the level it is stated at. */
function lateralForce(elements: Elements, from: NonNullable<HoldDownSpec["lateral"]>, at: Vec2, deps: Set<string>, units: UnitSystem): { readonly level: "strength" | "service"; readonly tensionLb: number; readonly compressionLb: number; readonly words: string } | string {
  deps.add(from.system);
  const el = elements[from.system], read = el ? lateralSystemOf(elements, el, units) : null;
  if (!read) return `${from.system} is not a lateral system in the model.`;
  for (const id of read.dependsOn) deps.add(id);
  if (!read.settings.basis) return `${from.system} doesn't say whether its forces are factored or service ones.`;
  // Its other links may be too weak and its forces still right. A force that is lost on the way down is not.
  if (!read.codeOfRecord.ok || read.findings.some((f) => f.severity === "error" && f.code !== "over-capacity")) return `${from.system} has errors of its own, so its forces aren't taken. Settle them first.`;
  const near = read.chords.filter((c) => c.from.startsWith(`${from.segment}:`) && c.to.kind === "foundation" && Math.hypot(c.at.x - at.x, c.at.y - at.y) <= 24 * IN);
  if (!near.length) return `No chord of ${from.segment} comes down to a footing within 2 ft of it.`;
  return { level: read.settings.basis.basis === "strength" ? "strength" : "service", tensionLb: Math.max(...near.map((c) => c.tension)) / LB_N, compressionLb: Math.max(...near.map((c) => c.compression)) / LB_N, words: `${from.segment} in ${from.system}` };
}

function holdDownOf(elements: Elements, h: HoldDownSpec, spot: HoldDownSpot | string, others: readonly Vec2[], through: boolean, deps: Set<string>, units: UnitSystem): HoldDownRead {
  const at = typeof spot === "string" ? null : spot.at, lateral = h.lateral && at ? lateralForce(elements, h.lateral, at, deps, units) : null;
  const most = (level: "strength" | "service", stated: number | undefined) => { const read = lateral && typeof lateral === "object" && lateral.level === level ? lateral.tensionLb : undefined; return read === undefined ? stated ?? null : Math.max(read, stated ?? 0); };
  // A force that was to be read and can't be is unknown, whatever else is typed.
  const lost = typeof lateral === "string";
  const forces: HoldDownForces = {
    strengthLb: lost ? null : most("strength", h.strength?.tensionLb), serviceLb: lost ? null : most("service", h.service?.tensionLb),
    compressionLb: h.service?.compressionLb ?? (lateral && typeof lateral === "object" && lateral.level === "service" ? lateral.compressionLb : null),
    from: lost ? lateral : lateral ? `the greater of ${lateral.words} and any stated` : h.strength?.source ?? h.service?.source ?? "none stated",
  };
  const embedMm = (h.anchor?.embedIn ?? 0) * IN, bodies = concreteBodies(elements);
  let base: HoldDownBase = { kind: "none", why: typeof spot === "string" ? spot : "" }, intoId: string | null = null, footingId: string | null = null, plateBottomMm: number | null = null;
  if (typeof spot === "object") {
    const { line } = spot;
    plateBottomMm = line.plateBottomMm;
    const under = concreteUnder(bodies, spot.at, line.plateBottomMm, embedMm, through);
    const [left, right] = besideIn(spot.at, line.d, others, h.anchor?.embedIn ?? 0, h.anchor?.diameterIn ?? 0);
    if (under) { deps.add(under.id); intoId = under.id; }
    if (!under) base = { kind: "none", why: "There is no concrete or block right under it." };
    else if (under.masonry) base = { kind: "masonry", spacingLeftIn: left, spacingRightIn: right };
    else if (!under.deep) base = { kind: "none", why: `The concrete under it is ${lengthText(under.depthMm, units)} deep, less than its embedment.` };
    else base = { kind: "concrete", place: { diameterIn: h.anchor?.diameterIn ?? 0, embedIn: h.anchor?.embedIn ?? 0, ...concreteRound(bodies, spot.at, line.plateBottomMm, line.d, line.across, deps), spacingLeftIn: left, spacingRightIn: right, depthIn: under.depthMm / IN, shareFt: 0, plateThicknessIn: 0, plateWidthIn: 0, plateEndIn: Infinity, plateSideIn: Infinity } };
    footingId = bodies.filter((b) => b.kind === "footing" && b.has(spot.at) && b.topAt(spot.at) <= line.plateBottomMm + 1).sort((a, b) => b.topAt(spot.at) - a.topAt(spot.at))[0]?.id ?? null;
    if (footingId) deps.add(footingId);
  }
  const { links, checks } = checkHoldDown(h, forces, base);
  return { id: h.id, wallId: h.wall, at, plateBottomMm, intoId, footingId, forces, links, checks, status: pathStatus(links) };
}

function sillAnchors(
  elements: Elements, a: NonNullable<FoundationDepthSettings["anchors"]>, spots: ReadonlyMap<string, HoldDownSpot | string>, code: CodeRecordRead, deps: Set<string>,
  add: (c: string, severity: FoundationDepthFinding["severity"], message: string, ids?: readonly string[], at?: Vec2) => void, fine: (mm: number) => string,
): { readonly plates: SillPlateRead[]; readonly bolts: SillBolt[]; readonly criteria: AnchorCriteria | null; readonly joints: { readonly wallId: string; readonly at: Vec2 }[]; readonly open: boolean } {
  const none = { plates: [], bolts: [], criteria: null, joints: [], open: true };
  let criteria: AnchorCriteria;
  if (a.rule === "irc") {
    if (!code.ok) { add("anchor-code", "warning", `Sill bolts are not laid out by the IRC: ${code.reason}`); return none; }
    if (a.diameterIn < IRC_SILL.diameterIn || a.embedIn < IRC_SILL.embedIn) { add("anchor-size", "error", `The bolts are ${fine(a.diameterIn * IN)} with ${fine(a.embedIn * IN)} embedment. IRC 2021 R403.1.6 asks for at least ${fine(IRC_SILL.diameterIn * IN)} and ${fine(IRC_SILL.embedIn * IN)}.`); return none; }
    criteria = { diameterIn: a.diameterIn, embedIn: a.embedIn, spacingIn: IRC_SILL.spacingIn, endMinIn: IRC_SILL.endDiameters * a.diameterIn, endMaxIn: IRC_SILL.endMaxIn, perPiece: IRC_SILL.perPiece, source: "IRC 2021 R403.1.6" };
  } else criteria = { ...a.rule, diameterIn: a.diameterIn, embedIn: a.embedIn };

  let open = false;
  const useOf = (wallId: string) => a.uses?.find((u) => u.walls.includes(wallId));
  const q = a.seismic, quake = q !== undefined && (["D0", "D1", "D2"].includes(q.category) || (q.category === "C" && q.townhouse));
  if (a.rule === "irc") {
    if (!q) { open = true; add("no-seismic-category", "warning", "No seismic design category is stated, so the bolt spacing and plate washers of IRC 2021 R403.1.6.1 aren't checked."); }
    else if (q.category === "E") { open = true; add("seismic-e", "error", "Seismic Design Category E is outside the IRC's bolt rules. State a designed rule instead."); }
    if (quake && q.stories > IRC_SEISMIC.overStories) criteria = { ...criteria, spacingIn: Math.min(criteria.spacingIn, IRC_SEISMIC.spacingIn), source: `${criteria.source} and R403.1.6.1` };
    if (quake) {
      // Only a braced wall line needs them: R403.1.6.1 lets cut washers stand where a line has no braced panel.
      const wrong = a.walls.some((w) => { const use = useOf(w)?.use; return use === undefined || use === "interior_braced"; }) ? plateWasherFault(a.washer, a.diameterIn) : null;
      if (wrong) { open = true; add("plate-washer", "error", `IRC 2021 R602.11.1 asks for plate washers at least 0.229 in by 3 in by 3 in here, and ${wrong}.`); }
    }
  }
  if (a.design && !a.design.seismic && q && !["A", "B"].includes(q.category)) { open = true; add("design-no-seismic", "warning", `Seismic Design Category ${q.category} is stated, and the bolt design doesn't say whether its loads are from an earthquake (ACI 318-19 17.10). State design.seismic.`); }
  if (a.design && !a.loads?.length) { open = true; add("no-anchor-loads", "warning", "A bolt design is stated with no loads. State the uplift and shear on each wall's plate, factored and service."); }

  const sets = framingSetsByWall(elements), masonry = masonryWallIndex(elements), bodies = concreteBodies(elements);
  // A block wall names the framed wall it carries and lays its own bolts.
  const blockUnder = new Map<string, BimElement>();
  for (const els of masonry.values()) for (const e of els) { const m = masonryWallOf(elements, e), above = m?.settings.layout?.aboveId; if (above) blockUnder.set(above, e); }
  const plates: SillPlateRead[] = [];
  const bolts: SillBolt[] = [];
  const joints: { wallId: string; at: Vec2 }[] = [];
  // Checked once every wall's bolts stand, so one round a corner counts.
  const later: { readonly index: number; readonly check: (others: readonly Vec2[]) => readonly AnchorItem[] }[] = [];
  for (const wallId of new Set(a.walls)) {
    deps.add(wallId);
    const wall = elements[wallId];
    const block = blockUnder.get(wallId), m = block ? masonryWallOf(elements, block) : null;
    if (block && m) {
      deps.add(block.id);
      for (const d of m.dependsOn) deps.add(d);
      const laid = m.bars.filter((b) => b.role === "anchor").length, row = m.design.find((r) => r.target === "Anchor bolts");
      const status = !laid ? "not_checked" : row?.status ?? "not_checked", why = !laid ? "The block wall under it has no anchor bolts." : row?.why ?? "Their strength isn't worked out in the block wall's design.";
      if (status !== "ok") { open = true; add("masonry-bolts", status === "over" ? "error" : "warning", `The bolts under ${wallId} are in block and belong to its masonry design: ${why}`, [wallId, block.id]); }
      plates.push({ wallId, plate: "masonry", lengthMm: m.lengthMm, bolts: laid, widestGapMm: 0, why: laid ? null : why, byMasonry: { id: block.id, status, why } });
      continue;
    }
    const set = sets.get(wallId)?.[0];
    const read = set ? wallFramingOf(elements, set) : null;
    if (wall?.kind !== "wall" || !read?.members.length) { open = true; add("no-framing", "error", `${wallId} is ${wall?.kind === "wall" ? "not framed, so it has no sill plate to bolt. Frame it first" : "not a wall in the model"}.`, [wallId]); continue; }
    for (const d of read.dependsOn) deps.add(d);
    if (set) deps.add(set.id);
    const use = useOf(wallId), held = [...spots.values()].flatMap((h) => (typeof h === "object" && h.wallId === wallId ? [h.u] : []));
    if (use?.use === "interior_bearing" && use.fasteners !== undefined) {
      if (!quake && q) { plates.push({ wallId, plate: "fasteners", lengthMm: Math.max(...read.members.filter((m) => m.role === "bottom_plate").map((m) => m.u1), 0) - Math.min(...read.members.filter((m) => m.role === "bottom_plate").map((m) => m.u0), Infinity), bolts: 0, widestGapMm: 0, why: `An interior bearing wall, not braced: held by approved fasteners instead of bolts (R403.1.6), as stated: ${use.fasteners}` }); continue; }
      open = true;
      add("interior-fasteners", q ? "error" : "warning", q ? `${wallId} is said to be held by fasteners. In Seismic Design Category ${q.category} its plate is bolted where it stands on a continuous foundation (IRC 2021 R403.1.6.1). Bolts are laid out instead.` : `${wallId} is said to be held by fasteners, which goes by the seismic design category, and none is stated. Bolts are laid out instead.`, [wallId]);
    }
    const route = a.plateDetail?.find((r) => r.walls.includes(wallId))?.route;
    const floor = levelOf(elements, wall)?.elevationMm ?? 0;
    const l = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y) || 1;
    const d = { x: (wall.end.x - wall.start.x) / l, y: (wall.end.y - wall.start.y) / l }, across = { x: -d.y, y: d.x };
    const lowest = Math.min(...read.members.filter((m) => m.role === "bottom_plate").map((m) => m.z0));
    const short = a.short?.find((w) => w.wall === wallId), loads = a.loads?.find((w) => w.walls.includes(wallId));
    if (short && l > 24 * IN + 1e-6) add("not-short", "warning", `${wallId} is ${fine(l)} long. The exception for short walls between offset braced panels stops at 24 in, so it is bolted as any other.`, [wallId]);
    if (a.design && a.loads?.length && !loads) { open = true; add("no-wall-loads", "warning", `No loads are stated on the bolts of ${wallId}, so their strength isn't checked. That isn't a load of zero.`, [wallId]); }
    for (const whole of read.members.filter((m) => m.role === "bottom_plate" && m.z0 < lowest + 1).sort((p, r) => p.u0 - r.u0)) {
      const blocked = read.members.filter((m) => m.role !== "bottom_plate" && m.z0 < whole.z1 + 80 && m.u1 > whole.u0 && m.u0 < whole.u1).map((m) => [m.u0 - a.clearIn * IN, m.u1 + a.clearIn * IN] as const);
      // A sill bolt keeps clear of a hold-down's anchor as it does of a stud.
      for (const u of held) blocked.push([u - (a.clearIn + 1) * IN, u + (a.clearIn + 1) * IN]);
      const v = (whole.v0 + whole.v1) / 2;
      const toPlan = (u: number) => ({ x: wall.start.x + d.x * u + across.x * v, y: wall.start.y + d.y * u + across.y * v });
      const pieces = platePieces(whole.u0, whole.u1, a.stockFt === undefined ? null : a.stockFt * 304.8);
      for (const [u] of pieces.slice(1)) joints.push({ wallId, at: toPlan(u) });
      const plateBottomMm = floor + whole.zBottom, plateTopMm = floor + whole.zTop, laid: { u: number; piece: readonly [number, number]; key: string }[] = [];
      const missing = { none: 0, shallow: 0, block: 0 };
      for (const [k, piece] of pieces.entries()) {
        const key = pieces.length > 1 ? `${whole.key}/${k + 1}` : whole.key, lengthMm = piece[1] - piece[0];
        const placed = (short ? shortWallBolts(piece[0], piece[1], blocked, l) : null) ?? placeSillBolts(piece[0], piece[1], blocked, criteria);
        if ("why" in placed) { open = true; plates.push({ wallId, plate: key, lengthMm, bolts: 0, widestGapMm: 0, why: placed.why }); add("no-bolts", "warning", `A ${fine(lengthMm)} sill plate of ${wallId} gets no bolts: ${placed.why}. Detail it by hand.`, [wallId]); continue; }
        for (const u of placed.at) laid.push({ u, piece, key });
        plates.push({ wallId, plate: key, lengthMm, bolts: placed.at.length, widestGapMm: Math.max(0, ...placed.at.slice(1).map((p, i) => p - (placed.at[i] ?? p))), why: placed.at.length ? null : `No bolt needed: a wall 12 in or shorter between offset braced panels (${short?.source ?? ""}).` });
      }
      for (const [k, b] of laid.entries()) {
        const at = toPlan(b.u);
        const under = concreteUnder(bodies, at, plateBottomMm, a.embedIn * IN, a.monolithic !== undefined);
        if (!under) missing.none++; else { deps.add(under.id); if (under.masonry) missing.block++; else if (!under.deep) missing.shallow++; }
        const good = under?.deep && !under.masonry;
        if (a.design && loads && good) {
          const design = a.design, [before, after] = [laid[k - 1], laid[k + 1]];
          // A bolt holds the plate half way to its neighbors, and all of its own piece past the last one.
          const from = before && before.piece === b.piece ? (before.u + b.u) / 2 : b.piece[0], to = after && after.piece === b.piece ? (after.u + b.u) / 2 : b.piece[1];
          const row = [before ? b.u - before.u : 0, after ? after.u - b.u : 0], next = Math.max(...row) / IN;
          later.push({ index: bolts.length, check: (others) => {
            const [left, right] = besideIn(at, d, others, a.embedIn, a.diameterIn);
            return checkSillAnchor(design, {
              diameterIn: a.diameterIn, embedIn: a.embedIn, ...concreteRound(bodies, at, plateBottomMm, d, across, deps),
              spacingLeftIn: left, spacingRightIn: right, depthIn: under.depthMm / IN, shareFt: (to - from) / 304.8, plateNextIn: next || Infinity,
              plateThicknessIn: (whole.zTop - whole.zBottom) / IN, plateWidthIn: Math.abs(whole.v1 - whole.v0) / IN, plateEndIn: Math.min(b.u - b.piece[0], b.piece[1] - b.u) / IN, plateSideIn: Math.abs(whole.v1 - whole.v0) / 2 / IN,
            }, loads, a.washer, route);
          } });
        }
        bolts.push({ wallId, plate: b.key, at, plateBottomMm, plateTopMm, intoId: good ? under.id : null, checks: [], strength: "not_checked" });
      }
      if (missing.none) { open = true; add("no-concrete", "warning", `${missing.none} of ${laid.length} bolts in a plate of ${wallId} have no concrete wall, footing or slab right under them.`, [wallId]); }
      if (missing.shallow) { open = true; add("thin-concrete", "error", `The concrete under ${missing.shallow} bolts of ${wallId} is not deep enough for ${fine(a.embedIn * IN)} embedment.`, [wallId]); }
      if (missing.block) { open = true; add("block-not-linked", "warning", `${missing.block} bolts of ${wallId} stand on a block wall that doesn't name it as the wall above. Name it in the masonry layout, which lays and checks bolts in grout.`, [wallId]); }
    }
  }
  const holds = [...spots.values()].flatMap((h) => (typeof h === "object" ? [h.at] : [])), stand = bolts.map((b) => b.at);
  for (const { index, check } of later) {
    const checks = check([...stand.filter((_, i) => i !== index), ...holds]), b = bolts[index];
    if (b) bolts[index] = { ...b, checks, strength: checks.some((c) => c.status === "over") ? "over" : checks.length && checks.every((c) => c.status === "met") ? "met" : "not_checked" };
  }
  for (const wallId of new Set(a.walls)) {
    const mine = bolts.filter((b) => b.wallId === wallId).flatMap((b) => b.checks.map((c) => ({ c, b })));
    const over = mine.filter((x) => x.c.status === "over").sort((x, y) => (y.c.ratio ?? 9) - (x.c.ratio ?? 9))[0];
    if (over) { open = true; add("bolt-over", "error", `A bolt of ${wallId} doesn't pass: ${over.c.label}${over.c.ratio === null ? "" : `, ${over.c.ratio.toFixed(2)} of its strength`} (${over.c.clause}).`, [wallId], over.b.at); }
    const waits = [...new Set(mine.filter((x) => x.c.status === "not_checked").map((x) => x.c.label))];
    if (waits.length) { open = true; add("bolt-open", "warning", `Bolts of ${wallId}, not checked: ${waits.join("; ")}.`, [wallId]); }
  }
  // A plate bolted at the right spacing is a layout. Whether the bolts are strong enough is another question.
  if (!a.design && bolts.length) { open = true; add("strength-unchecked", "warning", `${bolts.length} sill bolt${bolts.length === 1 ? " is" : "s are"} placed by ${criteria.source}, and ${bolts.length === 1 ? "its" : "their"} strength is not checked. State anchors.design and anchors.loads.`); }
  return { plates, bolts, criteria, joints, open };
}
