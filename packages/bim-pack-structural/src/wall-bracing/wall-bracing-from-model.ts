// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, lengthText, levelOf, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { feetIn } from "../feet-text";
import { alongOf, fullHeightPieces, perpOf, type LateralDirection } from "../lateral/lateral-geometry";
import { openingsOf } from "../wood-framing/wall-framing-from-model";
import { isSdcD, MAX_BETWEEN_PANELS_FT, MAX_FROM_END_FT, MAX_OFFSET_FT, MAX_WIND_MPH, MIN_TOTAL_IN, panelCredit, seismicFactors, seismicTableApplies, spacingLimit, windFactors, type Factor } from "./bracing-rules";
import { BRACING_METHODS, BRACING_METHODS_REFUSED, isWallBracing, readWallBracingSettings, type BracingMethod, type WallBracingLine, type WallBracingSettings } from "./wall-bracing-settings";

/**
 * A house's braced wall lines worked out from its walls, by IRC 2021 R602.10
 * under a confirmed IRC 2021 Code of Record. Openings, wall lengths and heights,
 * the lines' spacing and ends all come from the model, so a moved window or wall
 * changes the answer. The table length is the engineer's, with the spacing or
 * line length it was read for: once the walls pass that, it is refused rather
 * than used.
 */

type Elements = Readonly<Record<string, BimElement>>;
export const IRC_BRACING_RULE = "struct.wall_bracing";
const IMPLEMENTED = [{ family: "irc", edition: "2021", rule: IRC_BRACING_RULE }] as const;
const FT = 304.8;
const IN = 25.4;

export interface BracingFinding { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[]; readonly at?: Vec2; readonly line?: string }
export interface BracedPanel { readonly key: string; readonly lineId: string; readonly wallId: string; readonly method: BracingMethod; readonly a: Vec2; readonly b: Vec2; readonly t0: number; readonly t1: number; readonly lengthMm: number; readonly creditMm: number; readonly counted: boolean; readonly why: string | null; readonly holds: number }
export interface BracedLine {
  readonly id: string;
  readonly levelId: string;
  readonly dir: LateralDirection;
  /** Where the line is drawn: across its direction, and its two ends along it. */
  readonly at: number;
  readonly from: number;
  readonly to: number;
  readonly spacingMm: number | null;
  readonly panels: readonly BracedPanel[];
  readonly windFactors: readonly Factor[];
  readonly seismicFactors: readonly Factor[];
  /** After adjustment; null where the table doesn't apply or couldn't be used. */
  readonly windFt: number | null;
  readonly seismicFt: number | null;
  readonly requiredFt: number | null;
  readonly governs: "wind" | "seismic" | "minimum" | null;
  readonly providedFt: number;
  readonly status: "ok" | "short" | "not_worked_out";
}
export interface WallBracingRead {
  readonly id: string;
  readonly settings: WallBracingSettings;
  readonly record: CodeRecordRead;
  readonly lines: readonly BracedLine[];
  readonly findings: readonly BracingFinding[];
  /** Every line has a length and no finding is an error. */
  readonly complete: boolean;
  readonly dependsOn: readonly string[];
}

export const wallBracingSets = (elements: Elements): BimElement[] => elementsOfKind(elements, "component").filter(isWallBracing).sort((a, b) => a.id.localeCompare(b.id));
const cache = new WeakMap<Elements, Map<string, WallBracingRead>>();
/** Its findings print in `units`. */
export function wallBracingOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): WallBracingRead | null {
  if (!isWallBracing(el)) return null;
  const byId = cache.get(elements) ?? new Map<string, WallBracingRead>();
  cache.set(elements, byId);
  const had = byId.get(`${units}:${el.id}`);
  if (had) return had;
  const made = read(elements, el, units);
  byId.set(`${units}:${el.id}`, made);
  return made;
}

