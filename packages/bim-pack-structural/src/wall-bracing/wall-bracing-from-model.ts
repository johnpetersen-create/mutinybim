// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, lengthText, levelOf, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { feetIn } from "../feet-text";
import { lateralSystemOf, lateralSystems } from "../lateral/lateral-from-model";
import { fullHeightPieces } from "../lateral/lateral-geometry";
import { framingSetsByWall } from "../wall-material";
import { openingsOf, wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { headerOf, type FramingOpeningInput } from "../wood-framing/wall-framing-members";
import { alternatePanel, isAlternate, isContinuous, type AlternatePanel } from "./alternate-panels";
import { CORNER_HOLD_DOWN_LB, CORNER_PANEL_IN, crippleFactors, isSdcD, isTownhouseC, MAX_BETWEEN_PANELS_FT, MAX_FROM_END_FT, MAX_OFFSET_FT, MAX_WIND_MPH, MIN_TOTAL_IN, panelCredit, seismicFactors, seismicTableApplies, spacingLimit, veneerRule, WIDE_ROOM_SQFT, windFactors, type Factor } from "./bracing-rules";
import { panelConnections } from "./panel-connections";
import { needsConstruction, notVerified, panelConstruction, type FramedBeside, type PanelCheck, isPortal } from "./panel-construction";
import { panelDetails, type FootingUnder } from "./panel-details";
import { anchorRead, footingFinder, headerDesignOf, NO_ANCHOR, wallBelow } from "./panel-model";
import { BRACING_METHODS, isWallBracing, readWallBracingSettings, type AlternatePanelBasis, type BracingMethod, type WallBracingBasis, type WallBracingLine, type WallBracingSettings, type WallBracingStory } from "./wall-bracing-settings";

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
/** A line's own axes: u along it, v across it. */
export interface LineFrame { readonly u: Vec2; readonly v: Vec2 }
const along = (f: LineFrame, p: Vec2): number => p.x * f.u.x + p.y * f.u.y;
const across = (f: LineFrame, p: Vec2): number => p.x * f.v.x + p.y * f.v.y;
/** The plan point `t` along a line and `v` across it. */
export const onLine = (f: LineFrame, t: number, v: number): Vec2 => ({ x: f.u.x * t + f.v.x * v, y: f.u.y * t + f.v.y * v });
/** What is known of a panel, each kind of knowing apart. */
export interface PanelStanding { readonly geometry: "checked" | "fails"; readonly detailing: "checked" | "fails" | "not_verified"; readonly capacity: "checked" | "fails" | "not_verified" | "not_applicable";
  /** Stated by the engineer, with the source. */
  readonly byEngineer: readonly string[]; readonly notVerified: readonly string[] }
export interface BracedPanel { readonly key: string; /** How it is built, item by item, and what that leaves known. */ readonly checks: readonly PanelCheck[]; readonly standing: PanelStanding; /** Along its wall from the start, mm. */ readonly u0: number; readonly u1: number; /** Set for the methods of R602.10.6. */ readonly alternate: AlternatePanelRead | null; readonly lineId: string; readonly wallId: string; readonly method: BracingMethod; readonly a: Vec2; readonly b: Vec2; readonly t0: number; readonly t1: number; readonly lengthMm: number; readonly creditMm: number; readonly counted: boolean; readonly why: string | null; readonly holds: number }
export interface BracedLine {
  readonly id: string;
  readonly levelId: string;
  readonly dir: WallBracingLine["direction"];
  readonly frame: LineFrame;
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
  /** engineered: designed instead, by what its `designed` names. */
  readonly status: "ok" | "short" | "not_worked_out" | "engineered";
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

interface Laid { readonly frame: LineFrame; readonly spec: WallBracingLine; readonly levelId: string; readonly at: number; readonly lo: number; readonly hi: number; readonly panels: readonly BracedPanel[]; readonly perp: readonly number[]; readonly methods: readonly BracingMethod[]; readonly thick: number; /** Full-height wall on the line, along it. */ readonly solid: readonly (readonly [number, number])[]; readonly topFt: number }

function read(elements: Elements, el: BimElement, units: UnitSystem): WallBracingRead {
  const { settings, problems } = readWallBracingSettings(el);
  const findings: BracingFinding[] = [];
  /** To a tenth of a foot, as the section's limits are read, or the model's millimetres. */
  const dist = (mm: number) => (units === "imperial" ? `${(mm / FT).toFixed(1)} ft` : lengthText(mm, units));
  const find = (severity: BracingFinding["severity"], code: string, message: string, ids: readonly string[] = [], more: { at?: Vec2; line?: string } = {}) => findings.push({ severity, code, message: feetIn(message, units), ids: [el.id, ...ids], ...more });
  const depends = new Set<string>([el.id, ...codeRecordIds(elements, "irc")]);
  const record = codeRecordFor(elements, "irc", IRC_BRACING_RULE, IMPLEMENTED);
  const done = (lines: readonly BracedLine[]): WallBracingRead => ({
    id: el.id, settings, record, lines, findings, complete: lines.length > 0 && lines.every((l) => l.status === "ok" || l.status === "engineered") && !findings.some((f) => f.severity === "error"), dependsOn: [...depends],
  });
  for (const p of problems) find("error", "unreadable", p);
  if (!record.ok) find("error", "code-of-record", record.reason);
  const b = settings.basis;
  if (!b || !settings.stories.length || !settings.lines.length) { if (!problems.length) find("error", "not-stated", "State the basis, the stories and the braced wall lines."); return done([]); }

  // Buildings this section doesn't cover.
  let covered = record.ok;
  // What the tables don't cover can still be designed: with every line in a lateral system, it is said and not an error.
  const elsewhere = settings.lines.filter((l) => !l.designed?.lateral).map((l) => l.id);
  const outside = (code: string, message: string) => {
    covered = false;
    if (elsewhere.length) find("error", code, elsewhere.length < settings.lines.length ? `${message}. Still braced by the tables, or designed where nothing here checks it: ${elsewhere.join(", ")}` : message);
    else find("info", code, `${message}. Every line here names a lateral system. Check each design below`);
  };
  if (b.wind.mph >= MAX_WIND_MPH) outside("wind-scope", `${b.wind.mph} mph: R602.10 bracing is for ultimate wind speeds under ${MAX_WIND_MPH} mph. Design the walls (structural.lateralSystem)`);
  if (b.seismic.sdc === "E") outside("sdc-scope", "Seismic Design Category E is outside R602.10: design the walls (R301.2.2)");
  if (b.veneer.kind === "first_story" && isSdcD(b.seismic.sdc)) find("warning", "veneer-first-story", "First-story stone or masonry veneer in SDC D: Table R602.10.3(4) note f sends it to R602.10.6.5, whose first-story rules aren't checked here. Read them");
  if (b.veneer.kind === "above" && isSdcD(b.seismic.sdc) && b.dwelling.kind === "townhouse") outside("veneer-scope", "A townhouse in SDC D0 to D2 with veneer above the first story is designed, not braced by the tables (R602.10.6.5)");
  // A cripple wall that isn't counted as a story takes the wall above's, so its entry speaks for no story of its own.
  const storied = settings.stories.filter((s) => !s.cripple || s.cripple.asStory);
  const stories = Math.max(storied.length, ...storied.map((s) => (s.supports === "roof" ? 1 : s.supports === "roof_1_floor" ? 2 : 3)));
  if (stories > 3) { covered = false; find("error", "stories-scope", `${stories} stories: the IRC is for three at most (R101.2)`); }
  if (b.seismic.sdc === "D2" && stories > 2) outside("d2-stories", "In SDC D2 a dwelling of over two stories is designed, not braced by the tables (Table R602.10.3(3) note h)");
  const rising = storied.flatMap((s) => { const l = elements[s.level]; return l?.kind === "level" ? [{ s, z: l.elevationMm }] : []; }).sort((p, q) => p.z - q.z);
  const floorsOver = (s: WallBracingStory) => (s.supports === "roof" ? 0 : s.supports === "roof_1_floor" ? 1 : 2);
  for (const [i, lo] of rising.entries()) { const up = rising[i + 1]; if (up && floorsOver(lo.s) <= floorsOver(up.s)) find("error", "story-order", `Story ${lo.s.level} is below ${up.s.level} and doesn't carry more floors than it: check what each supports`, [lo.s.level, up.s.level]); }
  if (b.alsoDesigned) find("info", "also-designed", `Lateral system ${b.alsoDesigned.lateral} checks these walls too, for the whole load by itself (${b.alsoDesigned.source}). Neither check takes credit for the other`, [b.alsoDesigned.lateral]);
  if (isSdcD(b.seismic.sdc) && (b.wideRooms?.length ?? 0) > 1 && b.dwelling.kind === "detached") find("warning", "wide-rooms", `${b.wideRooms?.length} rooms are stated with lines over 25 ft apart. Table R602.10.1.3 allows for a single room`);
  if (!b.upliftPath) find("warning", "uplift-path", "Say how roof uplift is resisted: Table R602.10.3(1) holds only with an uplift load path by R602.3.5 (R602.10.2.1)");

  const laid: Laid[] = [];
  const shared: Shared = { unstated: [], framing: framingSetsByWall(elements), footings: footingFinder(elements), stories, claimed: [], engineered: engineeredWalls(elements, depends) };
  for (const spec of settings.lines) {
    const l = lay(elements, spec, settings, b, stories, find, dist, shared);
    for (const id of l.reads) depends.add(id);
    if (l.laid) laid.push(l.laid);
  }
  if (shared.unstated.length) find("info", "construction-open", `${shared.unstated.length === 1 ? "Line" : "Lines"} ${shared.unstated.map((u) => u.line).join(", ")}: how the ${[...new Set(shared.unstated.flatMap((u) => u.methods))].join(" and ")} panels are sheathed and fastened isn't stated in full, so it isn't checked against Table R602.10.4`);
  for (const s of settings.stories) { depends.add(s.level); if (elements[s.level]?.kind !== "level") find("error", "level-missing", `Story level ${s.level} is not in the model`, [s.level]); }

  const lines = laid.map((l): BracedLine => {
    const dir = l.spec.direction;
    const same = laid.filter((o) => o.levelId === l.levelId && Math.abs(across(l.frame, o.frame.u)) < Math.sin(Math.PI / 180));
    const gaps = same.filter((o) => o !== l).map((o) => (o.frame === l.frame || dir !== "angled" ? o.at : across(l.frame, onLine(o.frame, (o.lo + o.hi) / 2, o.at))) - l.at);
    const beside = same.filter((o) => o !== l).map((o, i) => ({ id: o.spec.id, gap: gaps[i] as number }));
    const next = [Math.min(...gaps.filter((g) => g > 1)), Math.min(...gaps.filter((g) => g < -1).map((g) => -g))].filter(Number.isFinite);
    const measuredMm = next.length ? Math.max(...next) : null;
    // A line of its own at an angle has no parallel to measure to: its table length says the spacing it was read for.
    const spacingMm = measuredMm ?? (dir === "angled" && l.spec.wind ? l.spec.wind.spacingFt * FT : null);
    // R602.10.1.1: a line ends at the braced wall line crossing it, else at the end of its exterior walls.
    const crossings = laid.flatMap((o) => {
      const turn = l.frame.u.x * o.frame.v.x + l.frame.u.y * o.frame.v.y;
      if (o.levelId !== l.levelId || Math.abs(turn) < 0.3) return [];
      const t = (o.at - l.at * (l.frame.v.x * o.frame.v.x + l.frame.v.y * o.frame.v.y)) / turn;
      const on = along(o.frame, onLine(l.frame, t, l.at));
      return o.lo - 1 <= on + MAX_OFFSET_FT * FT && o.hi + 1 >= on - MAX_OFFSET_FT * FT ? [{ t, line: o, on }] : [];
    });
    const near = (end: number) => crossings.filter((c) => Math.abs(c.t - end) <= MAX_OFFSET_FT * FT).sort((p, q) => Math.abs(p.t - end) - Math.abs(q.t - end))[0];
    const [first, last] = [near(l.lo), near(l.hi)];
    const from = first?.t ?? l.lo;
    const to = last?.t ?? l.hi;
    const at = (t: number): Vec2 => onLine(l.frame, t, l.at);
    const say = (severity: "error" | "warning" | "info", code: string, message: string, t = (from + to) / 2) => find(severity, code, `Line ${l.spec.id}: ${message}`, l.spec.walls.map((w) => w.wall), { at: at(t), line: l.spec.id });
    const base = { id: l.spec.id, levelId: l.levelId, dir, frame: l.frame, at: l.at, from, to, spacingMm, panels: l.panels };
    const providedFt = l.panels.reduce((s, p) => s + p.creditMm, 0) / FT;
    const none = (): BracedLine => ({ ...base, windFactors: [], seismicFactors: [], windFt: null, seismicFt: null, requiredFt: null, governs: null, providedFt, status: "not_worked_out" });

    if (l.spec.designed) { designed(elements, l.spec, depends, say); return { ...none(), status: "engineered" }; }

    const story = settings.stories.find((s) => s.level === l.levelId);
    const strict = b.seismic.sdc === "D0" || b.seismic.sdc === "D1" || isTownhouseC(b);
    const cripple = story?.cripple && !story.cripple.asStory ? story.cripple : null;
    locations(l, from, to, b.seismic.sdc, cripple && strict ? 14 : MAX_BETWEEN_PANELS_FT, say, dist, [first, last]);
    const cs = l.methods.some(isContinuous);
    const plain = l.methods.filter((m) => !isContinuous(m) && !isAlternate(m));
    const noMixing = isSdcD(b.seismic.sdc) || isTownhouseC(b);
    if (l.methods.includes("CS-SFB") && l.methods.length > 1) say("error", "mixed-continuous", "Method CS-SFB isn't one of the methods that may be mixed along a line (R602.10.4.1 items 4 and 5)");
    else if (cs && plain.length) {
      const on = l.panels.filter((p) => p.counted);
      if (noMixing) say("error", "mixed-continuous", `${l.methods.join(" and ")} on one line: an intermittent method with continuous sheathing isn't allowed in this seismic design category (R602.10.4.1 item 5)`);
      else if ([on[0], on.at(-1)].some((p) => p && plain.includes(p.method))) say("error", "mixed-continuous", `${plain.join(" and ")} at the end of a line with continuous sheathing: the intermittent panels are for its interior portion only (R602.10.4.1 item 5)`);
    }
    else if (!cs && l.methods.length > 1 && noMixing) say("error", "mixed-methods", `${l.methods.join(" and ")} on one line: mixing along a line isn't allowed in this seismic design category (R602.10.4.1 item 3)`);
    if (l.methods.length > 1 && (l.methods.some(isAlternate) || (cs && plain.length))) say("info", "mixed-reading", `${l.methods.join(" and ")} on one line: its table lengths are the ones for whichever method needs most (R602.10.4.1)`);
    if (isSdcD(b.seismic.sdc) && l.methods.includes("CS-SFB")) { say("error", "method-sdc", "Method CS-SFB isn't for SDC D0 to D2 (Table R602.10.4 note d)"); return none(); }
    if (l.methods.includes("CS-G")) say("info", "one-garage-wall", "Method CS-G is for one wall of a garage only (Table R602.10.4 note b). Check the others");
    if (dir === "angled" && measuredMm === null) say("info", "angled-spacing", "it is a line of its own at an angle (R602.10.1.4), with no line parallel to it. The spacing is the one its wind length was read for");
    if (same.some((o) => o.methods.some(isContinuous) !== cs) && (b.wind.mph > 130 || isSdcD(b.seismic.sdc))) say("error", "mixed-lines", "continuous sheathing on some lines of a story and not others is allowed only in SDC A to C at 130 mph or less (R602.10.4.1 item 2)");
    if (cs && !l.spec.ends) say("warning", "continuous-ends", "say how its ends are built: continuous sheathing needs an end condition of R602.10.7");
    if (l.methods.includes("LIB")) say("info", "lib-gypsum", "let-in bracing also needs gypsum board on one side, fastened at 8 in or closer (Table R602.10.3(1) note b)");

    if (!story) { say("error", "story-not-stated", `its walls stand on ${l.levelId}, which isn't a stated story`); return none(); }
    if (l.topFt > story.heightFt + 0.05) say("error", "story-height", `its wall is ${l.topFt.toFixed(1)} ft high, over the stated story height of ${story.heightFt} ft`);
    if ((same.length < 2 && dir !== "angled") || spacingMm === null) { say("error", "one-line", `it is the only braced wall line in ${dir} on its story: a story has one at each side`); return none(); }
    const limit = spacingLimit(b);
    const spacingFt = spacingMm / FT;
    if (spacingFt > limit.most + 0.01) { say("error", "spacing", `the next line is ${spacingFt.toFixed(1)} ft away, over the ${limit.most} ft of Table R602.10.1.3`); return none(); }
    if (!covered) return none();
    if (isSdcD(b.seismic.sdc) && spacingFt > limit.unadjusted + 0.01) {
      const wide = [1, -1].flatMap((side) => beside.filter((o) => o.gap * side > 1).sort((p, q) => p.gap * side - q.gap * side).slice(0, 1)).filter((o) => Math.abs(o.gap) / FT > limit.unadjusted + 0.01).map((o) => o.id);
      if (!wide.length) {
        say("error", "spacing-room", "without a parallel line in the model, the room and its spacing cannot be verified. State both braced wall lines or provide a design");
        return none();
      }
      for (const id of wide) {
        const matches = (b.wideRooms ?? []).filter(r => id !== l.spec.id && r.lines.includes(l.spec.id) && r.lines.includes(id));
        const room = matches[0];
        if (matches.length === 1 && room && room.areaSqFt <= WIDE_ROOM_SQFT) continue;
        const problem = matches.length > 1 ? "more than one room was stated between these lines"
          : room ? `the stated room is ${room.areaSqFt} sq ft` : "the room between these lines is missing from basis.wideRooms";
        say("error", "spacing-room", `the next line, ${id}, is over ${limit.unadjusted} ft away. In SDC D0 to D2 that requires a single room of ${WIDE_ROOM_SQFT} sq ft at most (Table R602.10.1.3). Here ${problem}. Verify the room or add a line between them`);
        return none();
      }
    }

    const veneer = veneerRule(b, story, l.methods, settings.stories.some((s) => s.cripple));
    if (veneer.why) { say("error", "veneer-method", veneer.why); return none(); }
    if (story.cripple && !crippleWalls(elements, shared, l, laid, story.cripple, strict, b.seismic.sdc, say)) return none();
    const extra = cripple ? crippleFactors(b, cripple) : null;
    const input = { basis: b, story, line: l.spec, methods: l.methods, stories, linesInDirection: same.length, spacingFt };
    let failed = false;
    const refuse = (code: string, why: string): null => { failed = true; say("error", code, why); return null; };
    const w = windFactors({ ...input, ...(extra ? { cripple: extra.wind } : {}) });
    const wind = !l.spec.wind ? refuse("wind-length", "state the wind length from Table R602.10.3(1) and its source")
      : spacingFt > l.spec.wind.spacingFt + 0.01 ? refuse("wind-length-stale", `its wind length was read for lines ${l.spec.wind.spacingFt} ft apart, and they are ${spacingFt.toFixed(1)} ft. Read the table again`)
        : !w.ok ? refuse("wind-factor", w.why) : l.spec.wind.ft * w.product;
    const needs = seismicTableApplies(b);
    const lengthFt = (to - from) / FT;
    const s = needs ? seismicFactors({ ...input, veneer: veneer.factor, ...(extra ? { cripple: extra.seismic } : {}) }) : null;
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

/** The least panel length, and what R602.10.6 found, for a panel of one of its methods. */
export interface AlternatePanelRead { readonly stated: AlternatePanelBasis | null; readonly leastIn: number | null; readonly openingMm: number | null; readonly problem: AlternatePanel["problem"];
  /** The ends of the panel (`a`, `b`) with an opening. */
  readonly openingAt: readonly ("a" | "b")[];
  /** The footing drawn under it. */
  readonly footing: FootingUnder | null }

/** The line's panels from its walls: full-height pieces between openings, or the stretches the engineer names. */
function lay(elements: Elements, spec: WallBracingLine, settings: WallBracingSettings, basis: WallBracingBasis, stories: number, find: (s: "error" | "warning" | "info", code: string, message: string, ids?: readonly string[], more?: { at?: Vec2; line?: string }) => void, dist: (mm: number) => string, shared: Shared): { readonly laid: Laid | null; readonly reads: readonly string[] } {
  const first = elements[spec.walls[0]?.wall ?? ""];
  const run = first?.kind === "wall" ? Math.hypot(first.end.x - first.start.x, first.end.y - first.start.y) || 1 : 1;
  const slant: Vec2 = first?.kind === "wall" ? { x: (first.end.x - first.start.x) / run, y: (first.end.y - first.start.y) / run } : { x: 1, y: 0 };
  const frame: LineFrame = spec.direction === "x" ? { u: { x: 1, y: 0 }, v: { x: 0, y: 1 } } : spec.direction === "y" ? { u: { x: 0, y: 1 }, v: { x: 1, y: 0 } } : { u: slant, v: { x: -slant.y, y: slant.x } };
  const reads: string[] = [];
  const panels: BracedPanel[] = [];
  const unstated = new Set<BracingMethod>();
  const portals: { readonly at: number; readonly layout: "single" | "double"; readonly source: string | undefined; readonly far: readonly number[] }[] = [];
  const perp: number[] = [];
  const solid: [number, number][] = [];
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
    /** Its projected length over its own: 1 along the line. */
    const share = Math.abs(along(frame, d));
    const straight = share >= Math.cos(Math.PI / 180);
    if (!straight && share < 0.3) { bad("wall-direction", `wall ${w.id} runs across the line, not along it`, [w.id]); continue; }
    if (!straight && len > MAX_ANGLED_FT * FT + 1) { bad("wall-direction", `wall ${w.id} is ${dist(len)} long at an angle. Over 8 ft it is a braced wall line of its own (R602.10.1.4): give it one with direction angled`, [w.id]); continue; }
    if (levelId && level && level.id !== levelId) { bad("two-stories", `wall ${w.id} stands on another story. Give each story its own lines`, [w.id]); continue; }
    levelId = level?.id ?? levelId;
    if (!(item.method in BRACING_METHODS)) {
      bad("method", `${item.method} is not a bracing method of Table R602.10.4`, [w.id]);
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
    if (straight) perp.push(across(frame, mid));
    if (straight) for (const q of pieces) solid.push([q.s0, q.s1].map((u) => along(frame, { x: w.start.x + d.x * u, y: w.start.y + d.y * u })).sort((x, y) => x - y) as [number, number]);
    const ends = [along(frame, w.start), along(frame, w.end)];
    lo = Math.min(lo, ...ends);
    hi = Math.max(hi, ...ends);
    const stated = item.panels?.map((p) => ({ s0: p.from * FT, s1: p.to * FT }));
    for (const p of stated ?? []) if (!pieces.some((q) => p.s0 >= q.s0 - 1 && p.s1 <= q.s1 + 1 && p.s1 > p.s0)) bad("panel-opening", `the panel from ${dist(p.s0)} to ${dist(p.s1)} on wall ${w.id} isn't full height: an opening or the wall's end cuts it`, [w.id]);
    const use = stated ? stated.filter((p) => pieces.some((q) => p.s0 >= q.s0 - 1 && p.s1 <= q.s1 + 1 && p.s1 > p.s0)) : pieces;
    const story = settings.stories.find((s) => s.level === levelId);
    const said = new Set<string>();
    const construction = settings.constructions.find((c) => c.id === item.construction);
    const framing = framedWall(elements, shared.framing.get(w.id)?.[0], reads);
    if (spec.designed) continue;
    use.forEach((p) => {
      const pt = (u: number): Vec2 => ({ x: w.start.x + d.x * u, y: w.start.y + d.y * u });
      const [a, e] = [pt(p.s0), pt(p.s1)];
      const lengthIn = (p.s1 - p.s0) / IN;
      const beside = openings.filter((o) => Math.abs(o.centerMm + o.widthMm / 2 - p.s0) < 5 || Math.abs(o.centerMm - o.widthMm / 2 - p.s1) < 5);
      const alt = isAlternate(method) ? alternatePanel({ method, lengthIn, wallHeightFt: height / FT, beside: beside.map((o) => ({ widthFt: o.widthMm / FT, headFt: (o.sillMm + o.heightMm) / FT })), basis, story, stories, stated: item.alternate?.headerFt === undefined && framing ? withHeaderTop(item.alternate, framing, beside) : item.alternate }) : null;
      if (alt?.problem && alt.why && !said.has(alt.why)) { said.add(alt.why); find("error", `alternate-${alt.problem}`, `Line ${spec.id}, wall ${w.id}: ${alt.why}`, [w.id], { at: { x: (a.x + e.x) / 2, y: (a.y + e.y) / 2 }, line: spec.id }); }
      const clash = (q: { readonly wallId: string; readonly u0: number; readonly u1: number }) => q.wallId === w.id && Math.min(q.u1, p.s1) - Math.max(q.u0, p.s0) > 1;
      const over = shared.claimed.find(clash);
      const engineered = shared.engineered.find((g) => g.system !== basis.alsoDesigned?.lateral && clash(g));
      const elsewhere = over && over.line !== spec.id && !straight;
      if (over && !elsewhere) bad("panel-overlap", `the panel from ${dist(p.s0)} to ${dist(p.s1)} on wall ${w.id} overlaps another${over.line === spec.id ? "" : ` on line ${over.line}`}, and a length counts once`, [w.id]);
      else if (engineered) bad("engineered-too", `the panel from ${dist(p.s0)} to ${dist(p.s1)} on wall ${w.id} is a shear wall of lateral system ${engineered.system}. It counts in one of the two: take it out of one, say the line is designed, or say that system carries the whole load by itself (basis.alsoDesigned)`, [w.id, engineered.system]);
      const none = (why: string) => ({ counted: false, creditIn: 0, why, holds: 0 });
      const sized = over ? none(elsewhere ? `counts on line ${over.line} (R602.10.3)` : "overlaps another panel") : engineered ? none("an engineered shear wall") : alt ? { ...alt, holds: alt.counted ? 1 : 0 }
        : panelCredit({ method, lengthIn, wallHeightFt: height / FT, sdc: basis.seismic.sdc, ...(item.sides ? { sides: item.sides } : {}), ...(spec.minPanelIn ? { minPanelIn: spec.minPanelIn.in } : {}) });
      const framed = framing?.beside(beside, p.s0, p.s1) ?? null;
      const legFt = item.alternate?.headerFt ?? framing?.headerTopFt(beside) ?? height / FT;
      // The figures of R602.10.6: what is under it, across its opening and beside it.
      const narrow = isPortal(method) || method === "ABW" || method === "CS-G";
      const mate = beside.length > 0 && beside.every((o) => use.some((q) => q !== p && q.s1 - q.s0 >= (alt?.leastIn ?? Infinity) * IN - 0.5 && (Math.abs(o.centerMm - o.widthMm / 2 - q.s1) < 5 || Math.abs(o.centerMm + o.widthMm / 2 - q.s0) < 5)));
      const layout = mate ? "double" as const : "single" as const;
      const strict = isSdcD(basis.seismic.sdc) || isTownhouseC(basis);
      const footing = method === "ABW" || method === "PFH" ? shared.footings((level?.elevationMm ?? 0) + (profile ? Math.max(...profile.map((q) => q.baseMm)) : 0), { a, b: e }, beside.map((o) => ({ a: pt(o.centerMm - o.widthMm / 2), b: pt(o.centerMm + o.widthMm / 2) })), { x: -d.y, y: d.x }, reads) : null;
      const holds = construction?.details?.holdDowns;
      const details = !narrow ? [] : panelDetails({
        method, stated: construction, alternate: item.alternate, framed, basis, stories: shared.stories, strict, openingFt: beside.length ? Math.max(...beside.map((o) => o.widthMm)) / FT : null, lengthIn, layout, footing,
        over: wallBelow(elements, settings, levelId, { x: (a.x + e.x) / 2, y: (a.y + e.y) / 2 }), anchor: method === "ABW" || method === "PFH" ? anchorRead(elements, holds?.anchor, [a, e], reads) : NO_ANCHOR, farAnchor: method === "PFH" && layout === "single" ? anchorRead(elements, holds?.farAnchor, beside.map((o) => pt(o.centerMm + o.widthMm / 2 <= p.s0 + 5 ? o.centerMm - o.widthMm / 2 : o.centerMm + o.widthMm / 2)), reads) : NO_ANCHOR,
      });
      const checks = [...panelConstruction({ strict, layout, footing, method, stated: construction, framed, sdc: basis.seismic.sdc, storyAbove: story ? story.supports !== "roof" : false, legFt, lengthIn, besideOpening: beside.length > 0 }), ...headerTop(item.alternate, framing, beside), ...(method === "BV-WSP" ? veneerHoldDown(item.alternate) : []), ...details, ...panelConnections({ method, stated: item.connection, sdc: basis.seismic.sdc })];
      const wrong = checks.filter((k) => k.status === "not_met" || (k.status === "missing" && needsConstruction(method)));
      const say = (k: PanelCheck) => (k.status === "missing" ? `${k.what}: ${k.have ?? "not stated"}` : `${k.what}: ${k.have}, and the least is ${k.need}`);
      const built = sized.counted && wrong.length ? { ...none(`its construction: ${wrong.slice(0, 3).map(say).join("; ")}${wrong.length > 3 ? `; and ${wrong.length - 3} more` : ""}`), counted: false } : sized;
      if (built !== sized && built.why && !said.has(built.why)) {
        said.add(built.why);
        find("error", "panel-details", `Line ${spec.id}, wall ${w.id}: its ${method} panel doesn't count as built. ${wrong.slice(0, 3).map(say).join("; ")}${wrong.length > 3 ? `; and ${wrong.length - 3} more` : ""} (${[...new Set(wrong.slice(0, 3).map((k) => k.clause))].join(", ")})`, [w.id], { at: { x: (a.x + e.x) / 2, y: (a.y + e.y) / 2 }, line: spec.id });
      }
      if (sized.counted && !needsConstruction(method) && checks.some((k) => k.status === "missing")) unstated.add(method);
      // On an angled wall it counts for its length along the line.
      const c = straight ? built : { ...built, creditIn: built.creditIn * share, why: built.counted ? `at an angle: counts its ${dist(built.creditIn * share * IN)} along the line (R602.10.3)` : built.why };
      if (c.counted) shared.claimed.push({ wallId: w.id, u0: p.s0, u1: p.s1, line: spec.id });
      if (isPortal(method)) portals.push({ at: panels.length, layout, source: construction?.source, far: beside.map((o) => (Math.abs(o.centerMm + o.widthMm / 2 - p.s0) < 5 ? o.centerMm - o.widthMm / 2 : o.centerMm + o.widthMm / 2)) });
      if (narrow && framed?.endDrawn && construction?.posts && framed.endDrawn < construction.posts.atEnd) find("warning", "posts-drawn", `Line ${spec.id}, wall ${w.id}: ${construction.posts.atEnd} studs are stated at the panel's far end and ${framed.endDrawn} drawn there. The framing doesn't draw a doubled one: check it`, [w.id], { at: { x: (a.x + e.x) / 2, y: (a.y + e.y) / 2 }, line: spec.id });
      panels.push({
        key: `${spec.id}-${w.id}-${panels.filter((q) => q.wallId === w.id).length + 1}`, u0: p.s0, u1: p.s1, checks, standing: standing(method, item.alternate, construction?.source, alt?.problem ?? null, sized.counted, checks, item.connection?.source),
        alternate: alt ? { stated: item.alternate ?? null, leastIn: alt.leastIn, openingMm: beside.length ? Math.max(...beside.map((o) => o.widthMm)) : null, problem: alt.problem, openingAt: [...new Set(beside.map((o) => (o.centerMm < p.s0 ? "a" as const : "b" as const)))], footing } : null, lineId: spec.id, wallId: w.id, method, a, b: e,
        t0: Math.min(along(frame, a), along(frame, e)), t1: Math.max(along(frame, a), along(frame, e)), lengthMm: p.s1 - p.s0, creditMm: c.creditIn * IN, counted: c.counted, why: c.why, holds: c.holds,
      });
    });
  }
  // A portal frame leans on what is across its opening: its other leg, or the panel its figure puts there. Read once every panel is known.
  // One that falls takes what leans on it too, so read them again until none falls.
  const standingNow = [...panels];
  let across0: { readonly at: number; readonly from: string | undefined; readonly row: PanelCheck | null }[];
  let fell: boolean;
  do {
    fell = false;
    // Each frame is read as if it stood itself: only what is across from it can have fallen.
    across0 = portals.map(({ at, far, layout, source: from }) => ({ at, from, row: farSide(standingNow, at, far, layout, panels[at]?.counted ?? false) }));
    for (const { at, row } of across0) {
      const p = standingNow[at];
      if (p?.counted && row && row.status !== "met") { standingNow[at] = { ...p, counted: false }; fell = true; }
    }
  } while (fell);
  for (const { at, from, row } of across0) {
    const p = panels[at];
    if (!p || !row) continue;
    const checks = [...p.checks, row];
    const drops = p.counted && row.status !== "met";
    const stated = p.alternate?.stated ?? undefined;
    panels[at] = { ...p, checks, standing: standing(p.method, stated, from, p.alternate?.problem ?? null, p.standing.geometry === "checked", checks), ...(drops ? { counted: false, creditMm: 0, holds: 0, why: `its construction: ${row.what}: ${row.have}, and the least is ${row.need}` } : {}) };
    if (drops) find("error", "panel-details", `Line ${spec.id}, wall ${p.wallId}: its ${p.method} panel doesn't count as built. ${row.what}: ${row.have}, and the least is ${row.need} (${row.clause})`, [p.wallId], { at: { x: (p.a.x + p.b.x) / 2, y: (p.a.y + p.b.y) / 2 }, line: spec.id });
  }
  if (unstated.size) shared.unstated.push({ line: spec.id, methods: [...unstated] });
  if (!perp.length || !levelId) return { laid: null, reads };
  if ((methods.has("CS-WSP") || methods.has("CS-SFB")) && !spec.minPanelIn && !spec.designed) bad("continuous-least", "state minPanelIn: a continuously sheathed panel's least length turns on the opening beside it (Table R602.10.5)", []);
  panels.sort((a, b) => a.t0 - b.t0);
  return { laid: { spec, frame, levelId, at: place(perp), lo, hi, panels, perp, methods: [...methods], thick, solid, topFt }, reads };
}

interface Shared { readonly unstated: { readonly line: string; readonly methods: readonly BracingMethod[] }[]; readonly framing: ReadonlyMap<string, readonly BimElement[]>; readonly footings: ReturnType<typeof footingFinder>; readonly stories: number; readonly claimed: { readonly wallId: string; readonly u0: number; readonly u1: number; readonly line: string }[]; readonly engineered: readonly { readonly wallId: string; readonly u0: number; readonly u1: number; readonly system: string }[] }
/** R602.10.1.4. */
const MAX_ANGLED_FT = 8;

/** The stretches the model's engineered lateral systems count as shear walls. */
function engineeredWalls(elements: Elements, depends: Set<string>): Shared["engineered"] {
  return lateralSystems(elements).flatMap((el) => {
    depends.add(el.id);
    return (lateralSystemOf(elements, el)?.segments ?? []).filter((g) => g.counted).flatMap((g) => {
      const w = elements[g.wallId];
      if (w?.kind !== "wall") return [];
      const u = (p: Vec2) => Math.hypot(p.x - w.start.x, p.y - w.start.y);
      return [{ wallId: w.id, u0: Math.min(u(g.a), u(g.b)), u1: Math.max(u(g.a), u(g.b)), system: el.id }];
    });
  });
}

/** A line designed instead: its lateral system has its walls, and what that system checks holds. */
function designed(elements: Elements, spec: WallBracingLine, depends: Set<string>, say: Say): void {
  const d = spec.designed;
  if (!d) return;
  if (!d.lateral) { say("warning", "design-elsewhere", `designed elsewhere (${d.source}). Nothing here checks it`); return; }
  depends.add(d.lateral);
  const el = elements[d.lateral];
  const read = el ? lateralSystemOf(elements, el) : null;
  if (!read) { say("error", "design-missing", `it is designed by ${d.lateral}, and that isn't a lateral system in the model`); return; }
  for (const id of read.dependsOn) depends.add(id);
  const has = new Set(read.lines.flatMap((x) => x.walls));
  const missing = spec.walls.filter((w) => !has.has(w.wall));
  if (missing.length) say("error", "design-walls", `it is designed by ${d.lateral}, which doesn't have wall ${missing.map((w) => w.wall).join(", ")}`);
  const open = read.capacity.filter((c) => c.status !== "ok").length + read.findings.filter((f) => f.severity === "error").length;
  if (open || !read.capacity.length) say("error", "design-open", `its design in ${d.lateral} isn't complete: ${read.capacity.length ? `${open} checks or findings are over or open` : "it checks no capacity"}. Read structural.lateralSystemOf`);
}

interface FramedWall { headerTopFt(beside: readonly FramingOpeningInput[]): number | null; beside(openings: readonly FramingOpeningInput[], from: number, to: number): FramedBeside }
/** What the wall's framing set shows, or null without one. */
function framedWall(elements: Elements, set: BimElement | undefined, reads: string[]): FramedWall | null {
  const read = set ? wallFramingOf(elements, set) : null;
  if (!set || !read?.members.length) return null;
  reads.push(set.id);
  const { studSize, studSpacingMm } = read.settings.settings;
  const headers = (openings: readonly FramingOpeningInput[]) => openings.flatMap((o) => read.members.filter((m) => m.role === "header" && m.openingId === o.id));
  return {
    headerTopFt: (openings) => { const tops = headers(openings).map((m) => m.z1 / FT); return tops.length ? Math.max(...tops) : null; },
    beside(openings, from, to) {
      const label = headers(openings)[0];
      const size = label ? headerOf(label.assembly ?? label.size) : null;
      const studs = openings.map((o) => read.members.filter((m) => m.openingId === o.id && (m.role === "king_stud" || m.role === "jack_stud") && ((m.u0 + m.u1) / 2 > o.centerMm) === (from >= o.centerMm)));
      const posts = studs.map((s) => s.length);
      const least = (role: "king_stud" | "jack_stud") => (studs.length ? Math.min(...studs.map((s) => s.filter((m) => m.role === role).length)) : null);
      // Every jack runs up to the header's underside, and the header out over it.
      const bears = openings.map((o, i) => { const head = read.members.find((m) => m.role === "header" && m.openingId === o.id); const jacks = studs[i]?.filter((m) => m.role === "jack_stud") ?? []; return head ? jacks.length > 0 && jacks.every((j) => Math.abs(j.z1 - head.z0) <= 1 && head.u0 <= j.u0 + 1 && head.u1 >= j.u1 - 1) : null; });
      const designs = openings.flatMap((o) => { const r = headerDesignOf(elements, set.id, o.id, reads); return r ? [r] : []; });
      // Full-height studs standing together at the edge away from the opening.
      const start = openings.some((o) => o.centerMm > from) || !openings.length;
      const tall = read.members.filter((m) => ["stud", "end_stud", "corner_stud", "king_stud"].includes(m.role) && m.u0 >= from - 1 && m.u1 <= to + 1).sort((m, q) => (start ? m.u0 - q.u0 : q.u1 - m.u1));
      let endDrawn = 0;
      for (const [i, m] of tall.entries()) { const last = tall[i - 1]; if (last && Math.abs(start ? m.u0 - last.u1 : last.u0 - m.u1) > 3) break; endDrawn = i + 1; }
      return {
        endDrawn,
        header: size ? { widthIn: (size.plies * size.lumber.thicknessMm) / IN, depthIn: size.lumber.depthMm / IN, label: size.label } : null,
        studSize: studSize?.label ?? null, studSpacingIn: studSpacingMm ? studSpacingMm / IN : null, atOpening: posts.length ? Math.min(...posts) : null,
        jacks: least("jack_stud"), kings: least("king_stud"), jacksBear: bears.some((b) => b === false) ? false : bears.length && bears.every((b) => b === true) ? true : null, headerDesign: designs.find((r) => !r.ok) ?? designs[0] ?? null,
      };
    },
  };
}
/** What stands across a portal frame's opening. Method PFH with one leg has a post there, and its hold-down is a row of its own. */
function farSide(panels: readonly BracedPanel[], at: number, far: readonly number[], layout: "single" | "double", counts: boolean): PanelCheck | null {
  const p = panels[at];
  if (!p || !counts || (layout === "single" && p.method === "PFH")) return null;
  const found = far.map((u) => panels.find((q) => q !== p && q.wallId === p.wallId && (Math.abs(q.u0 - u) < 5 || Math.abs(q.u1 - u) < 5)));
  const right = (q: BracedPanel | undefined) => !!q?.counted && (layout === "double" ? q.method === p.method : p.method === "PFG" ? !isContinuous(q.method) && !isAlternate(q.method) : isContinuous(q.method));
  const wrong = found.find((q) => !right(q));
  const ok = found.length > 0 && found.every(right);
  return {
    group: "geometry", key: "far-side", what: "across the opening", need: layout === "double" ? "the frame's other leg, and it counts" : p.method === "PFG" ? "a second leg, or an intermittent braced panel" : "a second leg, or a continuously sheathed panel",
    have: ok ? `${found[0]?.method ?? ""}, counted` : wrong ? `${wrong.method}, ${wrong.counted ? "another kind" : "not counted"}` : "no panel", from: "model", status: ok ? "met" : "not_met",
    clause: p.method === "PFH" ? "Figure R602.10.6.2" : p.method === "PFG" ? "Figure R602.10.6.3" : "Figure R602.10.6.4",
  };
}
const withHeaderTop = (stated: AlternatePanelBasis | undefined, framing: FramedWall, beside: readonly FramingOpeningInput[]): AlternatePanelBasis | undefined => { const top = framing.headerTopFt(beside); return top === null ? stated : { ...stated, headerFt: top }; };
/** The stated header top against the one framed. */
function headerTop(stated: AlternatePanelBasis | undefined, framing: FramedWall | null, beside: readonly FramingOpeningInput[]): readonly PanelCheck[] {
  const top = framing?.headerTopFt(beside) ?? null;
  if (top === null || stated?.headerFt === undefined) return [];
  return [{ group: "geometry", key: "header-top", what: "header top", need: `${stated.headerFt.toFixed(2)} ft as stated`, have: `${top.toFixed(2)} ft as framed`, from: "model", status: Math.abs(top - stated.headerFt) <= 0.05 ? "met" : "not_met", clause: "Table R602.10.5" }];
}
function veneerHoldDown(stated: AlternatePanelBasis | undefined): readonly PanelCheck[] {
  const h = stated?.holdDown;
  const base = { group: "capacity", key: "veneer-hold-down", what: "hold-down", clause: "Table R602.10.6.5.4" } as const;
  if (!h && stated?.noHoldDown) return [{ ...base, need: "none, as stated", have: "none", from: "stated", status: "met" }];
  return [{ ...base, need: h ? `${h.needLb} lb` : "the table's force", have: h ? `${h.haveLb} lb` : null, from: h ? "stated" : null, status: h ? (h.haveLb >= h.needLb ? "met" : "not_met") : "missing" }];
}

function standing(m: BracingMethod, a: AlternatePanelBasis | undefined, source: string | undefined, problem: AlternatePanel["problem"], sized: boolean, checks: readonly PanelCheck[], connected?: string): PanelStanding {
  const of = (group: PanelCheck["group"]) => { const g = checks.filter((k) => k.group === group); return g.some((k) => k.status === "not_met") ? "fails" as const : g.some((k) => k.status === "missing") ? "not_verified" as const : "checked" as const; };
  const devices = [...(a?.holdDown ? [a.holdDown] : []), ...(a?.strap ? [a.strap] : [])];
  const wants = (m === "ABW" || m === "PFH" || m === "BV-WSP" ? 1 : 0) + (m === "PFH" || m === "PFG" || m === "CS-PF" ? 1 : 0);
  const capacity = !wants ? "not_applicable" as const : devices.some((d) => d.haveLb < d.needLb) || of("capacity") === "fails" ? "fails" as const : (devices.length < wants && !a?.noHoldDown) || of("capacity") === "not_verified" ? "not_verified" as const : problem ? "not_verified" as const : "checked" as const;
  return {
    geometry: (sized || problem === "inputs") && of("geometry") !== "fails" ? "checked" : "fails", detailing: of("detailing"), capacity,
    byEngineer: [...(source ? [`construction (${source})`] : []), ...(connected ? [`connections and support (${connected})`] : []), ...(a?.holdDown ? [`hold-down force and device (${a.holdDown.source})`] : []), ...(a?.strap ? [`strap force and strap (${a.strap.source})`] : [])],
    notVerified: notVerified(m, connected !== undefined),
  };
}

/** R602.9, R602.10.10 and R602.10.10.3 on one line of cripple walls. False where its length can't be worked out. */
function crippleWalls(elements: Elements, shared: Shared, l: Laid, laid: readonly Laid[], c: NonNullable<WallBracingStory["cripple"]>, strict: boolean, sdc: WallBracingBasis["seismic"]["sdc"], say: Say): boolean {
  const heightIn = l.topFt * 12;
  if (!c.continuousFoundation) say("error", "cripple-foundation", "its cripple walls stand on a continuous foundation (R602.9)");
  if (heightIn < 14 && !c.lowWallAs) say("error", "cripple-low", `its cripple wall is ${heightIn.toFixed(0)} in high. Under 14 in it is sheathed end to end or solid blocked (R602.9): state lowWallAs`);
  if (heightIn > 48.05 && !c.asStory) { say("error", "cripple-story", `its cripple wall is ${heightIn.toFixed(0)} in high. Over 48 in the whole line counts as a story (R602.10.10.3): say asStory, with what that story carries`); return false; }
  if (heightIn > 48.05) say("info", "cripple-studs", "a cripple wall over 4 ft has the studs of one more story (R602.9). Size them so");
  if (c.asStory) return true;
  if (strict && l.methods.some((m) => m !== "WSP" && m !== "CS-WSP")) { say("error", "cripple-method", `Method ${l.methods.join(" and ")} on a cripple wall: in this seismic design category only WSP or CS-WSP (R602.10.10.1)`); return false; }
  if (sdc === "D2") say("info", "cripple-d2", "in SDC D2 its length is Table R602.10.3(3)'s own row for a cripple wall. The 1.15 of R602.10.10 is put on it too: R602.10.10.2 can be read either way, and this is the longer length");
  const z = (id: string) => { const e = elements[id]; return e?.kind === "level" ? e.elevationMm : 0; };
  const above = laid.filter((o) => z(o.levelId) > z(l.levelId) && Math.abs(across(l.frame, o.frame.u)) < 0.02 && Math.abs(o.at - l.at) <= MAX_OFFSET_FT * FT).sort((p, q) => z(p.levelId) - z(q.levelId))[0];
  if (!above) say("warning", "cripple-above", "no braced wall line stands over its cripple walls within 4 ft, so its method and length can't be compared with the wall above (R602.10.10)");
  else {
    if (!strict && sdc !== "D2" && l.methods.some((m) => !above.methods.includes(m))) say("error", "cripple-method", `Method ${l.methods.join(" and ")} under ${above.methods.join(" and ")}: a cripple wall is braced by the method of the wall above (R602.10.10)`);
    if (sdc !== "D2" && above.spec.wind && l.spec.wind && l.spec.wind.ft < above.spec.wind.ft - 0.005) say("error", "cripple-length", `its table length is ${l.spec.wind.ft} ft and line ${above.spec.id} above has ${above.spec.wind.ft} ft. It takes the wall above's, times 1.15 (R602.10.10)`);
    const stud = (o: Laid) => { const set = shared.framing.get(o.spec.walls[0]?.wall ?? "")?.[0]; return set ? wallFramingOf(elements, set)?.settings.settings.studSize ?? null : null; };
    const [low, up] = [stud(l), stud(above)];
    if (low && up && low.depthMm < up.depthMm - 1) say("error", "cripple-studs", `its studs are ${low.label} under ${up.label}: a cripple wall's are no smaller than the studs above (R602.9)`);
  }
  return true;
}

/** Where the line is drawn: the middle of its walls, so one 4 ft from it either way is on it. */
const place = (perp: readonly number[]): number => (Math.min(...perp) + Math.max(...perp)) / 2;

/** R602.10.1.2: walls within 4 ft of the line, and at most two thirds of the length needed to one side. */
function offLine(l: Laid, requiredFt: number, say: Say, dist: (mm: number) => string): void {
  const spread = Math.max(...l.perp) - Math.min(...l.perp);
  if (spread / 2 > MAX_OFFSET_FT * FT + 1) say("error", "offset", `its walls are ${dist(spread)} apart across it. Each is within 4 ft of one line, so 8 ft at most (R602.10.1.2)`);
  else if (spread > 25) {
    const side = (sign: 1 | -1) => l.panels.filter((p) => sign * (across(l.frame, p.a) - l.at) > 1).reduce((s, p) => s + p.creditMm, 0) / FT;
    const most = Math.max(side(1), side(-1));
    // Only the panels the line needs are held to it: enough on the lighter side for a third of the length.
    const lighter = Math.min(side(1), side(-1));
    if (lighter < requiredFt / 3 - 0.005) say("error", "one-side", `${most.toFixed(1)} ft of its bracing is on one side of it and ${lighter.toFixed(1)} ft on the other. At most two thirds of the ${requiredFt.toFixed(1)} ft needed may be on one side (R602.10.1.2)`);
  }
}

/** The line crossing at an end, and where along it the corner is. */
interface Corner { readonly line: Laid; readonly on: number }
/** Full-height wall standing at a corner, on one side of it. */
const wallAt = (own: Laid, corner: number): number => Math.max(0, ...own.solid.filter(([p, q]) => Math.min(Math.abs(p - corner), Math.abs(q - corner)) <= own.thick + 25 || (p < corner && q > corner)).map(([p, q]) => q - p));
/** R602.10.2.2.1 exception 1 at a corner whose panel stands back from it: the 24 in panel each side as the walls are drawn, or the stated hold-down. */
function heldCorner(l: Laid, t: number, round: Corner | undefined, ends: NonNullable<WallBracingLine["ends"]>, say: Say, dist: (mm: number) => string): void {
  if (ends.as === "hold_down") {
    if (ends.holdDownLb === undefined) say("warning", "end-hold-down", `state its end hold-downs' allowable load (holdDownLb): R602.10.2.2.1 exception 1 asks for ${CORNER_HOLD_DOWN_LB} lb`, t);
    else if (ends.holdDownLb < CORNER_HOLD_DOWN_LB) say("error", "end-hold-down", `its end hold-downs are ${ends.holdDownLb} lb, under the ${CORNER_HOLD_DOWN_LB} lb of R602.10.2.2.1 exception 1`, t);
    return;
  }
  const here = wallAt(l, t);
  const there = round ? wallAt(round.line, round.on) : null;
  if (here < CORNER_PANEL_IN * IN - 1 || (there !== null && there < CORNER_PANEL_IN * IN - 1)) say("error", "corner-return", `its corner has ${dist(here)} of full-height wall on this side and ${there === null ? "none read" : dist(there)} round it. The panel each side is 24 in at least (R602.10.2.2.1 exception 1)`, t);
  else if (there === null) say("warning", "corner-return", "no braced wall line is stated round its corner, so the 24 in panel there wasn't checked (R602.10.2.2.1 exception 1)", t);
}

/** R602.10.2.2 and R602.10.2.3: how many panels, how far from the ends and from each other. */
function locations(l: Laid, from: number, to: number, sdc: Parameters<typeof panelCredit>[0]["sdc"], mostBetweenFt: number, say: Say, dist: (mm: number) => string, round: readonly [Corner?, Corner?]): void {
  const on = l.panels.filter((p) => p.counted);
  const first = on[0];
  if (!first) { say("error", "no-panels", `no panel counts${l.panels[0]?.why ? `: ${l.panels[0].why}` : ""}`); return; }
  if (on.reduce((n, p) => n + p.holds, 0) < 2 && ((to - from) / FT > 16 + 0.01 || first.lengthMm < 48 * IN - 1)) say("error", "panel-count", (to - from) / FT > 16.01 ? "a line over 16 ft has at least two panels (R602.10.2.3)" : "one panel does only if it is 48 in or longer (R602.10.2.3)");
  const last = on.reduce((m, p) => (p.t1 > m.t1 ? p : m), first);
  const gaps: readonly (readonly [number, number, BracingMethod, Corner?])[] = [[first.t0 - from, from, first.method, round[0]], [to - last.t1, to, last.method, round[1]]];
  const atEnd = l.thick + 25;
  for (const [gap, t, method, corner] of gaps) {
    if (gap > MAX_FROM_END_FT * FT + 1) say("error", "end-distance", `its nearest panel starts ${dist(gap)} from the end, over the 10 ft of R602.10.2.2`, t);
    // R602.10.2.2.1 exception 2: these may stand back from the end as they are.
    else if (gap > atEnd && isSdcD(sdc) && method !== "ABW" && method !== "PFH" && !(method === "BV-WSP" && l.spec.walls.some((w) => w.alternate?.holdDown))) {
      if (method !== "WSP" && method !== "BV-WSP" && !isContinuous(method)) say("error", "end-panel", `no panel at its end, ${dist(gap)} short: this seismic design category wants one there (R602.10.2.2.1)`, t);
      else if (!l.spec.ends) say("error", "end-panel", `its nearest panel is ${dist(gap)} from the end. In SDC D that needs a 24 in panel each side of the corner, or an 1,800 lb hold-down (R602.10.2.2.1 exception 1): state which`, t);
      else heldCorner(l, t, corner, l.spec.ends, say, dist);
    }
  }
  let reach = first.t1;
  for (const p of on.slice(1)) {
    if (p.t0 - reach > mostBetweenFt * FT + 1) say("error", "panel-gap", `${dist(p.t0 - reach)} between panels, over the ${mostBetweenFt} ft of ${mostBetweenFt < MAX_BETWEEN_PANELS_FT ? "R602.10.10.1" : "R602.10.2.2"}`, (p.t0 + reach) / 2);
    reach = Math.max(reach, p.t1);
  }
}
