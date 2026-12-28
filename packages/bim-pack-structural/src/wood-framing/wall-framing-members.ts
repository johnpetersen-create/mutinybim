// SPDX-License-Identifier: Apache-2.0
/**
 * The members of one wood-framed wall: its studs, plates, headers, kings,
 * jacks, sills and cripples, worked out from the wall. This is the pure part: one straight wall's geometry and the
 * framing settings in, the members it is framed with and what could not be
 * framed out. Nothing here reads the model, and nothing here is a design
 * check: every size, spacing, ply count and the bearing classification come
 * from the engineer's settings, and the result says only where the pieces go.
 *
 * Frame of reference: `u` along the wall from its start (mm), `v` across it
 * from its centre line (positive to the left of start → end), `z` up from the
 * wall's base (mm). Every member is an axis-aligned box in that frame, so a
 * caller turns the whole wall into plan with one rotation.
 *
 * Conventions, each stated in the read as an assumption:
 * - The framing is centred on the wall's centre line.
 * - The wall's openings are the rough openings: the framing clears the cut the model makes.
 * - One bottom plate; one or two top plates; studs between them.
 * - Common studs at whole multiples of the spacing from the layout origin (the wall's start, or its end), centre to centre.
 * - At an opening: kings (full height) outside jacks (plate to header), a header on the jacks, a sill under a window,
 *   cripples above the header and below the sill on the common layout.
 * - A corner of two framed walls at a right angle: the through wall runs to the other's outer framing face and doubles
 *   its end stud; the butting wall stops at the through wall's inner face. With two top plates the butting wall's upper
 *   plate laps over the through wall. A tee works the same way, with two backing studs in the through wall.
 * - Every opening's rough opening stays clear of common studs, whether it is framed, skipped or refused, and a door's
 *   cuts the bottom plate. An opening that is not framed makes the result incomplete, and incomplete framing is never
 *   saved as complete framing.
 * - Corner and tee details, plate splices, fixture backing and beam pockets are framed only where stated: see
 *   wall-framing-details.ts.
 * - A header of several plies is that many members, one per ply, so a cut list counts the pieces to cut.
 */

/** Dressed lumber in mm: thickness (the narrow face) and depth (the wide face). */
import { lengthText, type UnitSystem } from "@permitzip/bim-kernel";
import type { FramingDetails } from "./wall-framing-details";

export interface Lumber {
  readonly label: string;
  readonly thicknessMm: number;
  readonly depthMm: number;
}

export type FramingRole =
  | "bottom_plate"
  | "top_plate"
  | "stud"
  | "end_stud"
  | "corner_stud"
  | "tee_backing"
  | "king_stud"
  | "jack_stud"
  | "pack_stud"
  | "header"
  | "sill"
  | "cripple"
  | "backing"
  | "pocket_stud";

export const isUprightRole = (role: FramingRole): boolean => role === "stud" || role === "end_stud" || role === "corner_stud" || role === "tee_backing" || role === "king_stud" || role === "jack_stud" || role === "pack_stud" || role === "pocket_stud" || role === "cripple";

export interface FramingMember {
  /** Stable within one wall: built from roles, layout index and opening ids, never from list order. */
  readonly key: string;
  readonly role: FramingRole;
  /** The lumber it is cut from ("2x6"; a header "2-2x10"). */
  readonly size: string;
  /** The opening it frames, when it frames one. */
  readonly openingId?: string;
  /** A ply of a built-up member: the whole ("2-2x10"), and which ply this is (1-based). */
  readonly assembly?: string;
  readonly ply?: number;
  /** Cut length along the member's own axis, mm. */
  readonly lengthMm: number;
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
  readonly z0: number;
  readonly z1: number;
  /** Under a sloped top: its top at u0 and at u1 (`z1` is the higher). Its bottom is level, or `dropMm` below its top for a sloped plate. */
  readonly tops?: readonly [number, number];
  readonly dropMm?: number;
}

export type FindingSeverity = "error" | "warning" | "info";

export interface FramingFinding {
  readonly code: string;
  readonly severity: FindingSeverity;
  readonly message: string;
  readonly openingId?: string;
  /**
   * What the finding is about within its code, when one framing set can report the same code more than once: the
   * wall end ("start" or "end"), or the wall meeting it at a tee ("tee:<wall id>"). An opening's findings are told
   * apart by `openingId`. Stable across reads, never a list position, so a check's finding keeps its id.
   */
  readonly subject?: string;
  /** True when what it reports leaves framing out (an opening, a corner, a backing): the framing is then incomplete. Every error does too. */
  readonly incomplete?: boolean;
}

/** Framing is complete when nothing reported left any of it out. */
export function isComplete(findings: readonly FramingFinding[]): boolean {
  return !findings.some((f) => f.severity === "error" || f.incomplete === true);
}

export interface FramingOpeningInput {
  readonly id: string;
  /** "door", "window" or another opening type. */
  readonly type: string;
  readonly mark: string;
  /** Centre along the wall from its start, mm. */
  readonly centerMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  /** Bottom of the opening above the wall's base, mm. */
  readonly sillMm: number;
  /** True when the model gave no sill and the opening is drawn at the model's default. */
  readonly sillDefaulted: boolean;
}

/** What one end of the wall meets, as the framing sees it. */
export type FramingEnd =
  | { readonly kind: "free" }
  /** Runs through a corner: extend by `extendMm` past the end point and double the end stud. */
  | { readonly kind: "through"; readonly otherId: string; readonly extendMm: number; readonly lapGapMm: number }
  /** Butts into another wall: stop `trimMm` short of the end point. `lapMm`: how far the upper top plate runs on past the trimmed end. */
  | { readonly kind: "butt"; readonly otherId: string; readonly trimMm: number; readonly lapMm: number; readonly otherFramed: boolean }
  /** Something this layout does not frame (an angle, three walls at one point): framed to the end point with nothing else. */
  | { readonly kind: "unsupported"; readonly reason: string };