interface Laid { readonly spec: WallBracingLine; readonly levelId: string; readonly at: number; readonly lo: number; readonly hi: number; readonly panels: readonly BracedPanel[]; readonly perp: readonly number[]; readonly methods: readonly BracingMethod[]; readonly thick: number; readonly topFt: number }

function read(elements: Elements, el: BimElement, units: UnitSystem): WallBracingRead {
  const { settings, problems } = readWallBracingSettings(el);
  const findings: BracingFinding[] = [];
  /** To a tenth of a foot, as the section's limits are read, or the model's millimetres. */
  const dist = (mm: number) => (units === "imperial" ? `${(mm / FT).toFixed(1)} ft` : lengthText(mm, units));
  const find = (severity: BracingFinding["severity"], code: string, message: string, ids: readonly string[] = [], more: { at?: Vec2; line?: string } = {}) => findings.push({ severity, code, message: feetIn(message, units), ids: [el.id, ...ids], ...more });
  const depends = new Set<string>([el.id, ...codeRecordIds(elements, "irc")]);
  const record = codeRecordFor(elements, "irc", IRC_BRACING_RULE, IMPLEMENTED);
  const done = (lines: readonly BracedLine[]): WallBracingRead => ({
    id: el.id, settings, record, lines, findings, complete: lines.length > 0 && lines.every((l) => l.status === "ok") && !findings.some((f) => f.severity === "error"), dependsOn: [...depends],
  });
  for (const p of problems) find("error", "unreadable", p);
  if (!record.ok) find("error", "code-of-record", record.reason);
  const b = settings.basis;
  if (!b || !settings.stories.length || !settings.lines.length) { if (!problems.length) find("error", "not-stated", "State the basis, the stories and the braced wall lines."); return done([]); }

  // Buildings this section doesn't cover.
  let covered = record.ok;
  const outside = (code: string, message: string) => { covered = false; find("error", code, message); };
  if (b.wind.mph >= MAX_WIND_MPH) outside("wind-scope", `${b.wind.mph} mph: R602.10 bracing is for ultimate wind speeds under ${MAX_WIND_MPH} mph. Design the walls (structural.lateralSystem)`);
  if (b.seismic.sdc === "E") outside("sdc-scope", "Seismic Design Category E is outside R602.10: design the walls (R301.2.2)");
  if (b.veneer.kind === "above") outside("veneer-scope", "Stone or masonry veneer above the first story is braced by R602.10.6.5, which isn't worked out here");
  const stories = Math.max(settings.stories.length, ...settings.stories.map((s) => (s.supports === "roof" ? 1 : s.supports === "roof_1_floor" ? 2 : 3)));
  if (stories > 3) outside("stories-scope", `${stories} stories: the IRC is for three at most (R101.2)`);
  if (b.seismic.sdc === "D2" && stories > 2) outside("d2-stories", "In SDC D2 a dwelling of over two stories is designed, not braced by the tables (Table R602.10.3(3) note h)");
  if (!b.upliftPath) find("warning", "uplift-path", "Say how roof uplift is resisted: Table R602.10.3(1) holds only with an uplift load path by R602.3.5 (R602.10.2.1)");

  const laid: Laid[] = [];
  for (const spec of settings.lines) {
    const l = lay(elements, spec, b.seismic.sdc, find, dist);
    for (const id of l.reads) depends.add(id);
    if (l.laid) laid.push(l.laid);
  }
  for (const s of settings.stories) { depends.add(s.level); if (elements[s.level]?.kind !== "level") find("error", "level-missing", `Story level ${s.level} is not in the model`, [s.level]); }

  const lines = laid.map((l): BracedLine => {
    const dir = l.spec.direction;
    const same = laid.filter((o) => o.levelId === l.levelId && o.spec.direction === dir);
    const gaps = same.filter((o) => o !== l).map((o) => o.at - l.at);
    const next = [Math.min(...gaps.filter((g) => g > 1)), Math.min(...gaps.filter((g) => g < -1).map((g) => -g))].filter(Number.isFinite);
    const spacingMm = next.length ? Math.max(...next) : null;
    // R602.10.1.1: a line ends at the braced wall line crossing it, else at the end of its exterior walls.
    const across = laid.filter((o) => o.levelId === l.levelId && o.spec.direction !== dir && o.lo - 1 <= l.at + MAX_OFFSET_FT * FT && o.hi + 1 >= l.at - MAX_OFFSET_FT * FT).map((o) => o.at);
    const near = (end: number) => across.filter((c) => Math.abs(c - end) <= MAX_OFFSET_FT * FT).sort((p, q) => Math.abs(p - end) - Math.abs(q - end))[0] ?? end;
    const from = near(l.lo);
    const to = near(l.hi);
    const at = (t: number): Vec2 => (dir === "x" ? { x: t, y: l.at } : { x: l.at, y: t });
    const say = (severity: "error" | "warning" | "info", code: string, message: string, t = (from + to) / 2) => find(severity, code, `Line ${l.spec.id}: ${message}`, l.spec.walls.map((w) => w.wall), { at: at(t), line: l.spec.id });
    const base = { id: l.spec.id, levelId: l.levelId, dir, at: l.at, from, to, spacingMm, panels: l.panels };
    const providedFt = l.panels.reduce((s, p) => s + p.creditMm, 0) / FT;
    const none = (): BracedLine => ({ ...base, windFactors: [], seismicFactors: [], windFt: null, seismicFt: null, requiredFt: null, governs: null, providedFt, status: "not_worked_out" });

    locations(l, from, to, b.seismic.sdc, say, dist);
    const cs = l.methods.includes("CS-WSP");
    if (cs && l.methods.length > 1) say("error", "mixed-continuous", "continuous sheathing and an intermittent method on one line (R602.10.4.1 items 4 and 5) isn't worked out here");
    else if (l.methods.length > 1 && (isSdcD(b.seismic.sdc) || (b.seismic.sdc === "C" && b.dwelling.kind === "townhouse"))) say("error", "mixed-methods", `${l.methods.join(" and ")} on one line: mixing along a line isn't allowed in this seismic design category (R602.10.4.1 item 3)`);
    if (same.some((o) => o.methods.includes("CS-WSP") !== cs) && (b.wind.mph > 130 || isSdcD(b.seismic.sdc))) say("error", "mixed-lines", "continuous sheathing on some lines of a story and not others is allowed only in SDC A to C at 130 mph or less (R602.10.4.1 item 2)");
    if (cs && !l.spec.ends) say("warning", "continuous-ends", "say how its ends are built: continuous sheathing needs an end condition of R602.10.7");
    if (l.methods.includes("LIB")) say("info", "lib-gypsum", "let-in bracing also needs gypsum board on one side, fastened at 8 in or closer (Table R602.10.3(1) note b)");

    const story = settings.stories.find((s) => s.level === l.levelId);
    if (!story) { say("error", "story-not-stated", `its walls stand on ${l.levelId}, which isn't a stated story`); return none(); }
    if (l.topFt > story.heightFt + 0.05) say("error", "story-height", `its wall is ${l.topFt.toFixed(1)} ft high, over the stated story height of ${story.heightFt} ft`);
    if (same.length < 2 || spacingMm === null) { say("error", "one-line", `it is the only braced wall line in ${dir} on its story: a story has one at each side`); return none(); }
    const limit = spacingLimit(b);
    const spacingFt = spacingMm / FT;
    if (spacingFt > limit.most + 0.01) { say("error", "spacing", `the next line is ${spacingFt.toFixed(1)} ft away, over the ${limit.most} ft of Table R602.10.1.3`); return none(); }
    if (!covered) return none();

    const input = { basis: b, story, line: l.spec, methods: l.methods, stories, linesInDirection: same.length, spacingFt };
    let failed = false;
    const refuse = (code: string, why: string): null => { failed = true; say("error", code, why); return null; };
    const w = windFactors(input);
    const wind = !l.spec.wind ? refuse("wind-length", "state the wind length from Table R602.10.3(1) and its source")
      : spacingFt > l.spec.wind.spacingFt + 0.01 ? refuse("wind-length-stale", `its wind length was read for lines ${l.spec.wind.spacingFt} ft apart, and they are ${spacingFt.toFixed(1)} ft. Read the table again`)
        : !w.ok ? refuse("wind-factor", w.why) : l.spec.wind.ft * w.product;
    const needs = seismicTableApplies(b);
    const lengthFt = (to - from) / FT;
    const s = needs ? seismicFactors(input) : null;
    const seismic = !needs ? null : !l.spec.seismic ? refuse("seismic-length", "state the seismic length from Table R602.10.3(3) and its source: this seismic design category takes the greater of the two")
      : lengthFt > l.spec.seismic.lineLengthFt + 0.01 ? refuse("seismic-length-stale", `its seismic length was read for a ${l.spec.seismic.lineLengthFt} ft line, and it is ${lengthFt.toFixed(1)} ft. Read the table again`)
        : s && !s.ok ? refuse("seismic-factor", s.why) : l.spec.seismic.ft * (s?.ok ? s.product : 1);
    const factors = { windFactors: w.ok ? w.factors : [], seismicFactors: s?.ok ? s.factors : [], windFt: wind, seismicFt: seismic };
    if (failed || wind === null) return { ...none(), ...factors };
    const least = MIN_TOTAL_IN / 12;
    const requiredFt = Math.max(wind, seismic ?? 0, least);
    const governs = requiredFt === least && wind < least && (seismic ?? 0) < least ? "minimum" as const : (seismic ?? 0) > wind ? "seismic" as const : "wind" as const;
    offLine(l, requiredFt, say, dist);
    const ok = providedFt >= requiredFt - 0.005;
    if (!ok) say("error", "short", `${providedFt.toFixed(2)} ft of bracing, ${requiredFt.toFixed(2)} ft needed (${governs === "minimum" ? "the 48 in least" : governs}). Lengthen a pier, add a panel or a line, or design the line`);
    return { ...base, ...factors, requiredFt, governs, providedFt, status: ok ? "ok" : "short" };
  });
  if (isSdcD(b.seismic.sdc)) find("info", "diaphragm-ratio", "In SDC D the floor and roof diaphragms are at most 3 times as long as wide (Table R602.10.3(4) note c). Check them: this reads walls only");
  return done(lines);
}

