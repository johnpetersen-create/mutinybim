// SPDX-License-Identifier: Apache-2.0
import { elbowFrame, fittingBody, ringPoint, type FittingBody, type FittingMesh, type Ring } from "../routing/fittings/geometry";
import { add3, dot3, hostedPoints, len3, scale3, sub3, unit3 } from "../routing/geometry";
import { AIR_RUN_DOMAIN, TAP_FITTING, ELBOW_FITTING, type RunFitting, type RunPoint, type RunSegment } from "../routing/types";
import type { FieldResolverDef } from "../fields/resolver";
import { stockSizeText, type UnitSystem } from "../display-units";
import { asElementId, type BimElement } from "../types";
import { insulationEnvelope } from "./insulation";

/**
 * The closed shell a fitting's insulation is written with in an IFC export, or the reason it has none (#2332).
 *
 * Two fitting shapes get one: a smooth radius elbow (one continuous tube, the layer grown about the metal's
 * centre line) and a conical tap on a flat face of a bare rectangular trunk (the cone and its collar offset normally
 * to their own surfaces, between the tap's own trim planes). Anything else keeps its thickness and material in the
 * file with no shape, and says why, one line per fitting. The IFC writer and `ifc.fittingInsulation` both read this,
 * so the export's warning and the script read never disagree.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type FittingInsulationShell =
  /** The shell, in millimetres from the fitting's own point (`position`), as a closed triangle mesh. */
  | { readonly shape: "radius_elbow" | "conical_tap"; readonly mesh: FittingMesh; readonly reason: null }
  /** No shell: why, as one plain sentence fragment (the export's warning ends with it). */
  | { readonly shape: null; readonly mesh: null; readonly reason: string };

/** A wrap or liner on a trunk is one continuous tube: it is not cut where a tap leaves it. */
export const TAP_ON_WRAPPED_TRUNK_REASON = "the trunk wrap is exported without a cutout for this tap";

const EPS_MM = 1e-6;
const ROUND_SIDES = 32;
const finite = (p: RunPoint): boolean => [p.x, p.y, p.z].every(Number.isFinite);
const sameLength = (a: number, b: number): boolean => Math.abs(a - b) <= EPS_MM;
const cross = (a: RunPoint, b: RunPoint): RunPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const none = (reason: string): FittingInsulationShell => ({ shape: null, mesh: null, reason });

/**
 * Join an outer and an inner set of rings with outward-facing triangles, including the annular ends; the bore stays
 * open. Positions are taken from `origin`. Null where a ring's outside is not wider than its inside on both axes.
 */
export function hollowTubeMesh(rings: readonly Ring[], inner: readonly Ring[], origin: RunPoint): FittingMesh | null {
  const first = rings[0];
  if (!first || rings.length < 2 || rings.length !== inner.length) return null;
  const positions: number[] = [];
  const indices: number[] = [];
  const n = first.shape === "rect" ? 4 : ROUND_SIDES;
  // Ring i's point j on the outside is i*2n + j, on the inside i*2n + n + j.
  for (const [i, outside] of rings.entries()) {
    const inside = inner[i];
    if (!inside || !(len3(outside.a) > len3(inside.a) && len3(outside.b) > len3(inside.b))) return null;
    for (const r of [outside, inside]) {
      for (let j = 0; j < n; j++) {
        const p = ringPoint(r, (2 * Math.PI * j) / n + (n === 4 ? Math.PI / 4 : 0));
        positions.push(p.x - origin.x, p.y - origin.y, p.z - origin.z);
      }
    }
  }
  const o = (i: number, j: number) => i * 2 * n + (j % n);
  const w = (i: number, j: number) => i * 2 * n + n + (j % n);
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let j = 0; j < n; j++) {
      indices.push(o(i, j), o(i, j + 1), o(i + 1, j + 1), o(i, j), o(i + 1, j + 1), o(i + 1, j));
      indices.push(w(i, j), w(i + 1, j + 1), w(i, j + 1), w(i, j), w(i + 1, j), w(i + 1, j + 1));
    }
  }
  const last = rings.length - 1;
  for (let j = 0; j < n; j++) {
    indices.push(o(0, j), w(0, j), w(0, j + 1), o(0, j), w(0, j + 1), o(0, j + 1));
    indices.push(o(last, j), w(last, j + 1), w(last, j), o(last, j), o(last, j + 1), w(last, j + 1));
  }
  return { positions, indices };
}