/** Another wall's end on this wall's face. */
export interface FramingTee {
  readonly otherId: string;
  /** Where the other wall's centre line meets this one, from this wall's start, mm. */
  readonly atMm: number;
  /** The other wall's framing depth, mm: the backing studs sit either side of it. */
  readonly otherDepthMm: number;
  /** False when the other wall has no framing settings: no backing, a note. */
  readonly otherFramed: boolean;
  /** Set when the other wall is steel: nothing laps over this wall's plates, so they run through. */
  readonly noLap?: true;
  /** Set when the other wall meets at something other than a right angle: no backing, the framing is incomplete. */
  readonly unsupported?: string;
}

export interface OpeningOverride {
  readonly headerSize?: string;
  readonly jacksPerSide?: number;
  readonly kingsPerSide?: number;
  readonly sillPlies?: number;
  /** Leave this opening unframed: no members of its own, its rough opening kept clear, and the framing reported incomplete. */
  readonly skip?: boolean;
}

/** A stud pack put under a concentrated load: a girder's end, a post above, a ridge beam's post. */
export interface StudPack {
  readonly id: string;
  /** Its centre along the wall from the wall's start, mm. */
  readonly atMm: number;
  /** Studs side by side, each the wall's stud size. */
  readonly plies: number;
}

export interface FramingSettings {
  readonly studSize: Lumber | null;
  readonly studSpacingMm: number | null;
  readonly topPlates: 1 | 2 | null;
  readonly bearing: "bearing" | "non_bearing" | null;
  readonly headerSize: string | null;
  readonly jacksPerSide: number | null;
  /** Drafting conventions with stated defaults. */
  readonly kingsPerSide: number;
  readonly sillPlies: number;
  readonly layoutFrom: "start" | "end";
  readonly openings: Readonly<Record<string, OpeningOverride>>;
  /** Stud packs under concentrated loads. Left out when there are none. */
  readonly packs?: readonly StudPack[];
  /** Stated corner, tee, splice, backing and pocket details. Left out when there are none. */
  readonly details?: FramingDetails;
}

/** Which side of the wall (1 left, -1 right, looking from its start) each wall it meets is on. */
export interface MeetingSides { readonly start?: 1 | -1; readonly end?: 1 | -1; readonly tees: Readonly<Record<string, 1 | -1>> }

export interface FramingInput {
  readonly lengthMm: number;
  readonly heightMm: number;
  readonly thicknessMm: number;
  readonly openings: readonly FramingOpeningInput[];
  readonly start: FramingEnd;
  readonly end: FramingEnd;
  readonly tees: readonly FramingTee[];
  readonly settings: FramingSettings;
  /** Read only by the stated corner and tee details that lie against one face. */
  readonly sides?: MeetingSides;
  /** The model's units, for lengths in findings and assumptions. Imperial when absent, as the kernel defaults. */
  readonly unitSystem?: UnitSystem;
}

export interface FramingResult {
  readonly members: readonly FramingMember[];
  readonly findings: readonly FramingFinding[];
  /** False when any finding left framing out: see {@link isComplete}. */
  readonly complete: boolean;
  /** The conventions this result rests on, in words, for the read and the PR reviewer. */
  readonly assumptions: readonly string[];
}

const EPS = 0.5;
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Dressed sizes of nominal 2x lumber, inches (PS 20 dry): the same list the wood truss reads. */
const DRESSED_IN: Readonly<Record<string, number>> = { 2: 1.5, 3: 2.5, 4: 3.5, 6: 5.5, 8: 7.25, 10: 9.25, 12: 11.25 };

/** "2x6" as dressed lumber, or null. */
export function lumberOf(label: string): Lumber | null {
  const m = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(label);
  if (!m) return null;
  const [, x = "", y = ""] = m;
  const a = DRESSED_IN[x];
  const b = DRESSED_IN[y];
  if (a === undefined || b === undefined || a > b) return null;
  return { label: `${x}x${y}`, thicknessMm: a * 25.4, depthMm: b * 25.4 };
}

/** The nominal name of a dressed size in inches ("2x10" for 1.5 x 9.25), or null when no sawn size is that big. */
export function nominalOf(thicknessIn: number, depthIn: number): string | null {
  const name = (inches: number) => Object.keys(DRESSED_IN).find((k) => Math.abs((DRESSED_IN[k] ?? 0) - inches) < 0.005);
  const [a, b] = [name(Math.min(thicknessIn, depthIn)), name(Math.max(thicknessIn, depthIn))];
  return a && b ? `${a}x${b}` : null;
}

/** A header size: "2-2x10" (plies-lumber) or "4x10" / "2x10" (one piece). Null when it is neither. */
export function headerOf(label: string): { readonly plies: number; readonly lumber: Lumber; readonly label: string } | null {
  const m = /^\s*(\d+)\s*-\s*(\d+\s*[x×]\s*\d+)\s*$/i.exec(label);
  if (m) {
    const plies = Number(m[1]);
    const lumber = lumberOf(m[2] ?? "");
    return lumber && plies >= 1 && plies <= 4 ? { plies, lumber, label: `${plies}-${lumber.label}` } : null;
  }
  const one = lumberOf(label);
  return one ? { plies: 1, lumber: one, label: one.label } : null;
}

/** The required settings that are not stated, in words (empty when framing can run). */
export function missingSettings(s: FramingSettings, hasOpenings: boolean): string[] {
  const out: string[] = [];
  if (!s.studSize) out.push("stud size (struct.framing_stud_size, for example 2x6)");
  if (!s.studSpacingMm) out.push("stud spacing (struct.framing_stud_spacing_mm)");
  if (!s.topPlates) out.push("number of top plates (struct.framing_top_plates, 1 or 2)");
  if (!s.bearing) out.push("bearing classification (struct.framing_bearing: bearing or non_bearing), stated by the engineer");
  if (hasOpenings && s.jacksPerSide === null) out.push("jack studs per side of each opening (struct.framing_jacks_per_side)");
  return out;
}