type Say = (severity: "error" | "warning" | "info", code: string, message: string, t?: number) => void;

/** The line's panels from its walls: full-height pieces between openings, or the stretches the engineer names. */
function lay(elements: Elements, spec: WallBracingLine, sdc: Parameters<typeof panelCredit>[0]["sdc"], find: (s: "error" | "warning" | "info", code: string, message: string, ids?: readonly string[], more?: { at?: Vec2; line?: string }) => void, dist: (mm: number) => string): { readonly laid: Laid | null; readonly reads: readonly string[] } {
  const dir = spec.direction;
  const reads: string[] = [];
  const panels: BracedPanel[] = [];
  const perp: number[] = [];
  const methods = new Set<BracingMethod>();
  let lo = Infinity, hi = -Infinity, thick = 0, topFt = 0;
  let levelId: string | null = null;
  const bad = (code: string, message: string, ids: readonly string[]) => find("error", code, `Line ${spec.id}: ${message}`, ids, { line: spec.id });
  for (const item of spec.walls) {
    reads.push(item.wall);
    const w = elements[item.wall];
    if (w?.kind !== "wall") { bad("wall-missing", `wall ${item.wall} is not in the model`, [item.wall]); continue; }
    const level = levelOf(elements, w);
    if (level) reads.push(level.id);
    const len = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);
    const d = { x: (w.end.x - w.start.x) / (len || 1), y: (w.end.y - w.start.y) / (len || 1) };
    if (Math.abs(alongOf(dir, d)) < Math.cos((1 * Math.PI) / 180)) { bad("wall-direction", `wall ${w.id} doesn't run along ${dir}. An angled wall over 8 ft is a line of its own (R602.10.1.4), and one isn't worked out here`, [w.id]); continue; }
    if (levelId && level && level.id !== levelId) { bad("two-stories", `wall ${w.id} stands on another story. Give each story its own lines`, [w.id]); continue; }
    levelId = level?.id ?? levelId;
    if (!(item.method in BRACING_METHODS)) {
      const known = (BRACING_METHODS_REFUSED as readonly string[]).includes(item.method);
      bad("method", known ? `method ${item.method} turns on hold-downs, headers or straps the model doesn't hold, so its panels aren't counted. Check it by R602.10.6 yourself, or design the line` : `${item.method} is not a bracing method of Table R602.10.4`, [w.id]);
      continue;
    }
    const method = item.method as BracingMethod;
    methods.add(method);
    const openings = openingsOf(elements, w);
    for (const o of openings) reads.push(o.id);
    const profile = wallBodyProfile(w);
    const height = profile ? Math.min(...profile.map((p) => p.topMm)) - Math.max(...profile.map((p) => p.baseMm)) : w.height;
    if (profile && Math.max(...profile.map((p) => p.topMm)) - Math.min(...profile.map((p) => p.topMm)) > 25) find("warning", "raked-wall", `Line ${spec.id}: wall ${w.id} has a sloping top. Its lowest height is used for the least panel length`, [w.id], { line: spec.id });
    topFt = Math.max(topFt, height / FT);
    thick = Math.max(thick, w.thickness);
    const pieces = fullHeightPieces(len, openings.map((o) => ({ u0: o.centerMm - o.widthMm / 2, u1: o.centerMm + o.widthMm / 2 })));
    const mid = { x: (w.start.x + w.end.x) / 2, y: (w.start.y + w.end.y) / 2 };
    const p0 = perpOf(dir, mid);
    perp.push(p0);
    const ends = [alongOf(dir, w.start), alongOf(dir, w.end)];
    lo = Math.min(lo, ...ends);
    hi = Math.max(hi, ...ends);
    const stated = item.panels?.map((p) => ({ s0: p.from * FT, s1: p.to * FT }));
    for (const p of stated ?? []) if (!pieces.some((q) => p.s0 >= q.s0 - 1 && p.s1 <= q.s1 + 1 && p.s1 > p.s0)) bad("panel-opening", `the panel from ${dist(p.s0)} to ${dist(p.s1)} on wall ${w.id} isn't full height: an opening or the wall's end cuts it`, [w.id]);
    const use = stated ? stated.filter((p) => pieces.some((q) => p.s0 >= q.s0 - 1 && p.s1 <= q.s1 + 1 && p.s1 > p.s0)) : pieces;
    use.forEach((p, k) => {
      const pt = (u: number): Vec2 => ({ x: w.start.x + d.x * u, y: w.start.y + d.y * u });
      const [a, e] = [pt(p.s0), pt(p.s1)];
      const c = panelCredit({ method, lengthIn: (p.s1 - p.s0) / IN, wallHeightFt: height / FT, sdc, ...(item.sides ? { sides: item.sides } : {}), ...(spec.minPanelIn ? { minPanelIn: spec.minPanelIn.in } : {}) });
      panels.push({ key: `${spec.id}-${w.id}-${k + 1}`, lineId: spec.id, wallId: w.id, method, a, b: e, t0: Math.min(alongOf(dir, a), alongOf(dir, e)), t1: Math.max(alongOf(dir, a), alongOf(dir, e)), lengthMm: p.s1 - p.s0, creditMm: c.creditIn * IN, counted: c.counted, why: c.why, holds: c.holds });
    });
  }
  if (!perp.length || !levelId) return { laid: null, reads };
  if (methods.has("CS-WSP") && !spec.minPanelIn) bad("continuous-least", "state minPanelIn: a continuously sheathed panel's least length turns on the opening beside it (Table R602.10.5)", []);
  panels.sort((a, b) => a.t0 - b.t0);
  return { laid: { spec, levelId, at: place(perp), lo, hi, panels, perp, methods: [...methods], thick, topFt }, reads };
}