/** A smooth radius bend: one continuous tube, the layer grown about the metal's centre line as the drawings show it. */
function elbowShell(elements: Elements, fitting: RunFitting, body: FittingBody): FittingInsulationShell {
  const layer = fitting.insulation;
  const tube = body.tubes[0];
  if (!layer || body.family?.geometry !== "radius_elbow" || body.tubes.length !== 1 || !tube || tube.faceted) {
    return none("only a smooth radius elbow or a conical tap gets an insulation shell so far");
  }
  const turn = elbowFrame(fitting, elements);
  if (!turn) return none("the elbow's turn could not be read from its two ports");
  const extra = layer.kind === "wrap" ? layer.thicknessMm : 0;
  if (!((body.radiusMm ?? 0) > turn.planeDim / 2 + extra)) return none("the layer would fold over the inside of this bend");
  if (!(layer.thicknessMm > 0)) return none("its insulation has no thickness");
  const liner = layer.kind === "liner";
  if (liner && tube.rings.some((r) => Math.min(len3(r.a), len3(r.b)) - layer.thicknessMm < 1)) return none("the liner would close the opening");
  const skin = insulationEnvelope({ elements }, fitting)[0]?.rings;
  const mesh = skin ? (liner ? hollowTubeMesh(tube.rings, skin, fitting.position) : hollowTubeMesh(skin, tube.rings, fitting.position)) : null;
  return mesh ? { shape: "radius_elbow", mesh, reason: null } : none("the layer's faces could not be drawn around this elbow");
}

/** Make a single closed annular shell. Outer and inner stations may have different axial locations. */
function shellMesh(origin: RunPoint, sections: readonly (readonly [Ring, Ring])[]): FittingMesh | null {
  const n = ROUND_SIDES;
  const positions: number[] = [];
  const indices: number[] = [];
  const corners = new Set<string>();
  for (const pair of sections) {
    for (const section of pair) for (let j = 0; j < n; j++) {
      const local = sub3(ringPoint(section, (2 * Math.PI * j) / n), origin);
      if (!finite(local)) return null;
      // The IFC writer rounds local corners to 0.01 mm. Do not call the result closed if that merges any corners.
      const key = [local.x, local.y, local.z].map((v) => Math.round(v * 100)).join(",");
      if (corners.has(key)) return null;
      corners.add(key);
      positions.push(local.x, local.y, local.z);
    }
  }
  const o = (i: number, j: number) => i * 2 * n + (j % n);
  const w = (i: number, j: number) => o(i, j) + n;
  for (let i = 0; i + 1 < sections.length; i++) for (let j = 0; j < n; j++) {
    indices.push(o(i, j), o(i, j + 1), o(i + 1, j + 1), o(i, j), o(i + 1, j + 1), o(i + 1, j));
    indices.push(w(i, j), w(i + 1, j + 1), w(i, j + 1), w(i, j), w(i + 1, j), w(i + 1, j + 1));
  }
  const end = sections.length - 1;
  for (let j = 0; j < n; j++) {
    indices.push(o(0, j), w(0, j), w(0, j + 1), o(0, j), w(0, j + 1), o(0, j + 1));
    indices.push(o(end, j), w(end, j + 1), w(end, j), o(end, j), o(end, j + 1), w(end, j + 1));
  }
  const point = (index: number): RunPoint => {
    const rounded = (axis: number) => Math.round((positions[3 * index + axis] ?? NaN) * 100);
    return { x: rounded(0), y: rounded(1), z: rounded(2) };
  };
  for (let i = 0; i < indices.length; i += 3) {
    const a = point(indices[i] ?? -1), b = point(indices[i + 1] ?? -1), c = point(indices[i + 2] ?? -1);
    if (len3(cross(sub3(b, a), sub3(c, a))) === 0) return null;
  }
  return { positions, indices };
}

/** Why the tap's trunk can't carry a shell's mouth at all, or the trunk when it can: a bare, level, straight rectangular run that names the tap. */
function tapTrunk(elements: Elements, fitting: RunFitting): RunSegment | string {
  const attachment = fitting.host;
  const host = attachment ? elements[attachment.segmentId] : undefined;
  if (!attachment || host?.kind !== "run_segment" || ("deleted" in host && host.deleted)) return "the tap is not on a trunk this model holds";
  if (host.insulation?.kind === "wrap") return TAP_ON_WRAPPED_TRUNK_REASON;
  if (host.domain !== AIR_RUN_DOMAIN || host.flex || host.size?.shape !== "rect" || host.size.openWallMm !== undefined) {
    return "the tap's trunk is not a closed rectangular run with a flat face";
  }
  if (host.levelId !== fitting.levelId || host.systemId !== fitting.systemId || !Array.isArray(host.branches) || !host.branches.includes(fitting.id)) {
    return "the tap and its trunk do not name each other on one level and system";
  }
  const span = sub3(host.end, host.start);
  if (!finite(span) || Math.abs(span.z) > EPS_MM || len3(span) <= EPS_MM || !(host.size.width > 0) || !(host.size.height > 0)) {
    return "the tap's trunk is not a level straight run";
  }
  if (attachment.side !== 1 && attachment.side !== -1) return "the tap does not say which side of its trunk it leaves";
  if (attachment.face !== undefined && attachment.face !== "top" && attachment.face !== "bottom") return "the tap does not leave a side, top or bottom face of its trunk";
  return host;
}