interface Box {
  u0: number;
  u1: number;
  z0: number;
  z1: number;
}

/** Frame one wall. Never throws: what cannot be framed is a finding. */
export function frameWall(input: FramingInput): FramingResult {
  const s = input.settings;
  const len = (mm: number) => lengthText(mm, input.unitSystem);
  const findings: FramingFinding[] = [];
  const members: FramingMember[] = [];
  const details = s.details ?? {};
  const assumptions = [
    "Framing is centred on the wall's centre line.",
    "Each opening's size in the model is its rough opening.",
    "One bottom plate; studs, jacks and cripples are cut to fit between plates, header and sill.",
    `Common studs every ${s.studSpacingMm ? len(s.studSpacingMm) : "?"} centre to centre, counted from the wall's ${s.layoutFrom}.`,
    `${s.kingsPerSide} king stud(s) each side of an opening and ${s.sillPlies} flat sill plate(s) under a window, unless an opening override says otherwise.`,
    "Sizes, spacing, plate count, jack count and the bearing classification are the engineer's inputs. This framing is geometry only; it states nothing about strength.",
  ];

  const done = (): FramingResult => ({ members, findings, complete: isComplete(findings), assumptions });
  const missing = missingSettings(s, input.openings.length > 0);
  const stud = s.studSize;
  const spacing = s.studSpacingMm;
  const nTop = s.topPlates;
  if (missing.length > 0 || !stud || !spacing || !nTop) {
    findings.push({ code: "missing-settings", severity: "error", message: `Not framed: state the ${missing.join("; ")}.` });
    return done();
  }
  const t = stud.thicknessMm;
  const pitch: number = spacing; // narrowed, for the layout function below
  const H = input.heightMm;
  const plateZ0 = t; // top of the bottom plate
  const plateZ1 = H - nTop * t; // underside of the lowest top plate
  if (!(input.lengthMm > 0) || !(H > 0)) {
    findings.push({ code: "no-geometry", severity: "error", message: "Not framed: the wall has no length or no height." });
    return done();
  }
  if (plateZ1 - plateZ0 < t * 2) {
    findings.push({ code: "too-short", severity: "error", message: `Not framed: the wall is ${len(H)} tall, too short for its plates and a stud.` });
    return done();
  }
  if (spacing < t * 2) {
    findings.push({ code: "spacing-too-small", severity: "error", message: `Not framed: a stud spacing of ${len(spacing)} leaves no room between ${stud.label} studs.` });
    return done();
  }
  if (stud.depthMm > input.thicknessMm + EPS) {
    findings.push({ code: "stud-deeper-than-wall", severity: "warning", message: `The ${stud.label} studs (${len(stud.depthMm)} deep) are deeper than the wall (${len(input.thicknessMm)}): the framing stands proud of the wall's faces.` });
  }
  const halfV = stud.depthMm / 2;

  // Framing extents along the wall, after corners.
  const uStart = input.start.kind === "through" ? -input.start.extendMm : input.start.kind === "butt" ? input.start.trimMm : 0;
  const uEnd = input.end.kind === "through" ? input.lengthMm + input.end.extendMm : input.end.kind === "butt" ? input.lengthMm - input.end.trimMm : input.lengthMm;
  for (const [which, e] of [["start", input.start], ["end", input.end]] as const) {
    if (e.kind === "unsupported") findings.push({ code: "unsupported-end", severity: "warning", incomplete: true, subject: which, message: `The wall's ${which} is framed to its end point with no corner or tee assembly: ${e.reason}.` });
    if (e.kind === "butt" && !e.otherFramed) findings.push({ code: "meets-unframed", severity: "info", subject: which, message: `The wall's ${which} butts into ${e.otherId}, which has no framing settings: it stops at that wall's face with no backing modelled.` });
  }
  if (uEnd - uStart < t * 2) {
    findings.push({ code: "too-short-after-joins", severity: "error", message: "Not framed: after its corners the wall is too short for two end studs." });
    return done();
  }

  // How much of each end the end assemblies take: the end stud, and at a through corner the corner studs too.
  const cornerTake = details.corner === "three_stud" ? 3 * t : details.corner === "california" ? t + stud.depthMm : 2 * t;
  const endTake = (e: FramingEnd) => (e.kind === "through" ? cornerTake : t);
  const clearLo = uStart + endTake(input.start);
  const clearHi = uEnd - endTake(input.end);
  const put = (key: string, role: FramingRole, size: string, b: Box, v0: number, v1: number, openingId?: string, built?: { readonly assembly: string; readonly ply: number }) => {
    if (b.u1 - b.u0 < EPS || b.z1 - b.z0 < EPS) return;
    const vertical = isUprightRole(role);
    members.push({
      key, role, size, ...(openingId ? { openingId } : {}), ...(built ?? {}),
      lengthMm: r1(vertical ? b.z1 - b.z0 : b.u1 - b.u0),
      u0: r1(b.u0), u1: r1(b.u1), v0: r1(v0), v1: r1(v1), z0: r1(b.z0), z1: r1(b.z1),
    });
  };
  const vStud = (key: string, role: FramingRole, uCenter: number, z0: number, z1: number, openingId?: string) =>
    put(key, role, stud.label, { u0: uCenter - t / 2, u1: uCenter + t / 2, z0, z1 }, -halfV, halfV, openingId);
  /** Across the wall for a piece laid flat against one face. */
  const against = (side: 1 | -1, thick: number): [number, number] => (side > 0 ? [halfV - thick, halfV] : [-halfV, thick - halfV]);

  // ---- openings: zones along the wall that common studs keep out of ----
  interface Zone { readonly id: string; readonly lo: number; readonly hi: number }
  const zones: Zone[] = [];
  const doorGaps: [number, number, string][] = [];
  const roughOpenings: [number, number][] = [];
  const studsAt: { u: number; key: string }[] = [];
  const sorted = [...input.openings].sort((a, b) => a.centerMm - b.centerMm);
  for (const o of sorted) {
    const ov = s.openings[o.id] ?? {};
    const name = o.mark ? `${o.type} ${o.mark}` : `${o.type} ${o.id}`;
    // Whatever happens below, the rough opening itself stays clear of common studs, and a door's cuts the bottom plate.
    const roLo = o.centerMm - o.widthMm / 2;
    const roHi = o.centerMm + o.widthMm / 2;
    if (o.widthMm > 0 && o.heightMm > 0) {
      roughOpenings.push([roLo, roHi]);
      if (o.sillMm <= plateZ0 + EPS) doorGaps.push([Math.max(roLo, uStart), Math.min(roHi, uEnd), o.id]);
    }
    if (ov.skip) {
      findings.push({ code: "opening-skipped", severity: "warning", incomplete: true, openingId: o.id, message: `The ${name} is left unframed by its override: its rough opening is kept clear, with no kings, jacks or header. Frame it by hand.` });
      continue;
    }
    const jacks = ov.jacksPerSide ?? s.jacksPerSide ?? 0; // stated whenever the wall has an opening: see missingSettings
    const kings = ov.kingsPerSide ?? s.kingsPerSide;
    const sillPlies = ov.sillPlies ?? s.sillPlies;
    const lo = o.centerMm - o.widthMm / 2;
    const hi = o.centerMm + o.widthMm / 2;
    const zoneLo = lo - (jacks + kings) * t;
    const zoneHi = hi + (jacks + kings) * t;
    if (!(o.widthMm > 0) || !(o.heightMm > 0)) {
      findings.push({ code: "opening-no-size", severity: "error", openingId: o.id, message: `The ${name} has no width or height: not framed.` });
      continue;
    }
    if (zoneLo < clearLo - EPS || zoneHi > clearHi + EPS) {
      findings.push({ code: "opening-at-end", severity: "error", openingId: o.id, message: `The ${name} and its ${kings} king and ${jacks} jack stud(s) a side do not fit between the wall's end ${input.start.kind === "through" || input.end.kind === "through" ? "and corner studs" : "studs"}: not framed. Move it or frame it by hand.` });
      continue;
    }
    const clash = zones.find((z) => zoneLo < z.hi - EPS && zoneHi > z.lo + EPS);
    if (clash) {
      findings.push({ code: "openings-too-close", severity: "error", openingId: o.id, message: `The ${name} is too close to opening ${clash.id} for each to have its own kings and jacks: not framed. Space them apart or frame the pair by hand.` });
      continue;
    }
    const head = o.sillMm + o.heightMm;
    const headerLabel = ov.headerSize ?? s.headerSize;
    const header = headerLabel ? headerOf(headerLabel) : null;
    if (!headerLabel) findings.push({ code: "header-missing", severity: "error", openingId: o.id, message: `The ${name} has no header size: state struct.framing_header_size on the wall's framing, or one for this opening. Framed without a header.` });
    else if (!header) findings.push({ code: "header-unknown", severity: "error", openingId: o.id, message: `The ${name}'s header size "${headerLabel}" is not a sawn size this framing reads (for example 2-2x10). Framed without a header.` });
    let headerTop = head;
    if (header) {
      const width = header.plies * header.lumber.thicknessMm;
      if (width > stud.depthMm + EPS) findings.push({ code: "header-wider-than-studs", severity: "warning", openingId: o.id, message: `The ${name}'s ${header.label} header is ${len(width)} wide, wider than the ${stud.label} studs (${len(stud.depthMm)}).` });
      if (head + header.lumber.depthMm > plateZ1 + EPS) {
        findings.push({ code: "header-too-deep", severity: "error", openingId: o.id, message: `The ${name}'s ${header.label} header (${len(header.lumber.depthMm)} deep) does not fit between its head at ${len(head)} and the top plates at ${len(plateZ1)}. Framed without a header.` });
      } else {
        headerTop = head + header.lumber.depthMm;
        if (jacks === 0) findings.push({ code: "header-no-bearing", severity: s.bearing === "bearing" ? "warning" : "info", openingId: o.id, message: `The ${name}'s ${header.label} header has no jack studs to bear on: it hangs between the kings. State jacks, or what holds each end.` });
        // One member per ply, side by side across the wall, so a cut list counts each piece.
        const pt = header.lumber.thicknessMm;
        for (let p = 0; p < header.plies; p++) {
          const v0 = -width / 2 + p * pt;
          put(`${o.id}-header-p${p + 1}`, "header", header.lumber.label, { u0: lo - jacks * t, u1: hi + jacks * t, z0: head, z1: headerTop }, v0, v0 + pt, o.id, header.plies > 1 ? { assembly: header.label, ply: p + 1 } : undefined);
        }
      }
    }
    if (head > plateZ1 + EPS) {
      findings.push({ code: "opening-above-plates", severity: "error", openingId: o.id, message: `The ${name}'s head at ${len(head)} is above the underside of the top plates (${len(plateZ1)}).` });
    }
    if (o.sillDefaulted && o.type !== "door") findings.push({ code: "sill-defaulted", severity: "warning", openingId: o.id, message: `The ${name} states no sill height; it is framed at the model's default ${len(o.sillMm)}.` });
    // Jacks and kings, each side.
    for (let j = 0; j < jacks; j++) {
      vStud(`${o.id}-jack-l${j + 1}`, "jack_stud", lo - t / 2 - j * t, plateZ0, Math.min(head, plateZ1), o.id);
      vStud(`${o.id}-jack-r${j + 1}`, "jack_stud", hi + t / 2 + j * t, plateZ0, Math.min(head, plateZ1), o.id);
    }
    for (let k = 0; k < kings; k++) {
      vStud(`${o.id}-king-l${k + 1}`, "king_stud", lo - jacks * t - t / 2 - k * t, plateZ0, plateZ1, o.id);
      vStud(`${o.id}-king-r${k + 1}`, "king_stud", hi + jacks * t + t / 2 + k * t, plateZ0, plateZ1, o.id);
    }
    // Sill and cripples below it (a window, or anything with a sill above the bottom plate).
    const sillTop = o.sillMm;
    const isDoor = sillTop <= plateZ0 + EPS;
    if (!isDoor) {
      const sillBottom = sillTop - sillPlies * t;
      if (sillBottom < plateZ0 - EPS) {
        findings.push({ code: "sill-too-low", severity: "warning", incomplete: true, openingId: o.id, message: `The ${name}'s sill at ${len(sillTop)} leaves no room for ${sillPlies} sill plate(s) over the bottom plate: no sill framed.` });
      } else {
        for (let p = 0; p < sillPlies; p++) put(`${o.id}-sill-${p + 1}`, "sill", stud.label, { u0: lo, u1: hi, z0: sillTop - (p + 1) * t, z1: sillTop - p * t }, -halfV, halfV, o.id);
        layoutIn(lo, hi, (u, k) => vStud(`${o.id}-cripple-b${k}`, "cripple", u, plateZ0, sillBottom, o.id));
      }
    }
    // Cripples over the header, on the common layout.
    if (plateZ1 - headerTop >= t - EPS) layoutIn(lo - jacks * t, hi + jacks * t, (u, k) => vStud(`${o.id}-cripple-t${k}`, "cripple", u, headerTop, plateZ1, o.id));
    else if (plateZ1 - headerTop > 3) findings.push({ code: "gap-over-header", severity: "info", openingId: o.id, message: `A ${len(plateZ1 - headerTop)} gap over the ${name}'s header is too small for cripples; fill it per detail (not modelled).` });
    zones.push({ id: o.mark || o.id, lo: zoneLo, hi: zoneHi });
  }

  /** Common-layout centres strictly inside (lo, hi) with room for a stud, and their layout index. */
  function layoutIn(lo: number, hi: number, f: (u: number, k: number) => void) {
    const origin = s.layoutFrom === "end" ? input.lengthMm : 0;
    const dir = s.layoutFrom === "end" ? -1 : 1;
    const kA = Math.ceil((dir > 0 ? lo - origin : origin - hi) / pitch);
    const kB = Math.floor((dir > 0 ? hi - origin : origin - lo) / pitch);
    for (let k = Math.max(kA, 1); k <= kB; k++) {
      const u = origin + dir * k * pitch;
      if (u - t / 2 >= lo - EPS && u + t / 2 <= hi + EPS) f(u, k);
    }
  }

  // ---- ends, corners and tees ----
  const keepOut: [number, number][] = [...zones.map((z): [number, number] => [z.lo, z.hi]), ...roughOpenings];
  const endStud = (which: "start" | "end", e: FramingEnd) => {
    const atStart = which === "start";
    const u = atStart ? uStart + t / 2 : uEnd - t / 2;
    vStud(`end-${which}`, "end_stud", u, plateZ0, plateZ1);
    keepOut.push([u - t / 2, u + t / 2]);
    if (e.kind === "through") {
      const dir = atStart ? 1 : -1;
      const inner = u + dir * (t / 2);
      if (details.corner === "california") {
        const far = inner + dir * stud.depthMm;
        const [v0, v1] = against(input.sides?.[which] ?? 1, t);
        put(`corner-${which}`, "corner_stud", stud.label, { u0: Math.min(inner, far), u1: Math.max(inner, far), z0: plateZ0, z1: plateZ1 }, v0, v1);
      } else {
        vStud(`corner-${which}`, "corner_stud", u + dir * t, plateZ0, plateZ1);
        if (details.corner === "three_stud") vStud(`corner-${which}-2`, "corner_stud", u + dir * 2 * t, plateZ0, plateZ1);
      }
      const last = u + dir * (cornerTake - t / 2);
      keepOut.push([Math.min(inner, last), Math.max(inner, last)]);
      if (details.corner && cornerTake < e.lapGapMm + EPS) findings.push({ code: "corner-no-backing", severity: "warning", subject: which, message: `The stated corner's studs end ${len(cornerTake)} from the wall's ${which}, behind ${e.otherId}'s framing (${len(e.lapGapMm)} deep): nothing there takes the inside finish. State another corner detail.` });
    }
  };
  endStud("start", input.start);
  endStud("end", input.end);
  const ladders: FramingTee[] = [];
  for (const tee of input.tees) {
    // Half the length of wall its backing takes.
    const reach = details.tee === "flat_stud" ? stud.depthMm / 2 : tee.otherDepthMm / 2 + (details.tee === "ladder" ? 0 : t);
    if (tee.atMm - reach < clearLo || tee.atMm + reach > clearHi) {
      findings.push({ code: "tee-near-end", severity: "warning", incomplete: true, subject: `tee:${tee.otherId}`, message: `Wall ${tee.otherId} meets this wall too near its end for backing studs: not modelled; detail it by hand.` });
      continue;
    }
    if (tee.unsupported) {
      findings.push({ code: "tee-unsupported", severity: "warning", incomplete: true, subject: `tee:${tee.otherId}`, message: `Wall ${tee.otherId} meets this wall's face ${tee.unsupported}: no backing modelled. Detail it by hand.` });
      continue;
    }
    if (!tee.otherFramed) {
      findings.push({ code: "tee-unframed", severity: "info", subject: `tee:${tee.otherId}`, message: `Wall ${tee.otherId} meets this wall's face with no framing settings of its own: no backing modelled there.` });
      continue;
    }
    const a = tee.atMm - tee.otherDepthMm / 2 - t / 2;
    const b = tee.atMm + tee.otherDepthMm / 2 + t / 2;
    const inZone = zones.find((z) => tee.atMm + reach > z.lo && tee.atMm - reach < z.hi);
    const inRough = roughOpenings.some(([lo, hi]) => tee.atMm + reach > lo && tee.atMm - reach < hi);
    if (inZone || inRough) {
      findings.push({ code: "tee-at-opening", severity: "warning", incomplete: true, subject: `tee:${tee.otherId}`, message: `Wall ${tee.otherId} meets this wall at ${inZone ? `opening ${inZone.id}'s framing` : "an opening"}: no backing modelled; detail it by hand.` });
      continue;
    }
    if (details.tee === "ladder") { ladders.push(tee); continue; } // its blocks go in once the studs are placed
    if (details.tee === "flat_stud") {
      const [v0, v1] = against(input.sides?.tees[tee.otherId] ?? 1, t);
      put(`tee-${tee.otherId}`, "tee_backing", stud.label, { u0: tee.atMm - reach, u1: tee.atMm + reach, z0: plateZ0, z1: plateZ1 }, v0, v1);
      keepOut.push([tee.atMm - reach, tee.atMm + reach]);
      if (reach < tee.otherDepthMm / 2 + EPS) findings.push({ code: "tee-no-backing", severity: "warning", subject: `tee:${tee.otherId}`, message: `The flat ${stud.label} behind ${tee.otherId} is ${len(stud.depthMm)} wide, no wider than that wall's framing (${len(tee.otherDepthMm)}): nothing takes the finish each side. State another tee detail.` });
      continue;
    }
    vStud(`tee-${tee.otherId}-a`, "tee_backing", a, plateZ0, plateZ1);
    vStud(`tee-${tee.otherId}-b`, "tee_backing", b, plateZ0, plateZ1);
    keepOut.push([a - t / 2, a + t / 2], [b - t / 2, b + t / 2]);
  }

  // ---- stud packs and beam pockets ----
  /** Whether studs from lo to hi have the wall to themselves: they take no wood that is already there. */
  const hasRoom = (kind: "pack" | "pocket", id: string, where: string, lo: number, hi: number): boolean => {
    const refuse = (code: string, message: string) => { findings.push({ code: `${kind}-${code}`, severity: "error", subject: `${kind}:${id}`, message: `${where} ${message}` }); return false; };
    if (lo < uStart - EPS || hi > uEnd + EPS) return refuse("off-wall", `runs past the wall's framing, which is from ${len(uStart)} to ${len(uEnd)}: not framed. Move it in, or carry the load on the wall it meets.`);
    const inOpening = roughOpenings.some(([a, b]) => hi > a + EPS && lo < b - EPS);
    const zone = zones.find((z) => hi > z.lo + EPS && lo < z.hi - EPS);
    if (inOpening || zone) return refuse("at-opening", `is ${inOpening ? "over an opening" : `in opening ${zone?.id}'s kings and jacks`}: not framed. ${inOpening ? "Design the header for the load" : `Give that opening the kings and jacks the load needs, or move the ${kind} clear`}.`);
    const other = keepOut.find(([a, b]) => hi > a + EPS && lo < b - EPS);
    if (other) return refuse("overlaps", `overlaps the studs already between ${len(other[0])} and ${len(other[1])} (an end, corner, tee or another ${kind === "pack" ? "pack" : "pack or pocket"}): not framed. Move it ${len(Math.min(hi - other[0], other[1] - lo))} clear.`);
    return true;
  };
  for (const p of s.packs ?? []) {
    const lo = p.atMm - (p.plies * t) / 2;
    const hi = p.atMm + (p.plies * t) / 2;
    if (!hasRoom("pack", p.id, `Stud pack ${p.id} (${p.plies}-${stud.label} at ${len(p.atMm)})`, lo, hi)) continue;
    for (let k = 0; k < p.plies; k++) put(`pack-${p.id}-${k + 1}`, "pack_stud", stud.label, { u0: lo + k * t, u1: lo + (k + 1) * t, z0: plateZ0, z1: plateZ1 }, -halfV, halfV, undefined, p.plies > 1 ? { assembly: `${p.plies}-${stud.label}`, ply: k + 1 } : undefined);
    keepOut.push([lo, hi]);
  }
  /** Where a pocket's beam cuts a top plate: from, to, and the beam's underside and top. */
  const pocketCuts: { lo: number; hi: number; id: string; top: number }[] = [];
  for (const p of details.pockets ?? []) {
    const where = `Beam pocket ${p.id} (at ${len(p.atMm)})`;
    if (p.bearingMm >= plateZ1 - EPS || p.bearingMm <= plateZ0 + EPS) {
      findings.push({ code: "pocket-height", severity: "error", subject: `pocket:${p.id}`, message: `${where} has the beam's underside at ${len(p.bearingMm)}, not between the plates (${len(plateZ0)} to ${len(plateZ1)}): not framed. A beam that sits on the plates needs a stud pack, not a pocket.` });
      continue;
    }
    const pack = (p.plies * t) / 2;
    const half = Math.max(p.widthMm / 2, pack);
    if (!hasRoom("pocket", p.id, where, p.atMm - half - t, p.atMm + half + t)) continue;
    for (let k = 0; k < p.plies; k++) vStud(`pocket-${p.id}-${k + 1}`, "pocket_stud", p.atMm - pack + (k + 0.5) * t, plateZ0, p.bearingMm);
    vStud(`pocket-${p.id}-l`, "pocket_stud", p.atMm - half - t / 2, plateZ0, plateZ1);
    vStud(`pocket-${p.id}-r`, "pocket_stud", p.atMm + half + t / 2, plateZ0, plateZ1);
    keepOut.push([p.atMm - half - t, p.atMm + half + t]);
    if (pack * 2 < p.widthMm - EPS) findings.push({ code: "pocket-narrow", severity: "warning", subject: `pocket:${p.id}`, message: `${where}: the ${p.plies} stud(s) under the beam are ${len(pack * 2)} wide and the beam is ${len(p.widthMm)}. It bears on part of its width.` });
    const top = p.bearingMm + p.depthMm;
    if (top > plateZ1 + EPS) {
      pocketCuts.push({ lo: p.atMm - half, hi: p.atMm + half, id: `pocket-${p.id}`, top });
      findings.push({ code: "pocket-cuts-plate", severity: "warning", subject: `pocket:${p.id}`, message: `${where} cuts ${nTop === 1 || top <= plateZ1 + t + EPS ? "a top plate" : "both top plates"}. Detail the tie across it: none is modelled.` });
    }
  }

  // ---- common studs ----
  {
    const origin = s.layoutFrom === "end" ? input.lengthMm : 0;
    const dir = s.layoutFrom === "end" ? -1 : 1;
    const span = Math.max(Math.abs(uEnd - origin), Math.abs(uStart - origin));
    for (let k = 1; k * spacing <= span + EPS; k++) {
      const u = origin + dir * k * spacing;
      if (u - t / 2 < clearLo - EPS || u + t / 2 > clearHi + EPS) continue;
      if (keepOut.some(([lo, hi]) => u + t / 2 > lo + EPS && u - t / 2 < hi - EPS)) continue;
      studsAt.push({ u, key: `stud-${k}` });
    }
    for (const st of studsAt) vStud(st.key, "stud", st.u, plateZ0, plateZ1);
  }

  // ---- blocks between studs: tee ladders and fixture backing ----
  /** Blocks laid flat against one face, filling every bay from one stud to the next that [lo, hi] touches. Returns why not, or null. */
  const blocks = (key: string, role: FramingRole, lumber: Lumber, lo: number, hi: number, mid: number, side: 1 | -1): string | null => {
    const [z0, z1] = [mid - lumber.depthMm / 2, mid + lumber.depthMm / 2];
    if (z0 < plateZ0 - EPS || z1 > plateZ1 + EPS) return `is not between the plates (${len(plateZ0)} to ${len(plateZ1)})`;
    if (lo < uStart - EPS || hi > uEnd + EPS) return `runs past the wall's framing, which is from ${len(uStart)} to ${len(uEnd)}`;
    const [v0, v1] = against(side, lumber.thicknessMm);
    const inWay = members.filter((m) => m.z1 > z0 + EPS && m.z0 < z1 - EPS && m.v1 > v0 + EPS && m.v0 < v1 - EPS).sort((a, b) => a.u0 - b.u0);
    const bays: [number, number][] = [];
    let from = uStart;
    for (const m of inWay) {
      if (m.role === "backing") { if (m.u1 > lo + EPS && m.u0 < hi - EPS) return "overlaps other blocking on that face"; continue; }
      if (m.u0 > from + EPS) bays.push([from, m.u0]);
      from = Math.max(from, m.u1);
    }
    const touched = bays.filter(([a, b]) => b > lo + EPS && a < hi - EPS);
    const cut = input.openings.find((o) => touched.some(([a, b]) => o.centerMm + o.widthMm / 2 > a + EPS && o.centerMm - o.widthMm / 2 < b - EPS) && o.sillMm < z1 - EPS && o.sillMm + o.heightMm > z0 + EPS);
    if (cut) return `crosses the opening ${cut.mark || cut.id}`;
    if (!touched.length) return "falls where there is already solid framing";
    touched.forEach(([a, b], i) => put(`${key}-${i + 1}`, role, lumber.label, { u0: a, u1: b, z0, z1 }, v0, v1));
    return null;
  };
  if (ladders.length && !details.ladderSpacingMm) findings.push({ code: "ladder-spacing", severity: "error", message: "A ladder tee needs the spacing of its blocks up the wall (struct.framing_ladder_spacing_mm): not framed." });
  else for (const tee of ladders) {
    const step = Math.max(details.ladderSpacingMm ?? 0, stud.depthMm);
    for (let k = 1; k * step + stud.depthMm / 2 <= plateZ1 - plateZ0 + EPS; k++) {
      const why = blocks(`tee-${tee.otherId}-block${k}`, "backing", stud, tee.atMm - tee.otherDepthMm / 2, tee.atMm + tee.otherDepthMm / 2, plateZ0 + k * step, input.sides?.tees[tee.otherId] ?? 1);
      if (!why) continue;
      findings.push({ code: "ladder-blocked", severity: "warning", incomplete: true, subject: `tee:${tee.otherId}`, message: `The ladder behind ${tee.otherId} ${why}: detail it by hand.` });
      break;
    }
  }
  for (const b of details.backing ?? []) {
    const lumber = lumberOf(b.size);
    const why = !lumber ? `states a size (${b.size}) that is not a sawn size this framing reads` : lumber.thicknessMm > stud.depthMm + EPS ? "is thicker than the studs are deep" : blocks(`backing-${b.id}`, "backing", lumber, b.fromMm, b.toMm, b.heightMm, b.side === "left" ? 1 : -1);
    if (why) findings.push({ code: "backing-refused", severity: "error", subject: `backing:${b.id}`, message: `Backing ${b.id} (${len(b.fromMm)} to ${len(b.toMm)}, ${len(b.heightMm)} up) ${why}: not framed.` });
  }

  // ---- plates ----
  const splices = details.splices ?? { lower: [], upper: [], bottom: [] };
  const used = new Set<string>();
  type Course = "lower" | "upper" | "bottom";
  /** One run of a plate, cut at the splices stated in it. A piece is keyed by the splice it starts from. */
  const plate = (course: Course, key: string, u0: number, u1: number, z0: number) => {
    let from = u0;
    let name = key;
    for (const at of splices[course]) {
      if (at <= u0 + EPS || at >= u1 - EPS) continue;
      used.add(`${course}:${at}`);
      put(name, course === "bottom" ? "bottom_plate" : "top_plate", stud.label, { u0: from, u1: at, z0, z1: z0 + t }, -halfV, halfV);
      from = at;
      name = `${key}-at-${Math.round(at)}`;
    }
    put(name, course === "bottom" ? "bottom_plate" : "top_plate", stud.label, { u0: from, u1, z0, z1: z0 + t }, -halfV, halfV);
  };
  /** A top plate less what cuts it. Returns where it ends: its joints with nothing over them but the other plate. */
  const topCourse = (course: "lower" | "upper", first: string, base: string, a0: number, b: number, z0: number, cuts: readonly (readonly [number, number, string])[]): number[] => {
    let a = a0;
    let name = first;
    const ends: number[] = [];
    for (const [lo, hi, id] of [...cuts].sort((x, y) => x[0] - y[0])) {
      if (lo > a + EPS) { plate(course, name, a, lo, z0); ends.push(lo); }
      if (hi > a) { a = hi; name = `${base}-after-${id}`; if (hi < b - EPS) ends.push(hi); }
    }
    if (b > a + EPS) plate(course, name, a, b, z0);
    return ends;
  };
  const beamCuts = (z0: number) => pocketCuts.filter((c) => c.top > z0 + EPS).map((c) => [c.lo, c.hi, c.id] as const);
  const gaps = doorGaps.sort((a, b) => a[0] - b[0]);
  // Each piece is keyed by what it starts from (the wall's start, or the door it follows), so adding a door
  // elsewhere does not rename the pieces it doesn't touch.
  let from = uStart;
  let after = "start";
  for (const [lo, hi, id] of gaps) {
    if (lo > from + EPS) plate("bottom", `bottom-${after}`, from, lo, 0);
    if (hi > from) { from = hi; after = `after-${id}`; }
  }
  plate("bottom", `bottom-${after}`, from, uEnd, 0);
  // Lower top plate runs the framing's length. The upper one (two plates) leaves a gap where a butting wall's
  // upper plate laps over this wall, and runs on past this wall's butt ends to lap over the other.
  topCourse("lower", "top-1", "top-1", uStart, uEnd, plateZ1, beamCuts(plateZ1));
  if (nTop === 2) {
    const a = input.start.kind === "butt" ? uStart - input.start.lapMm : uStart;
    const b = input.end.kind === "butt" ? uEnd + input.end.lapMm : uEnd;
    const cuts: (readonly [number, number, string])[] = beamCuts(H - t);
    if (input.start.kind === "through") cuts.push([uStart, uStart + input.start.lapGapMm, input.start.otherId]);
    if (input.end.kind === "through") cuts.push([uEnd - input.end.lapGapMm, uEnd, input.end.otherId]);
    for (const tee of input.tees) if (tee.otherFramed && !tee.noLap && !tee.unsupported && tee.atMm > uStart && tee.atMm < uEnd) cuts.push([tee.atMm - tee.otherDepthMm / 2, tee.atMm + tee.otherDepthMm / 2, tee.otherId]);
    // Every joint in one top plate against every joint in the other. A pocket cuts both: it has its own finding.
    const ends = topCourse("upper", "top-2-start", "top-2", a, b, H - t, cuts).filter((u) => !pocketCuts.some((c) => Math.abs(u - c.lo) < EPS || Math.abs(u - c.hi) < EPS));
    const upper = [...splices.upper.filter((u) => used.has(`upper:${u}`)), ...ends];
    const lower = splices.lower.filter((u) => used.has(`lower:${u}`));
    if ((lower.length || splices.upper.length) && splices.lapMm === undefined) findings.push({ code: "splice-no-lap", severity: "error", message: "The top plate splices have no stated minimum lap (lap_mm), so they can't be checked against each other." });
    else for (const l of lower) {
      const near = upper.length ? upper.reduce((x, u) => (Math.abs(u - l) < Math.abs(x - l) ? u : x)) : null;
      if (near !== null && Math.abs(near - l) < (splices.lapMm ?? 0) - EPS) findings.push({ code: "splice-short-lap", severity: "error", subject: `splice:lower:${Math.round(l)}`, message: `The lower top plate's joint at ${len(l)} is ${len(Math.abs(near - l))} from the upper one's at ${len(near)}, less than the stated ${len(splices.lapMm ?? 0)} lap. Move one.` });
    }
  } else if (input.start.kind !== "free" || input.end.kind !== "free" || input.tees.length > 0) {
    findings.push({ code: "single-top-plate-joints", severity: "info", message: "One top plate: the ties across corners and tees are not modelled; detail them." });
  }

  if (nTop === 1 && splices.lower.length) findings.push({ code: "splice-one-plate", severity: "info", message: "One top plate: nothing laps its splices. Detail the tie across each." });
  for (const course of ["lower", "upper", "bottom"] as const) for (const at of splices[course]) {
    const what = course === "bottom" ? "bottom plate" : `${course} top plate`;
    const subject = `splice:${course}:${Math.round(at)}`;
    if (!used.has(`${course}:${at}`)) findings.push({ code: "splice-off-plate", severity: "error", subject, message: `The ${what}'s splice at ${len(at)} is not on it${course === "upper" && nTop === 1 ? ": this wall has one top plate, and it is the lower" : ""}. Move it, or take it out.` });
    else if (course !== "bottom" && roughOpenings.some(([lo, hi]) => at > lo - EPS && at < hi + EPS)) findings.push({ code: "splice-over-opening", severity: "warning", subject, message: `The ${what} is spliced over an opening, at ${len(at)}. Move the joint onto the studs beside it, or detail the tie.` });
  }

  return done();
}

/** One cut-list row: every member of one size and cut length. */
export interface CutRow {
  readonly size: string;
  readonly role: FramingRole;
  readonly lengthMm: number;
  readonly count: number;
}

/** Members grouped by size, role and cut length (to 1 mm), longest first within a size. */
export function cutList(members: readonly FramingMember[]): CutRow[] {
  const rows = new Map<string, { size: string; role: FramingRole; lengthMm: number; count: number }>();
  for (const m of members) {
    const len = Math.round(m.lengthMm);
    const key = `${m.size}|${m.role}|${len}`;
    const row = rows.get(key);
    if (row) row.count += 1;
    else rows.set(key, { size: m.size, role: m.role, lengthMm: len, count: 1 });
  }
  return [...rows.values()].sort((a, b) => a.size.localeCompare(b.size) || a.role.localeCompare(b.role) || b.lengthMm - a.lengthMm);
}