/** Where the line is drawn: the middle of its walls, so one 4 ft from it either way is on it. */
const place = (perp: readonly number[]): number => (Math.min(...perp) + Math.max(...perp)) / 2;

/** R602.10.1.2: walls within 4 ft of the line, and at most two thirds of the length needed to one side. */
function offLine(l: Laid, requiredFt: number, say: Say, dist: (mm: number) => string): void {
  const spread = Math.max(...l.perp) - Math.min(...l.perp);
  if (spread / 2 > MAX_OFFSET_FT * FT + 1) say("error", "offset", `its walls are ${dist(spread)} apart across it. Each is within 4 ft of one line, so 8 ft at most (R602.10.1.2)`);
  else if (spread > 25) {
    const side = (sign: 1 | -1) => l.panels.filter((p) => sign * (perpOf(l.spec.direction, p.a) - l.at) > 1).reduce((s, p) => s + p.creditMm, 0) / FT;
    const most = Math.max(side(1), side(-1));
    // Only the panels the line needs are held to it: enough on the lighter side for a third of the length.
    const lighter = Math.min(side(1), side(-1));
    if (lighter < requiredFt / 3 - 0.005) say("error", "one-side", `${most.toFixed(1)} ft of its bracing is on one side of it and ${lighter.toFixed(1)} ft on the other. At most two thirds of the ${requiredFt.toFixed(1)} ft needed may be on one side (R602.10.1.2)`);
  }
}

