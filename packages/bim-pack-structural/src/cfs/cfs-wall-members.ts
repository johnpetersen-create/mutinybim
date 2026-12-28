// SPDX-License-Identifier: Apache-2.0
import { lengthText, type UnitSystem } from "@permitzip/bim-kernel";
import { parseCfsDesignation, studTrackMisfit, type CfsParse, type CfsShape } from "./cfs-section";
import { isComplete, type FramingEnd, type FramingFinding, type FramingOpeningInput, type FramingTee } from "../wood-framing/wall-framing-members";

/**
 * The members of one cold-formed steel wall, worked out from the wall: tracks,
 * studs, kings, jacks, header pairs and their tracks, sills, cripples and
 * bridging. Geometry only. Every size and spacing is stated by the engineer.
 *
 * The frame is the wood layout's: `u` along the wall, `v` across it from the
 * centre line, `z` up from the base, in mm. Each member is made of thin boxes, so
 * a stud sits inside its tracks without either passing through the other.
 *
 * - A stud takes its flange width along the wall. Spacing is centre to centre.
 * - Studs stand on the bottom track's web and stop under the top track's, less
 *   the stated slip gap.
 * - Tracks end at a door. They stop at corners and are never lapped.
 * - A header is two C-sections with their webs at the wall's faces, in a head
 *   track, on the jacks.
 * - Bridging runs through the studs' own punchouts, so a row can only be where
 *   the punchouts are.
 */

export type CfsWallRole =
  | "bottom_track" | "top_track" | "stud" | "end_stud" | "corner_stud" | "tee_backing" | "king_stud" | "jack_stud"
  | "header" | "head_track" | "sill_track" | "cripple" | "bridging" | "strap";

export interface CfsBox { u0: number; u1: number; v0: number; v1: number; z0: number; z1: number }

export interface CfsWallMember extends CfsBox {
  readonly key: string;
  readonly role: CfsWallRole;
  readonly designation: string;
  readonly openingId?: string;
  readonly lengthMm: number;
  readonly boxes: readonly CfsBox[];
  /** Heights of the punchout centres above the wall's base, mm. */
  readonly punchoutsMm?: readonly number[];
}

export interface CfsPunchouts { widthIn: number; lengthIn: number; spacingIn: number; firstIn: number; endClearIn: number }

export interface CfsWallLayout {
  readonly stud: string;
  readonly track: string;
  readonly spacingMm: number;
  readonly layoutFrom: "start" | "end";
  readonly bearing: "bearing" | "non_bearing";
  readonly slipGapMm: number;
  readonly header?: string;
  readonly jacks?: number;
  readonly kings: number;
  readonly punchouts?: CfsPunchouts;
  readonly bridging?: { readonly kind: "channel" | "strap"; readonly designation?: string; readonly widthIn?: number; readonly mils?: number; readonly maxSpacingMm?: number; readonly rule?: "height" };
  readonly openings: Readonly<Record<string, { readonly header?: string; readonly jacks?: number; readonly kings?: number; readonly skip?: boolean }>>;
}

export interface CfsWallInput {
  readonly lengthMm: number;
  readonly heightMm: number;
  readonly thicknessMm: number;
  readonly openings: readonly FramingOpeningInput[];
  readonly start: FramingEnd;
  readonly end: FramingEnd;
  readonly tees: readonly FramingTee[];
  readonly layout: CfsWallLayout;
  readonly unitSystem?: UnitSystem;
  /** How to read a designation: with a selected product's own dimensions. The generic ones by default. */
  readonly section?: (designation: string) => CfsParse;
}

/** A clear path for a pipe or cable across the wall's studs at one height. */
export interface CfsServicePassage { readonly zMm: number; readonly widthMm: number; readonly heightMm: number; readonly use: "open" | "bridging" }

export interface CfsWallResult {
  readonly members: readonly CfsWallMember[];
  readonly findings: readonly FramingFinding[];
  readonly complete: boolean;
  /** The longest gap between bridging rows, mm, or the whole stud without any. How far apart they are, not what they brace. */
  readonly bracedMm: number;
  readonly studMm: number;
  /** Heights of the bridging rows over the wall's base, mm. */
  readonly rowsMm: readonly number[];
  readonly passages: readonly CfsServicePassage[];
}