/**
 * Why the trunk's flat face can't close the space on one side of the tap's inlet plane, or null when it can. The
 * stored link, face and native loft must agree, and the whole mouth must lie inside the supporting face.
 */
function tapMouthIssue(trunk: RunSegment, fitting: RunFitting, center: RunPoint, outward: RunPoint, radius: number): string | null {
  const attachment = fitting.host;
  if (!attachment || trunk.size?.shape !== "rect" || (attachment.side !== 1 && attachment.side !== -1)) return "the tap is not on a trunk this model holds";
  const authored = hostedPoints(trunk, attachment.s, attachment.side, attachment.dir, attachment.face, attachment.t);
  if (!finite(authored.branch) || len3(sub3(authored.branch, center)) > EPS_MM || len3(sub3(authored.outward, outward)) > EPS_MM) {
    return "the tap's mouth is not where its trunk face puts it";
  }
  const span = sub3(trunk.end, trunk.start);
  const length = len3(span);
  const u = unit3(span), side = { x: -u.y, y: u.x, z: 0 };
  const top = Math.abs(outward.z) > 0.5;
  const across = top ? side : { x: 0, y: 0, z: 1 };
  const depth = top ? trunk.size.height / 2 : trunk.size.width / 2;
  const halfFace = top ? trunk.size.width / 2 : trunk.size.height / 2;
  const relative = sub3(center, trunk.start);
  const at = dot3(relative, u);
  // Keep the entire mouth on the flat face and the shell strictly outward of its plane.
  // hostedPoints rounds both the station and the face to 0.001 mm in model coordinates.
  const faceTolerance = 0.002;
  if (Math.abs(dot3(relative, outward) - depth) > faceTolerance) return "the tap's mouth is not on its trunk's face";
  if (Math.abs(dot3(relative, across)) + radius > halfFace + EPS_MM || at - radius < -EPS_MM || at + radius > length + EPS_MM) {
    return "the insulated mouth would overhang its trunk's flat face";
  }
  return null;
}

/** Exact piecewise circular loft for the native straight-axis cone and its collar. */
function conicalTapShell(elements: Elements, fitting: RunFitting, body: FittingBody): FittingInsulationShell {
  const insulation = fitting.insulation;
  const tube = body.tubes[0], port = fitting.ports[0];
  const shapeless = none("the conical tap's body is not the library's cone and collar");
  if (!insulation) return shapeless;
  const { thicknessMm: t, kind } = insulation;
  if (!Number.isFinite(t) || t <= EPS_MM) return none("its insulation has no thickness");
  // The trunk first: its shape decides the tap's body.
  const trunk = tapTrunk(elements, fitting);
  if (typeof trunk === "string") return none(trunk);
  if (fitting.fittingType !== TAP_FITTING || fitting.domain !== AIR_RUN_DOMAIN || fitting.ports.length !== 1
      || body.tubes.length !== 1 || body.plates.length !== 0 || !port || port.size?.shape !== "round" || !tube?.faceted || tube.rings.length !== 3) return shapeless;
  const [first, mid, last] = tube.rings;
  if (!first || !mid || !last || !finite(first.center) || !finite(port.direction) || !finite(port.position)
      || len3(sub3(first.center, port.position)) > EPS_MM) return shapeless;
  const outward = unit3(port.direction), width = unit3(first.a), height = unit3(first.b);
  if (!finite(width) || !finite(height) || Math.abs(dot3(width, height)) > EPS_MM || len3(sub3(cross(width, height), outward)) > EPS_MM) return shapeless;
  const station = (r: Ring) => dot3(sub3(r.center, first.center), outward);
  for (const r of [first, mid, last]) {
    const delta = sub3(r.center, first.center);
    if (r.shape !== "round" || !finite(delta) || !finite(r.a) || !finite(r.b) || !sameLength(len3(r.a), len3(r.b))
        || len3(sub3(delta, scale3(outward, station(r)))) > EPS_MM
        || len3(sub3(unit3(r.a), width)) > EPS_MM || len3(sub3(unit3(r.b), height)) > EPS_MM) return shapeless;
  }
  const joinAt = station(mid), endAt = station(last), mouthRadius = len3(first.a), outletRadius = len3(last.a);
  if (joinAt <= EPS_MM || endAt - joinAt <= EPS_MM || mouthRadius - outletRadius <= EPS_MM
      || !sameLength(len3(mid.a), outletRadius) || !sameLength(port.size.diameter / 2, outletRadius)) return shapeless;

  // In the axial section r(z) has slope m on the cone. Offset its line by normal distance t, not radial distance t:
  // its intercept moves by t * sqrt(1 + m²). The shifted cone and collar meet at a new station.
  const m = (outletRadius - mouthRadius) / joinAt;
  const offset = kind === "wrap" ? t : -t;
  const shift = offset * Math.hypot(1, m);
  const raisedMouth = mouthRadius + shift, raisedOutlet = outletRadius + offset;
  const offsetJoin = joinAt + (offset - shift) / m;
  if (raisedMouth <= EPS_MM || raisedOutlet <= EPS_MM || offsetJoin <= EPS_MM || endAt - offsetJoin <= EPS_MM) {
    return none(kind === "liner" ? "the liner would close the opening" : "the layer is too thick for the cone and its collar");
  }
  const issue = tapMouthIssue(trunk, fitting, first.center, outward, Math.max(mouthRadius, raisedMouth));
  if (issue) return none(issue);

  const ring = (z: number, radius: number): Ring => ({
    shape: "round", center: add3(first.center, scale3(outward, z)), a: scale3(width, radius), b: scale3(height, radius),
  });
  const shifted = [ring(0, raisedMouth), ring(offsetJoin, raisedOutlet), ring(endAt, raisedOutlet)] as const;
  const section = (skin: Ring, metal: Ring): readonly [Ring, Ring] => kind === "wrap" ? [skin, metal] : [metal, skin];
  const mesh = shellMesh(fitting.position, [section(shifted[0], first), section(shifted[1], mid), section(shifted[2], last)]);
  return mesh ? { shape: "conical_tap", mesh, reason: null } : none("the layer is too thin to write apart from the metal");
}