/** R602.10.2.2 and R602.10.2.3: how many panels, how far from the ends and from each other. */
function locations(l: Laid, from: number, to: number, sdc: Parameters<typeof panelCredit>[0]["sdc"], say: Say, dist: (mm: number) => string): void {
  const on = l.panels.filter((p) => p.counted);
  const first = on[0];
  if (!first) { say("error", "no-panels", `no panel is long enough to count${l.panels[0]?.why ? `: ${l.panels[0].why}` : ""}`); return; }
  if (on.reduce((n, p) => n + p.holds, 0) < 2 && ((to - from) / FT > 16 + 0.01 || first.lengthMm < 48 * IN - 1)) say("error", "panel-count", (to - from) / FT > 16.01 ? "a line over 16 ft has at least two panels (R602.10.2.3)" : "one panel does only if it is 48 in or longer (R602.10.2.3)");
  const last = Math.max(...on.map((p) => p.t1));
  const gaps: readonly (readonly [number, number])[] = [[first.t0 - from, from], [to - last, to]];
  const atEnd = l.thick + 25;
  for (const [gap, t] of gaps) {
    if (gap > MAX_FROM_END_FT * FT + 1) say("error", "end-distance", `its nearest panel starts ${dist(gap)} from the end, over the 10 ft of R602.10.2.2`, t);
    else if (gap > atEnd && isSdcD(sdc)) {
      if (!l.methods.every((m) => m === "WSP" || m === "CS-WSP")) say("error", "end-panel", `no panel at its end, ${dist(gap)} short: this seismic design category wants one there (R602.10.2.2.1)`, t);
      else if (!l.spec.ends) say("error", "end-panel", `its nearest panel is ${dist(gap)} from the end. In SDC D that needs a 24 in panel each side of the corner, or an 1,800 lb hold-down (R602.10.2.2.1 exception 1): state which`, t);
    }
  }
  let reach = first.t1;
  for (const p of on.slice(1)) {
    if (p.t0 - reach > MAX_BETWEEN_PANELS_FT * FT + 1) say("error", "panel-gap", `${dist(p.t0 - reach)} between panels, over the 20 ft of R602.10.2.2`, (p.t0 + reach) / 2);
    reach = Math.max(reach, p.t1);
  }
}