const IN = 25.4;
const EPS = 0.5;
const r2 = (v: number) => Math.round(v * 100) / 100;

const box = (u0: number, u1: number, v0: number, v1: number, z0: number, z1: number): CfsBox => ({ u0: r2(u0), u1: r2(u1), v0: r2(v0), v1: r2(v1), z0: r2(z0), z1: r2(z1) });

export function frameCfsWall(input: CfsWallInput): CfsWallResult {
  const s = input.layout;
  const say = (mm: number) => lengthText(mm, input.unitSystem);
  const findings: FramingFinding[] = [];
  const members: CfsWallMember[] = [];
  let bracedMm = 0;
  let studMm = 0;
  const passages: CfsServicePassage[] = [];
  const rows: number[] = [];
  const section = input.section ?? ((d: string) => parseCfsDesignation(d));
  const done = (): CfsWallResult => ({ members, findings, complete: isComplete(findings), bracedMm, studMm, rowsMm: rows, passages });
  const stop = (code: string, message: string): CfsWallResult => {
    findings.push({ code, severity: "error", message });
    return done();
  };

  const read = (label: string, kind: CfsShape["kind"], what: string): CfsShape | string => {
    const p = section(label);
    if (!p.ok) return `${what}: ${p.reason}`;
    return p.shape.kind === kind ? p.shape : `${what}: ${p.shape.designation} is a ${p.shape.kind}, not a ${kind}.`;
  };
  const stud = read(s.stud, "stud", "Stud");
  const track = read(s.track, "track", "Track");
  if (typeof stud === "string") return stop("stud-unknown", `Not framed. ${stud}`);
  if (typeof track === "string") return stop("track-unknown", `Not framed. ${track}`);
  const misfit = studTrackMisfit(stud, track);
  if (misfit) return stop("track-depth", `Not framed: ${misfit}.`);
  if (track.thicknessIn < stud.thicknessIn - 1e-4) findings.push({ code: "track-thinner", severity: "warning", message: `${track.designation} is thinner than the ${stud.designation} studs. The stud end check then includes the track tearing.` });

  const D = stud.depthIn * IN;
  const B = stud.flangeIn * IN;
  const lip = stud.lipIn * IN;
  const t = stud.thicknessIn * IN;
  const tt = track.thicknessIn * IN;
  const leg = track.flangeIn * IN;
  const H = input.heightMm;
  const half = D / 2;
  const studZ0 = tt;
  const studZ1 = H - tt - s.slipGapMm;
  studMm = studZ1 - studZ0;
  if (!(input.lengthMm > 0) || studMm < 4 * leg) return stop("too-short", `Not framed: the wall is too short or only ${say(H)} tall.`);
  if (s.spacingMm < 2 * B) return stop("spacing-too-small", `Not framed: ${say(s.spacingMm)} leaves no room between the studs.`);
  if (s.slipGapMm > leg - 12) return stop("slip-too-deep", `Not framed: a ${say(s.slipGapMm)} slip gap leaves too little of the ${say(leg)} track leg on the studs.`);
  if (D > input.thicknessMm + EPS) findings.push({ code: "stud-deeper-than-wall", severity: "warning", message: `The ${stud.designation} studs are deeper than the ${say(input.thicknessMm)} wall.` });
  if (s.slipGapMm > 0 && s.bearing === "bearing") findings.push({ code: "slip-in-bearing", severity: "error", message: "A slip track carries no axial load. This wall is classified as bearing." });

  // Punchouts and the bridging rows that use them.
  const holes: number[] = [];
  const p = s.punchouts;
  if (p) {
    for (let z = studZ0 + p.firstIn * IN; z + (p.lengthIn * IN) / 2 + p.endClearIn * IN <= studZ1 + EPS; z += p.spacingIn * IN) holes.push(r2(z));
    if (p.firstIn - p.lengthIn / 2 < p.endClearIn - 1e-6) return stop("punchout-at-end", `Not framed: the first punchout is closer to the stud's end than ${p.endClearIn} in.`);
    if (p.widthIn >= stud.depthIn - 2 * (stud.radiusIn + stud.thicknessIn)) return stop("punchout-too-wide", "Not framed: the punchout is as wide as the stud's flat web.");
    if (p.widthIn > Math.min(2.5, stud.depthIn / 2) + 1e-6) findings.push({ code: "punchout-wide", severity: "warning", message: `A ${p.widthIn} in punchout is over half the depth of a ${stud.designation} or 2.5 in: past the standard's limit for a hole left as it is (S240-20 A5.9).` });
  }
  const br = s.bridging;
  if (br) {
    if (br.kind === "channel" && !holes.length) return stop("bridging-no-holes", "Not framed: channel bridging runs through punchouts, and the studs have none.");
    if (br.rule === "height") {
      // One row at mid-height to 8 ft, two at the third points to 10 ft: the prescriptive standard's own rows (S230-19 E4).
      const n = H <= 8 * 12 * IN + EPS ? 1 : H <= 10 * 12 * IN + EPS ? 2 : 0;
      if (!n) findings.push({ code: "bridging-over-height", severity: "error", message: `The height rule for bridging stops at 10 ft and this wall is ${say(H)}. State maxSpacingMm.` });
      for (let i = 1; i <= n; i++) {
        const want = studZ0 + (studMm * i) / (n + 1);
        const z = br.kind === "strap" ? want : [...holes].sort((x, y) => Math.abs(x - want) - Math.abs(y - want))[0];
        if (z !== undefined && !rows.includes(r2(z))) rows.push(r2(z));
      }
      if (rows.length < n) findings.push({ code: "bridging-too-far", severity: "error", message: `The punchouts leave no place for ${n} rows of bridging.` });
    }
    const most = br.maxSpacingMm ?? Infinity;
    let from = studZ0;
    while (studZ1 - from > most + EPS) {
      let next: number | undefined;
      if (br.kind === "strap") next = from + (studZ1 - from) / Math.ceil((studZ1 - from) / most - 1e-9);
      else next = holes.filter((z) => z > from + EPS && z - from <= most + EPS).pop();
      if (next === undefined) {
        findings.push({ code: "bridging-too-far", severity: "error", message: `No punchout is within ${say(most)} above ${say(from)}, so the studs can't be bridged that closely.` });
        break;
      }
      rows.push(r2(next));
      from = next;
    }
  }
  bracedMm = [studZ0, ...rows, studZ1].reduce((worst, z, i, all) => Math.max(worst, z - (all[i - 1] ?? z)), 0);
  const hole = { widthMm: (p?.widthIn ?? 0) * IN, lengthMm: (p?.lengthIn ?? 0) * IN };
  for (const z of holes) passages.push({ zMm: z, widthMm: hole.widthMm, heightMm: hole.lengthMm, use: rows.includes(z) && br?.kind === "channel" ? "bridging" : "open" });

  const unpunched: string[] = [];
  const push = (key: string, role: CfsWallRole, designation: string, lengthMm: number, boxes: CfsBox[], more: Partial<CfsWallMember> = {}) => {
    const env = boxes.reduce((a, b) => ({ u0: Math.min(a.u0, b.u0), u1: Math.max(a.u1, b.u1), v0: Math.min(a.v0, b.v0), v1: Math.max(a.v1, b.v1), z0: Math.min(a.z0, b.z0), z1: Math.max(a.z1, b.z1) }));
    members.push({ key, role, designation, lengthMm: r2(lengthMm), boxes, ...env, ...more });
  };
  /** A stud, its web on the low side of `u` unless turned to face the other way. */
  const upright = (key: string, role: CfsWallRole, u: number, z0: number, z1: number, openingId?: string, turned = false) => {
    if (z1 - z0 < EPS) return;
    const a = u - B / 2;
    const at = (x0: number, x1: number): [number, number] => (turned ? [a + B - x1, a + B - x0] : [a + x0, a + x1]);
    const web = at(0, t);
    const flange = at(t, B);
    const edge = at(B - t, B);
    // A shorter piece keeps only the punchouts that stay the stated distance from both of its ends.
    const clear = Math.max(EPS, (p?.endClearIn ?? 0) * IN - EPS);
    const inside = holes.filter((z) => z + hole.lengthMm / 2 > z0 && z - hole.lengthMm / 2 < z1);
    const own = inside.filter((z) => z - hole.lengthMm / 2 >= z0 + clear && z + hole.lengthMm / 2 <= z1 - clear);
    if (own.length < inside.length) unpunched.push(key);
    const boxes: CfsBox[] = [];
    let from = z0;
    for (const z of own) {
      const lo = z - hole.lengthMm / 2;
      const hi = z + hole.lengthMm / 2;
      const w = hole.widthMm / 2;
      if (lo > from) boxes.push(box(...web, -half, half, from, lo));
      boxes.push(box(...web, -half, -w, lo, hi), box(...web, w, half, lo, hi));
      from = hi;
    }
    boxes.push(
      box(...web, -half, half, from, z1),
      box(...flange, -half, -half + t, z0, z1), box(...flange, half - t, half, z0, z1),
      box(...edge, -half + t, -half + lip, z0, z1), box(...edge, half - lip, half - t, z0, z1),
    );
    push(key, role, stud.designation, z1 - z0, boxes, { ...(openingId ? { openingId } : {}), ...(own.length ? { punchoutsMm: own } : {}) });
  };
  /** A track lying flat: its web at `z`, legs up or down. */
  const flat = (key: string, role: CfsWallRole, u0: number, u1: number, z: number, legs: "up" | "down", openingId?: string) => {
    if (u1 - u0 < EPS) return;
    const [a, b] = legs === "up" ? [z + tt, z + leg] : [z + tt - leg, z];
    push(key, role, track.designation, u1 - u0, [
      box(u0, u1, -half - tt, half + tt, z, z + tt), box(u0, u1, -half - tt, -half, a, b), box(u0, u1, half, half + tt, a, b),
    ], openingId ? { openingId } : {});
  };

  // Ends, after corners.
  const uStart = input.start.kind === "through" ? -input.start.extendMm : input.start.kind === "butt" ? input.start.trimMm : 0;
  const uEnd = input.lengthMm + (input.end.kind === "through" ? input.end.extendMm : input.end.kind === "butt" ? -input.end.trimMm : 0);
  for (const [which, e] of [["start", input.start], ["end", input.end]] as const) {
    if (e.kind === "unsupported") findings.push({ code: "unsupported-end", severity: "warning", incomplete: true, subject: which, message: `The wall's ${which} has no corner assembly: ${e.reason}.` });
    if (e.kind === "butt" && !e.otherFramed) findings.push({ code: "meets-unframed", severity: "info", subject: which, message: `The wall's ${which} stops at ${e.otherId}, which has no framing.` });
  }
  const take = (e: FramingEnd) => (e.kind === "through" ? 2 * B : B);
  const clearLo = uStart + take(input.start);
  const clearHi = uEnd - take(input.end);
  if (clearHi - clearLo < 0) return stop("too-short-after-joins", "Not framed: after its corners the wall has no room for its end studs.");
  const keepOut: [number, number][] = [];
  const doors: [number, number, string][] = [];

  const layoutIn = (lo: number, hi: number, f: (u: number, k: number) => void) => {
    const origin = s.layoutFrom === "end" ? input.lengthMm : 0;
    const dir = s.layoutFrom === "end" ? -1 : 1;
    const last = Math.ceil((Math.max(Math.abs(lo - origin), Math.abs(hi - origin)) + s.spacingMm) / s.spacingMm);
    for (let k = 1; k <= last; k++) {
      const u = origin + dir * k * s.spacingMm;
      if (u - B / 2 >= lo - EPS && u + B / 2 <= hi + EPS) f(u, k);
    }
  };

  for (const o of [...input.openings].sort((a, b) => a.centerMm - b.centerMm)) {
    const own = s.openings[o.id] ?? {};
    const name = `${o.type} ${o.mark || o.id}`;
    const bad = (code: string, message: string, severity: "error" | "warning" = "error") => findings.push({ code, severity, incomplete: true, openingId: o.id, message: `The ${name} ${message}` });
    if (!(o.widthMm > 0) || !(o.heightMm > 0)) { bad("opening-no-size", "has no width or height."); continue; }
    const lo = o.centerMm - o.widthMm / 2;
    const hi = o.centerMm + o.widthMm / 2;
    keepOut.push([lo, hi]);
    const isDoor = o.sillMm <= studZ0 + EPS;
    if (isDoor) doors.push([Math.max(lo, uStart), Math.min(hi, uEnd), o.id]);
    if (own.skip) { bad("opening-skipped", "is left unframed by its override.", "warning"); continue; }
    const jacks = own.jacks ?? s.jacks;
    const label = own.header ?? s.header;
    if (jacks === undefined) { bad("jacks-missing", "has no jack count stated."); continue; }
    if (!label) { bad("header-missing", "has no header stated."); continue; }
    const header = read(label, "stud", "Header");
    if (typeof header === "string") { bad("header-unknown", `is not framed. ${header}`); continue; }
    const kings = own.kings ?? s.kings;
    const zoneLo = lo - (jacks + kings) * B;
    const zoneHi = hi + (jacks + kings) * B;
    if (zoneLo < clearLo - EPS || zoneHi > clearHi + EPS) { bad("opening-at-end", "and its studs do not fit inside the wall's end studs."); continue; }
    if (keepOut.some(([a, b]) => (a !== lo || b !== hi) && zoneLo < b - EPS && zoneHi > a + EPS)) { bad("openings-too-close", "is too close to another opening for each to have its own studs."); continue; }
    const head = o.sillMm + o.heightMm;
    const hB = header.flangeIn * IN;
    const hT = header.thicknessIn * IN;
    const hL = header.lipIn * IN;
    const h0 = head + tt;
    const h1 = h0 + header.depthIn * IN;
    if (2 * hB > D + EPS) { bad("header-too-wide", `needs a ${say(2 * hB)} deep wall for two ${header.designation}.`); continue; }
    if (h1 > H - tt + EPS) { bad("header-too-deep", `has no room for a ${header.designation} header under the top track.`); continue; }
    keepOut.push([zoneLo, zoneHi]);
    const bearLo = lo - jacks * B;
    const bearHi = hi + jacks * B;
    flat(`${o.id}-head`, "head_track", bearLo, bearHi, head, "up", o.id);
    for (const [side, sign] of [["a", -1], ["b", 1]] as const) {
      const across = (x0: number, x1: number): [number, number] => (sign < 0 ? [-half + x0, -half + x1] : [half - x1, half - x0]);
      push(`${o.id}-header-${side}`, "header", header.designation, bearHi - bearLo, [
        box(bearLo, bearHi, ...across(0, hT), h0, h1),
        box(bearLo, bearHi, ...across(hT, hB), h0, h0 + hT), box(bearLo, bearHi, ...across(hT, hB), h1 - hT, h1),
        box(bearLo, bearHi, ...across(hB - hT, hB), h0 + hT, h0 + hL), box(bearLo, bearHi, ...across(hB - hT, hB), h1 - hL, h1 - hT),
      ], { openingId: o.id });
    }
    for (let j = 0; j < jacks; j++) {
      upright(`${o.id}-jack-l${j + 1}`, "jack_stud", lo - B / 2 - j * B, studZ0, head, o.id, true);
      upright(`${o.id}-jack-r${j + 1}`, "jack_stud", hi + B / 2 + j * B, studZ0, head, o.id);
    }
    for (let k = 0; k < kings; k++) {
      upright(`${o.id}-king-l${k + 1}`, "king_stud", bearLo - B / 2 - k * B, studZ0, studZ1, o.id);
      upright(`${o.id}-king-r${k + 1}`, "king_stud", bearHi + B / 2 + k * B, studZ0, studZ1, o.id, true);
    }
    // Above the header: another track and cripples, where both tracks' legs fit.
    if (H - h1 > 2 * leg + tt) {
      flat(`${o.id}-cap`, "head_track", bearLo, bearHi, h1, "up", o.id);
      layoutIn(bearLo, bearHi, (u, k) => upright(`${o.id}-cripple-t${k}`, "cripple", u, h1 + tt, studZ1, o.id));
    } else if (H - tt - h1 > 3) findings.push({ code: "gap-over-header", severity: "info", openingId: o.id, message: `A ${say(H - tt - h1)} gap over the ${name}'s header is too small for cripples.` });
    if (!isDoor) {
      if (o.sillMm < 2 * leg + tt) bad("sill-too-low", "has a sill too low for a sill track and cripples.", "warning");
      else {
        flat(`${o.id}-sill`, "sill_track", lo, hi, o.sillMm - tt, "down", o.id);
        layoutIn(lo, hi, (u, k) => upright(`${o.id}-cripple-b${k}`, "cripple", u, studZ0, o.sillMm - tt, o.id));
      }
      if (o.sillDefaulted) findings.push({ code: "sill-defaulted", severity: "warning", openingId: o.id, message: `The ${name} states no sill height. It is framed at ${say(o.sillMm)}.` });
    }
  }

  for (const which of ["start", "end"] as const) {
    const start = which === "start";
    const u = start ? uStart + B / 2 : uEnd - B / 2;
    upright(`end-${which}`, "end_stud", u, studZ0, studZ1, undefined, !start);
    if (input[which].kind === "through") upright(`corner-${which}`, "corner_stud", start ? u + B : u - B, studZ0, studZ1, undefined, !start);
  }
  for (const tee of input.tees) {
    const subject = `tee:${tee.otherId}`;
    if (tee.unsupported) { findings.push({ code: "tee-unsupported", severity: "warning", incomplete: true, subject, message: `Wall ${tee.otherId} meets this wall ${tee.unsupported}: no backing.` }); continue; }
    if (!tee.otherFramed) { findings.push({ code: "tee-unframed", severity: "info", subject, message: `Wall ${tee.otherId} meets this wall and has no framing: no backing.` }); continue; }
    const a = tee.atMm - tee.otherDepthMm / 2 - B / 2;
    const b = tee.atMm + tee.otherDepthMm / 2 + B / 2;
    if (a - B / 2 < clearLo - EPS || b + B / 2 > clearHi + EPS || keepOut.some(([x, y]) => b + B / 2 > x + EPS && a - B / 2 < y - EPS)) {
      findings.push({ code: "tee-blocked", severity: "warning", incomplete: true, subject, message: `Wall ${tee.otherId} meets this wall at its end or an opening: no backing. Detail it by hand.` });
      continue;
    }
    upright(`tee-${tee.otherId}-a`, "tee_backing", a, studZ0, studZ1, undefined, true);
    upright(`tee-${tee.otherId}-b`, "tee_backing", b, studZ0, studZ1);
    keepOut.push([a - B / 2, a + B / 2], [b - B / 2, b + B / 2]);
  }
  layoutIn(clearLo, clearHi, (u, k) => {
    if (!keepOut.some(([a, b]) => u + B / 2 > a + EPS && u - B / 2 < b - EPS)) upright(`stud-${k}`, "stud", u, studZ0, studZ1);
  });

  let from = uStart;
  let after = "start";
  for (const [lo, hi, id] of doors.sort((a, b) => a[0] - b[0])) {
    flat(`bottom-${after}`, "bottom_track", from, lo, 0, "up");
    if (hi > from) { from = hi; after = `after-${id}`; }
  }
  flat(`bottom-${after}`, "bottom_track", from, uEnd, 0, "up");
  flat("top", "top_track", uStart, uEnd, H - tt, "down");

  // Bridging, broken wherever an opening's rough opening or header is at that height.
  if (br && rows.length) {
    const strap = br.kind === "strap";
    const crc = strap ? null : read(br.designation ?? "150U050-54", "channel", "Bridging");
    if (typeof crc === "string") return stop("bridging-unknown", crc);
    if (crc && p && (crc.depthIn > p.widthIn + 1e-6)) return stop("bridging-too-deep", `${crc.designation} is deeper than the ${p.widthIn} in punchouts it runs through.`);
    const bandMm = (br.widthIn ?? 1.5) * IN;
    const thick = ((br.mils ?? 33) / 950) * IN;
    rows.forEach((z, i) => {
      // Whatever steel or opening stands in the row's way stops it: it starts again on the far side.
      const reach = strap ? half + thick : ((crc as CfsShape).depthIn * IN) / 2;
      const inner = strap ? half : -1;
      const [lowZ, highZ] = strap ? [z - bandMm / 2, z + bandMm / 2] : [z, z + (crc as CfsShape).flangeIn * IN];
      const steel = members.filter((m) => !m.key.startsWith("bridge-") && !m.key.startsWith("strap-")).flatMap((m) => m.boxes
        .filter((x) => x.z0 < highZ - 0.05 && x.z1 > lowZ + 0.05 && x.v0 < reach - 0.05 && x.v1 > -reach + 0.05 && (x.v1 > inner + 0.05 || x.v0 < -inner - 0.05))
        .map((x): [number, number, string] => [x.u0, x.u1, m.openingId ?? m.key]));
      const gaps = input.openings.filter((o) => o.sillMm < highZ && o.sillMm + o.heightMm > lowZ).map((o): [number, number, string] => [o.centerMm - o.widthMm / 2, o.centerMm + o.widthMm / 2, o.id]);
      const breaks = [...steel, ...gaps].sort((x, y) => x[0] - y[0]);
      let a = uStart + B / 2;
      let tag = "start";
      const named = new Map<string, number>();
      const piece = (u0: number, u1: number, after: string) => {
        // A row holds what it runs through: a scrap between two webs with no punchout there is not a brace.
        const through = members.filter((m) => (m.u0 + m.u1) / 2 > u0 - 1 && (m.u0 + m.u1) / 2 < u1 + 1 && m.z0 < z && m.z1 > z && (strap ? m.boxes.length > 3 && m.u1 - m.u0 < 2 * B : m.punchoutsMm?.includes(z)));
        if (u1 - u0 < B || through.length < 2) return;
        const nth = (named.get(after) ?? 0) + 1;
        named.set(after, nth);
        const name = nth > 1 ? `${after}-${nth}` : after;
        if (strap) {
          for (const [face, v0] of [["a", -half - thick], ["b", half]] as const) {
            push(`strap-${i + 1}-${name}-${face}`, "strap", `${br.widthIn ?? 1.5}in x ${br.mils ?? 33}mil strap`, u1 - u0, [box(u0, u1, v0, v0 + thick, z - bandMm / 2, z + bandMm / 2)]);
          }
        } else if (crc) {
          const w = (crc.depthIn * IN) / 2;
          const c = crc.thicknessIn * IN;
          const f = crc.flangeIn * IN;
          push(`bridge-${i + 1}-${name}`, "bridging", crc.designation, u1 - u0, [box(u0, u1, -w, w, z, z + c), box(u0, u1, -w, -w + c, z + c, z + f), box(u0, u1, w - c, w, z + c, z + f)]);
        }
      };
      for (const [lo, hi, id] of breaks) {
        piece(a, lo, tag);
        if (hi > a) { a = hi; tag = `after-${id}`; }
      }
      piece(a, uEnd - B / 2, tag);
    });
  }
  if (unpunched.length) findings.push({ code: "punchouts-left-out", severity: "info", message: `${unpunched.length} short pieces leave out punchouts that would be within ${p?.endClearIn ?? 0} in of an end: ${unpunched.slice(0, 6).join(", ")}${unpunched.length > 6 ? ", and more" : ""}.` });
  return done();
}

export interface CfsCutRow { readonly designation: string; readonly role: CfsWallRole; readonly lengthMm: number; readonly count: number }

/** Pieces to cut, by designation, role and length to the millimetre. */
export function cfsCutList(members: readonly CfsWallMember[]): CfsCutRow[] {
  const rows = new Map<string, CfsCutRow>();
  for (const m of members) {
    const lengthMm = Math.round(m.lengthMm);
    const key = `${m.designation}|${m.role}|${lengthMm}`;
    rows.set(key, { designation: m.designation, role: m.role, lengthMm, count: (rows.get(key)?.count ?? 0) + 1 });
  }
  return [...rows.values()].sort((a, b) => a.designation.localeCompare(b.designation) || a.role.localeCompare(b.role) || b.lengthMm - a.lengthMm);
}