/**
 * The insulation shell of a fitting, or why it has none. Null for a fitting with no insulation. Never throws: a body
 * that does not resolve is a reason too.
 */
export function fittingInsulationShell(elements: Elements, fitting: RunFitting): FittingInsulationShell | null {
  if (!fitting.insulation) return null;
  let body: FittingBody;
  try {
    body = fittingBody(elements, fitting);
  } catch {
    return none("the fitting's shape did not resolve");
  }
  if (body.family?.geometry === "conical_tap") return conicalTapShell(elements, fitting, body);
  if (fitting.fittingType === ELBOW_FITTING && fitting.family) return elbowShell(elements, fitting, body);
  return none("only a smooth radius elbow or a conical tap gets an insulation shell so far");
}

/** The field path a block or tag reads a fitting's IFC insulation shell by: `{ifc_insulation_shell}` with the fitting as its subject. */
export const IFC_INSULATION_SHELL_FIELD = "ifc_insulation_shell";

const SHAPE_WORDS = { radius_elbow: "smooth radius elbow", conical_tap: "conical tap" } as const;

/** One line: what the IFC file writes for a fitting's insulation, and why when it writes no shape. Empty for a fitting with none. */
export function fittingInsulationShellText(elements: Elements, fitting: RunFitting, units?: UnitSystem): string {
  const shell = fittingInsulationShell(elements, fitting);
  const layer = fitting.insulation;
  if (!shell || !layer) return "";
  const what = `${fitting.id}: ${stockSizeText(layer.thicknessMm, units)} ${layer.kind}`;
  return shell.shape
    ? `${what}. The IFC file writes it as a closed shell around the ${SHAPE_WORDS[shell.shape]}.`
    : `${what}. The IFC file keeps its thickness with no shape: ${shell.reason}.`;
}

/** `{ifc_insulation_shell}` on an insulated fitting, read from the model each print. Empty on anything else. */
export const IFC_INSULATION_SHELL_FIELD_RESOLVER: FieldResolverDef = {
  id: IFC_INSULATION_SHELL_FIELD,
  resolveRank: 41,
  listRank: 81,
  // A block's one-line answer, not a value for tag and column pickers.
  paths: [],
  resolvable: (path) => path === IFC_INSULATION_SHELL_FIELD,
  computedBare: new Set([IFC_INSULATION_SHELL_FIELD]),
  resolve(elements, elementId, path, opts) {
    if (path !== IFC_INSULATION_SHELL_FIELD) return null;
    const fitting = elements[elementId];
    const text = fitting?.kind === "run_fitting" ? fittingInsulationShellText(elements, fitting, opts.unitSystem) : "";
    return { value: text || null, text };
  },
  // A tap's shell depends on its trunk: a wrap put on or taken off the trunk changes the answer.
  reads(elements, elementId) {
    const fitting = elements[elementId];
    return fitting?.kind === "run_fitting" && fitting.host ? [asElementId(fitting.host.segmentId)] : [];
  },
};
