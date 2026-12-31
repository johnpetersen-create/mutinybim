import { isIpc2021Basis } from "@permitzip/bim-calc";
import {
  add3,
  articleFor,
  DEFAULT_UNIT_SYSTEM,
  elementsOfKind,
  insertPartOnRun,
  len3,
  lengthText,
  levelElevationOf,
  nominalInOf,
  runLabel,
  runNeighbours,
  scale3,
  segmentAxis,
  serviceOf,
  straightPiece,
  sub3,
  unitSystemOf,
  type BimElement,
  type Command,
  type EditBatchCommand,
  type ElementId,
  type GhostPlacement,
  type ModelState,
  type PartTypeDefinition,
  type ProposerAnswer,
  type ProposerDef,
  type ProposerRequest,
  type RunPoint,
  type RunSegment,
  type UnitSystem,
} from "@permitzip/bim-kernel";
import { builtinPartType, executeCommand } from "@permitzip/bim-kernel";
import { activePackSet, isPackRefusal, modelStatePackSet } from "@permitzip/bim-kernel/packs";
import { sewerConnectionOf } from "./read";
import { CLEANOUT_PROPOSAL_WORDS } from "../ui";
import { projectPlumbingSettings } from "../routing/pipe/plumbing-catalog";
import { cleanoutEditionDefaults, DEFAULT_PLUMBING_CODE_RULES, resolvePlumbingCodeRulesFromEntry, type CleanoutSpacingBand, type ResolvedPlumbingCodeRules } from "../routing/pipe/plumbing-settings";

/**
 * Cleanouts proposed on a selected drain (round 14 P14). The drain is walked
 * from the selected pieces along its own ends — through bends, transitions
 * and in-line parts, never along branches — and cleanouts are proposed as
 * ghosts where they are usually wanted:
 *
 *   - the upper end of the horizontal drain (also the base of a stack that turns into it),
 *     unless it is a fixture's own short drain (the trap is the way in there),
 *   - each change of direction greater than 45°,
 *   - every 100 ft of developed length,
 *   - where the drain meets the sewer connection.
 *
 * Pieces on several drain lines (a system's horizontal drains, as the script kit gives them) are each
 * proposed on, so every spot `missingCleanoutFindings` flags (base of stack, spacing, change of
 * direction, building exit) gets a cleanout proposed. A spot that already has a cleanout within 3 ft is skipped. Approve puts
 * each cleanout on the pipe through the kernel's `insertPartOnRun`, all in
 * one undo step. Firm or code specifics (spacing for small drains, a
 * jurisdiction's amendments) are the firm's to set; the spacing here is an
 * option with this default.
 */

export const CLEANOUT_PROPOSER_ID = "plumbing.cleanouts";
/** The starter in-line cleanout (4"); other sizes are the same type at the drain's size. */
export const CLEANOUT_INLINE_TYPE_ID = "builtin:plumbing-cleanout-inline@1";

const FT = 304.8;
const IN = 25.4;
const DEFAULT_SPACING_FT = 100;
/** Minimum center-to-center clearance (mm) between two cleanouts so fittings never overlap. */
const CLEANOUT_OVERLAP_CLEARANCE_MM = 600;
/** Clear distance from a bend or an end to the cleanout's near face. */
const CLEAR_MM = 150;

/**
 * Default horizontal drain cleanout spacing (IPC/VPC 2021 708.1.1):
 * 100 ft for all sizes. Overridable per-call
 * (`options.spacingFt` or `options.spacingBySize`) or via project
 * `plumbing_settings` (`cleanoutSpacingFt` / `cleanoutSpacingBySize`).
 */
export const DEFAULT_CLEANOUT_SPACING_BY_SIZE: readonly CleanoutSpacingBand[] = DEFAULT_PLUMBING_CODE_RULES.cleanouts.spacingBySize;

export interface CleanoutSpacingOptions {
  /** Flat override (ft) for all drain sizes. */
  readonly spacingFt?: number;
  /** Per-size bands (`maxNominalIn` ascending -> `spacingFt`). */
  readonly spacingBySize?: readonly CleanoutSpacingBand[];
}

/** Resolve maximum developed cleanout spacing (ft) for a horizontal drain of `nominalIn`. */
export function cleanoutSpacingForSizeFt(nominalIn: number, options: CleanoutSpacingOptions = {}): number {
  if (typeof options.spacingFt === "number" && Number.isFinite(options.spacingFt) && options.spacingFt > 0) {
    return options.spacingFt;
  }
  const bands = options.spacingBySize && options.spacingBySize.length > 0 ? options.spacingBySize : DEFAULT_CLEANOUT_SPACING_BY_SIZE;
  const sorted = [...bands]
    .filter((b) => Number.isFinite(b.maxNominalIn) && b.maxNominalIn > 0 && Number.isFinite(b.spacingFt) && b.spacingFt > 0)
    .sort((a, b) => a.maxNominalIn - b.maxNominalIn);
  const matched = sorted.find((b) => nominalIn <= b.maxNominalIn + 1e-6);
  return matched?.spacingFt ?? sorted[sorted.length - 1]?.spacingFt ?? DEFAULT_SPACING_FT;
}

function parseSpacingBands(raw: unknown): readonly CleanoutSpacingBand[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CleanoutSpacingBand[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const maxNominalIn = (item as Record<string, unknown>).maxNominalIn;
    const spacingFt = (item as Record<string, unknown>).spacingFt;
    if (typeof maxNominalIn === "number" && Number.isFinite(maxNominalIn) && maxNominalIn > 0 && typeof spacingFt === "number" && Number.isFinite(spacingFt) && spacingFt > 0) {
      out.push({ maxNominalIn, spacingFt });
    }
  }
  return out.length > 0 ? out : undefined;
}

type Elements = Readonly<Record<string, BimElement>>;

export type CleanoutSpot = "upper_end" | "stack_base" | "direction_change" | "spacing" | "sewer_connection";

/** A proposed cleanout: where it goes on which pipe, as the generic ghost plus the run position Approve needs. */
export interface CleanoutGhost extends GhostPlacement {
  readonly segmentId: ElementId;
  /** Along the pipe from its start (mm): where the cleanout's middle goes. */
  readonly atMm: number;
  readonly spot: CleanoutSpot;
  /** The in-line cleanout type at this drain's size. */
  readonly partType: PartTypeDefinition;
}

export interface CleanoutAnswer extends ProposerAnswer {
  readonly ghosts: readonly CleanoutGhost[];
}

interface Piece {
  readonly seg: RunSegment;
  /** True when flow runs from the piece's end to its start (we walked it backwards). */
  readonly reversed: boolean;
  /** The fitting or part we arrived through (null for the first piece). */
  readonly via: BimElement | null;
}

function drainPiece(elements: Elements, id: string): RunSegment | null {
  const el = elements[id];
  if (el?.kind !== "run_segment" || el.domain !== "pipe") return null;
  const system = elements[el.systemId];
  return system?.kind === "mep_system" && serviceOf(system.systemKind) === "drainage" ? el : null;
}

const upright = (seg: RunSegment): boolean => {
  const d = sub3(seg.end, seg.start);
  return Math.abs(d.z) > Math.hypot(d.x, d.y);
};

/** The next drain piece from `seg`'s `end`: directly, through a two-port fitting, or through a part's in-line pair. */
function stepFrom(elements: Elements, seg: RunSegment, end: "start" | "end"): { seg: RunSegment; arrived: "start" | "end"; via: BimElement | null } | null {
  const link = seg.links[end];
  if (!link) return null;
  const next = elements[link.elementId];
  if (next?.kind === "run_segment") return link.port === "start" || link.port === "end" ? { seg: next, arrived: link.port, via: null } : null;
  let out: { elementId: string; port: string } | undefined;
  if (next?.kind === "run_fitting" && !next.host && next.ports.length === 2) out = next.ports.find((p) => p.id !== link.port)?.link;
  if (next?.kind === "part") {
    const others = Object.entries(next.links ?? {}).filter(([port]) => port !== link.port);
    if (others.length === 1) out = others[0]?.[1];
  }
  const target = out ? drainPiece(elements, out.elementId) : null;
  if (!out || !target || (out.port !== "start" && out.port !== "end") || target.systemId !== seg.systemId) return null;
  return { seg: target, arrived: out.port, via: next ?? null };
}

/** The selected drain, upstream first: the horizontal pieces joined end to end with the selection. */
export function drainLine(elements: Elements, selected: readonly string[]): Piece[] {
  const start = selected.map((id) => drainPiece(elements, id)).find((s): s is RunSegment => s !== null && !upright(s));
  if (!start) return [];
  const seen = new Set<string>([start.id]);
  const walk = (from: RunSegment, end: "start" | "end"): Array<{ seg: RunSegment; arrived: "start" | "end"; via: BimElement | null }> => {
    const out: Array<{ seg: RunSegment; arrived: "start" | "end"; via: BimElement | null }> = [];
    let cur = from;
    let leave = end;
    for (let guard = 0; guard < 10_000; guard += 1) {
      const s = stepFrom(elements, cur, leave);
      if (!s || seen.has(s.seg.id) || upright(s.seg)) break;
      seen.add(s.seg.id);
      out.push(s);
      cur = s.seg;
      leave = s.arrived === "start" ? "end" : "start";
    }
    return out;
  };
  const forward = walk(start, "end");
  const backward = walk(start, "start");
  // In start→end order of `start`: backward pieces reversed, then start, then forward.
  const ordered: Array<{ seg: RunSegment; reversed: boolean; via: BimElement | null }> = [];
  for (let i = backward.length - 1; i >= 0; i -= 1) {
    const b = backward[i];
    if (!b) continue;
    // Walking backwards we arrived at b's end that faces `start`: it runs start→end along the line when we arrived at its end.
    ordered.push({ seg: b.seg, reversed: b.arrived !== "end", via: null });
  }
  ordered.push({ seg: start, reversed: false, via: null });
  for (const f of forward) ordered.push({ seg: f.seg, reversed: f.arrived !== "start", via: f.via });
  // Flow runs downhill: the line's higher end is upstream.
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (!first || !last) return [];
  const zOf = (p: { seg: RunSegment; reversed: boolean }, which: "head" | "tail") => {
    const end = (which === "head") !== p.reversed ? "start" : "end";
    return levelElevationOf(elements, p.seg.levelId) + p.seg[end].z;
  };
  const flipped = zOf(last, "tail") > zOf(first, "head") + 0.5;
  const line = flipped ? [...ordered].reverse().map((p) => ({ ...p, reversed: !p.reversed })) : ordered;
  // `via` is what joins a piece to the one before it in flow order.
  return line.map((p, i) => ({ seg: p.seg, reversed: p.reversed, via: i === 0 ? null : joinBetween(elements, line[i - 1]?.seg, p.seg) }));
}

function joinBetween(elements: Elements, a: RunSegment | undefined, b: RunSegment): BimElement | null {
  if (!a) return null;
  for (const end of ["start", "end"] as const) {
    const link = a.links[end];
    if (!link) continue;
    if (link.elementId === b.id) return null;
    const el = elements[link.elementId];
    if (el?.kind === "run_fitting" && el.ports.some((p) => p.link?.elementId === b.id)) return el;
    if (el?.kind === "part" && Object.values(el.links ?? {}).some((l) => l.elementId === b.id)) return el;
  }
  return null;
}

export const isCleanoutPart = (elements: Elements, el: BimElement | null | undefined): boolean => {
  if (el?.kind !== "part") return false;
  const type = elements[el.typeId];
  if (type?.kind === "part_type") {
    if (/cleanout/i.test(`${type.definition.familyName} ${type.definition.typeName}`)) return true;
    const starter = type.definition.typeValues.default_connection_type;
    if (typeof starter === "string" && /^(FCO|WCO|CO)$/i.test(starter.trim())) return true;
  }
  return /cleanout/i.test(el.typeId) || /^(FCO|WCO|CO)(?:[-_\s]|\d|$)/i.test(el.mark.trim());
};

export const isCleanoutFitting = (el: BimElement | null | undefined): boolean => {
  return el?.kind === "run_fitting" && /cleanout/i.test(el.family ?? "");
};

/** Clear space in front of a cleanout's plug (IPC 708.1.10): 18" for a drain of 6" and smaller, 36" for 8" and larger. */
export function cleanoutClearanceMm(nominalIn: number): number {
  return (nominalIn > 6 + 0.01 ? 36 : 18) * IN;
}

/**
 * The starter catalogue supplies cast iron no-hub and PVC solvent-weld cleanouts only.
 * Keep the legacy cast iron default for callers without a material. Never substitute
 * a different material or assume a transition fitting on an explicitly sized run.
 */
export function cleanoutInlineType(nominalIn: number, material?: string): { readonly typeId: string; readonly definition: PartTypeDefinition } | null {
  const base = builtinPartType(CLEANOUT_INLINE_TYPE_ID);
  if (!base) return null;
  if (material !== undefined && material !== "cast_iron" && material !== "pvc") return null;
  const pvc = material === "pvc";
  const clearance = cleanoutClearanceMm(nominalIn);
  if (!pvc && Math.abs(nominalIn - 4) < 0.01 && base.definition.typeValues.cleanout_clearance === clearance) return { typeId: CLEANOUT_INLINE_TYPE_ID, definition: base.definition };
  const label = `${Math.round(nominalIn * 100) / 100}"`;
  const size = String(Math.round(nominalIn * 100)).padStart(4, "0");
  const typeValues = { ...base.definition.typeValues, connection_size: nominalIn * IN, cleanout_clearance: clearance };
  if (!pvc) {
    return { typeId: `plumbing.cleanout_inline.${size}`, definition: { ...base.definition, typeName: `${label} wye with plug`, typeValues } };
  }
  return {
    typeId: `plumbing.cleanout_inline.pvc.${size}`,
    definition: {
      ...base.definition,
      typeName: `${label} PVC wye with plug`,
      typeValues: { ...typeValues, material_id: "plumbing_gas.pvc_white" },
      connectors: base.definition.connectors.map((c) => (c.domain === "pipe" ? { ...c, endType: "plumbing_gas.solvent_weld" } : c)),
    },
  };
}

/** Most pipe (mm) between a drain's upper end and a fixture for that end to be the fixture's own drain (its trap arm and tail). */
const FIXTURE_DRAIN_MAX_MM = 1800;

/** Nominal drain sizes (in.), smallest first: "one size larger" in IPC 708.1.5 Exception 1 is the next one up. */
const DRAIN_SIZES_IN = [1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15] as const;
const nextSizeUpIn = (inches: number): number => DRAIN_SIZES_IN.find((s) => s > inches + 0.01) ?? inches;

/** Installation evidence belongs to one fixture. A type or family name cannot prove field access. */
const ACCESS_KIND = "plumbing_gas.cleanout_access";
const FIRST_TURN_MM = "plumbing_gas.cleanout_first_turn_mm";
export const CLEANOUT_ACCESS_PARAMETERS: import("@permitzip/bim-kernel").PackParameterSet = {
  id: "plumbing_gas.cleanout_access",
  label: "Fixture cleanout access",
  parameters: [
    {
      key: ACCESS_KIND, classes: ["mep.plumbing_fixture"], valueType: "choice", group: "Cleanout access",
      label: "Confirmed removable access", choices: ["unverified", "integral_trap", "removable_trap"],
      description: "Confirm removal without altering concealed piping. For a removable P-trap verify slip or ground joints and the modeled trap size.",
    },
    {
      key: FIRST_TURN_MM, classes: ["mep.plumbing_fixture"], valueType: "quantity", kind: "length", unit: "mm", group: "Cleanout access",
      label: "Verified horizontal reach to first turn",
      description: "Project confirmation that removal provides access at the first required turn, measured along the horizontal drain. Leave blank when unverified.",
    },
  ],
};

/** A cleanout equivalent at a drain's upper end (IPC 708.1.6): the fixture it is the drain of, and the largest drain it serves. */
export interface CleanoutEquivalent {
  readonly fixtureId: ElementId;
  readonly firstTurnMm: number;
  readonly kind: "integral_trap" | "removable_trap";
  /** The largest drain (in.) it serves: a removable P-trap one size above its own (708.1.5 Exception 1); an integral trap any. */
  readonly maxDrainIn: number;
  readonly words: string;
}

/** Whether a fixture's trap counts as a cleanout (IPC 708.1.6), and for what size of drain. Only the installation can confirm access. */
export function fixtureCleanoutEquivalent(elements: Elements, part: BimElement | undefined): CleanoutEquivalent | null {
  if (part?.kind !== "part") return null;
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  const def = type.definition;
  if (def.category !== "plumbing_fixture") return null;
  const kind = part.values?.[ACCESS_KIND];
  if (kind !== "integral_trap" && kind !== "removable_trap") return null;
  const reach = part.values?.[FIRST_TURN_MM];
  const firstTurnMm = typeof reach === "number" && Number.isFinite(reach) && reach > 0 ? reach : 0;
  const drain = def.connectors.find((c) => c.domain === "pipe" && (c.systemKind === "sanitary" || c.systemKind === "grease_waste"));
  const trapMm = typeof drain?.diameter === "number" ? drain.diameter : typeof def.typeValues.connection_size === "number" ? def.typeValues.connection_size : null;
  const trapIn = trapMm ? Math.round((trapMm / IN) * 100) / 100 : null;
  const name = part.mark.trim() || part.id;
  if (!drain) return null;
  if (kind === "integral_trap") return { fixtureId: part.id, kind, firstTurnMm, maxDrainIn: Infinity, words: `${name}'s integral trap` };
  if (trapIn === null || trapIn <= 0) return null;
  return { fixtureId: part.id, kind, firstTurnMm, maxDrainIn: nextSizeUpIn(trapIn), words: `${name}'s removable trap` };
}

/**
 * The fixture a drain line's upper end is the drain of: going upstream from it, through two-port fittings and
 * pipe (under 1800 mm, the height the trap check takes for a stack), it reaches a fixture. Null when it reaches
 * anything else (another drain, a stack, an open end, a cleanout).
 */
function headFixture(elements: Elements, line: readonly Piece[]): BimElement | null {
  const first = line[0];
  if (!first) return null;
  let link = first.seg.links[first.reversed ? "end" : "start"];
  let piped = 0;
  for (let hop = 0; link && hop < 8; hop += 1) {
    const el: BimElement | undefined = elements[link.elementId];
    if (el?.kind === "part") {
      // A fixture: a part this drain ends at, not an in-line part the drain runs on through (a second link on the same system).
      const onDrain = Object.values(el.links ?? {}).filter((l) => {
        const to = elements[l.elementId];
        return (to?.kind === "run_segment" || to?.kind === "run_fitting") && to.systemId === first.seg.systemId;
      });
      return !isCleanoutPart(elements, el) && onDrain.length <= 1 ? el : null;
    }
    if (el?.kind === "run_fitting") {
      if (el.host || el.ports.length !== 2) return null;
      const arrived: string = link.port;
      link = el.ports.find((p) => p.id !== arrived)?.link;
      continue;
    }
    if (el?.kind !== "run_segment") return null;
    piped += len3(sub3(el.end, el.start));
    if (piped > FIXTURE_DRAIN_MAX_MM) return null;
    link = el.links[link.port === "start" ? "end" : "start"];
  }
  return null;
}

/** The drain systems IPC 708 asks cleanouts on: sanitary and grease waste (not condensate, storm or indirect waste). */
export const CLEANOUT_SYSTEM_KINDS: ReadonlySet<string> = new Set(["sanitary", "grease_waste"]);

export type CleanoutRequirementReason = "stack_base" | "upper_end" | "direction_change" | "spacing" | "building_exit";

/** One place the project's cleanout rules ask for a cleanout, and what serves it. */
export interface CleanoutRequirement {
  readonly reason: CleanoutRequirementReason;
  /** The element a finding names: the pipe, or the bend for a change of direction. */
  readonly elementId: ElementId;
  readonly levelId: ElementId;
  /** Where, in the element's level coordinates. */
  readonly at: RunPoint;
  /** The pipe a cleanout for it goes on, and how far along it from its upstream end (mm). */
  readonly piece: Piece;
  readonly line: readonly Piece[];
  readonly fromHeadMm: number;
  /** Where else a cleanout for it may go when `piece` is too short: past a bend, at the head of the pipe after it. */
  readonly alt?: { readonly piece: Piece; readonly fromHeadMm: number };
  /** What serves it: an existing cleanout, a cleanout equivalent (708.1.6), or one within the 708.1.4 run. Null when nothing does. */
  readonly servedBy: string | null;
  readonly message: string;
  /** The proposer's words for the spot. */
  readonly words: string;
}

interface RequirementOptions {
  readonly rules: ResolvedPlumbingCodeRules;
  readonly units: UnitSystem;
  /** Override the spacing bands (the proposer's `spacingFt` option). */
  readonly spacing?: CleanoutSpacingOptions;
}

/**
 * Where the project's cleanout rules (IPC 708 / UPC 707, `plumbing_settings.codeRules.cleanouts`) ask for a cleanout
 * on these drain lines, upstream first, and what serves each. The model check (`cleanout-required-missing`) reports
 * the ones nothing serves, and the proposer (`plumbing.proposeCleanouts`) proposes a cleanout for each of them, so the
 * two never disagree.
 *
 *  - Spacing: developed length past the band for the drain's size since the last cleanout (708.1.1).
 *  - Change of direction: a horizontal turn past `maxDirectionChangeDeg`; the cleanout at one change serves the
 *    changes in the `directionChangeRunFt` (40 ft) after it (708.1.4).
 *  - Building drain junction: where the drain meets the sewer connection (708.1.3). A water closet never serves it.
 *  - Base of stack and upper terminal: only where the code edition asks (see `cleanoutEditionDefaults`).
 *  - Cleanout equivalents (708.1.6) serve the upper end of their own drain: a water closet any size, a removable P-trap
 *    for drain piping up to one size larger (708.1.5 Exception 1), with separate project confirmation for the first turn.
 */
export function cleanoutRequirements(elements: Elements, lines: readonly (readonly Piece[])[], opts: RequirementOptions): CleanoutRequirement[] {
  const { rules, units } = opts;
  const cr = rules.cleanouts;
  const code = rules.codeBasis;
  // The explicit project setting has always meant a cumulative limit. Preserve it even when set to 45°.
  const ipc2021 = isIpc2021Basis(code);
  const cumulative = !ipc2021 || projectPlumbingSettings(elements).codeRules?.cleanouts?.maxDirectionChangeDeg !== undefined;
  const spacingOptions: CleanoutSpacingOptions = opts.spacing ?? { spacingBySize: cr.spacingBySize };
  const nearMm = Math.max(CLEANOUT_OVERLAP_CLEARANCE_MM, cr.existingClearanceFt * FT);
  const stackNearMm = Math.max(nearMm, 5 * FT);
  const exitNearMm = Math.max(nearMm, 10 * FT);
  const runMm = cr.directionChangeRunFt * FT;
  // Distance qualifies an access point only after the run links establish which drain it serves.
  const anchorsByLine = new Map<readonly Piece[], readonly RunPoint[]>();
  const out: CleanoutRequirement[] = [];

  for (const line of lines) {
    const anchors = connectedCleanoutAnchors(elements, line);
    if (cr.requireAtStackBase) anchorsByLine.set(line, anchors);
    const near = (point: RunPoint, distance: number) => {
      return anchors.some((p) => nearCleanout(p, point, distance)) ? "an existing cleanout" : null;
    };
    const lengths = line.map((p) => len3(sub3(p.seg.end, p.seg.start)));
    const first = line[0];
    if (!first) continue;
    const headEnd: "start" | "end" = first.reversed ? "end" : "start";
    const headWorld = worldPtOf(elements, first.seg.levelId, first.seg[headEnd]);
    const fixture = headFixture(elements, line);
    const equivalent = cr.creditEquivalents ? fixtureCleanoutEquivalent(elements, fixture ?? undefined) : null;
    const lineName = runLabel(elements, first.seg);

    // The upper terminal (UPC 707.4), unless the drain is a fixture's own: its trap is the way in.
    const upperEnd = cr.requireAtUpperEnd && (!equivalent || nominalInOf(first.seg.size) > equivalent.maxDrainIn + 1e-6);
    if (upperEnd) {
      out.push({
        reason: "upper_end",
        elementId: first.seg.id,
        levelId: first.seg.levelId,
        at: first.seg[headEnd],
        piece: first,
        line,
        fromHeadMm: CLEAR_MM,
        servedBy: near(headWorld, nearMm),
        message: `Upper end of horizontal drain ${lineName} has no cleanout (${code} / UPC 707.4)`,
        words: `the upper end of the drain (${lineName})`,
      });
    }

    // Walk the line: developed length since the last way in, the turn since then, and where the last way in was.
    let sinceMm = 0;
    let turnDeg = 0;
    let stationMm = 0;
    // The project confirms the horizontal reach shown in plan. Grouping still follows the developed pipe length.
    let planMm = 0;
    // The grouping interval starts at the first qualifying turn, never at a fixture.
    type ChangeAccess = { stationMm: number; by: string; maxDrainIn: number };
    const withinRun = (prior: ChangeAccess | null, sizeIn: number): ChangeAccess | null =>
      prior && stationMm - prior.stationMm <= runMm + 1e-6 && sizeIn <= prior.maxDrainIn + 1e-6 ? prior : null;
    let access: ChangeAccess | null = null;
    for (let i = 0; i < line.length; i += 1) {
      const p = line[i] as Piece;
      const seg = p.seg;
      const total = lengths[i] ?? 0;
      const sizeIn = nominalInOf(seg.size);
      const pieceHead: "start" | "end" = p.reversed ? "end" : "start";
      const pieceTail: "start" | "end" = p.reversed ? "start" : "end";
      const atHead = worldPtOf(elements, seg.levelId, seg[pieceHead]);
      const midPt = add3(seg.start, scale3(segmentAxis(seg), total / 2));
      if (i > 0 && (isCleanoutPart(elements, p.via) || isCleanoutFitting(p.via))) {
        sinceMm = 0;
        turnDeg = 0;
      }
      if (i > 0 && p.via?.kind === "run_fitting" && p.via.fittingType === "elbow") {
        const bend = p.via;
        const deg = bend.angleDeg ?? 90;
        turnDeg = cumulative ? turnDeg + deg : deg;
        if (turnDeg > cr.maxDirectionChangeDeg + 1e-6) {
          const bendWorld = worldPtOf(elements, bend.levelId, bend.position);
          const fromAccess = withinRun(access, sizeIn);
          const existingHere = near(bendWorld, nearMm);
          const confirmed: CleanoutEquivalent | null = !access && equivalent && equivalent.firstTurnMm > 0 && planMm <= equivalent.firstTurnMm + 1e-6 && sizeIn <= equivalent.maxDrainIn + 1e-6 ? equivalent : null;
          const servedBy: string | null = existingHere ?? confirmed?.words ?? (fromAccess ? `${fromAccess.by}, ${lengthText(stationMm - fromAccess.stationMm, units)} upstream (one cleanout serves the changes in ${lengthText(runMm, units)})` : null);
          const prev = line[i - 1] as Piece;
          out.push({
            reason: "direction_change",
            elementId: bend.id,
            levelId: bend.levelId,
            at: bend.position,
            piece: prev,
            line,
            fromHeadMm: (lengths[i - 1] ?? 0) - CLEAR_MM,
            alt: { piece: p, fromHeadMm: CLEAR_MM },
            servedBy,
            message: `Horizontal drain change of direction (${Math.round(turnDeg)}°${cumulative ? " cumulative" : ""} > ${cr.maxDirectionChangeDeg}° limit) at ${runLabel(elements, seg)} has no cleanout (${code} / ${cumulative ? "project cumulative turn limit" : "IPC 708.1.4"})`,
            words: `a ${Math.round(deg)}° change of direction`,
          });
          // The cleanout at this change (found or proposed) serves the changes in the run after it.
          if (!fromAccess) access = {
            stationMm,
            by: servedBy ?? "the cleanout at the change of direction",
            maxDrainIn: existingHere ? Infinity : confirmed?.maxDrainIn ?? Infinity,
          };
          turnDeg = 0;
        }
      }
      const alongSeg =
        near(atHead, nearMm) !== null ||
        near(worldPtOf(elements, seg.levelId, midPt), nearMm) !== null ||
        (seg.branches ?? []).some((bId) => isCleanoutFitting(elements[bId]));
      if (alongSeg) {
        sinceMm = 0;
        turnDeg = 0;
      }

      const spacingMm = cleanoutSpacingForSizeFt(sizeIn, spacingOptions) * FT;
      let at = spacingMm - sinceMm;
      let lastAt = -sinceMm;
      // The developed length since the last way in, to this pipe's far end: what a finding says it runs.
      const runToTailMm = sinceMm + total;
      while (at < total - 1e-3) {
        const along = Math.max(at, CLEAR_MM);
        const local = add3(seg[pieceHead], scale3(sub3(seg[pieceTail], seg[pieceHead]), total > 0 ? along / total : 0));
        const world = worldPtOf(elements, seg.levelId, local);
        out.push({
          reason: "spacing",
          elementId: seg.id,
          levelId: seg.levelId,
          at: local,
          piece: p,
          line,
          fromHeadMm: along,
          servedBy: near(world, nearMm),
          message: `Horizontal drain ${runLabel(elements, seg)} runs ${lengthText(runToTailMm, units)} without a cleanout (max ${lengthText(spacingMm, units)} for ${Math.round(sizeIn * 100) / 100}" drain; ${code} / ${ipc2021 && spacingMm === 100 * FT ? "IPC 708.1.1" : "project spacing limit"})`,
          words: `${lengthText(spacingMm, units)} along the drain since the last cleanout`,
        });
        lastAt = along;
        at = along + spacingMm;
      }
      sinceMm = total - lastAt;

      if (cr.requireAtBuildingExit && i === line.length - 1) {
        const tailLink = seg.links[pieceTail];
        if (tailLink && meetsSewerConnection(elements, tailLink)) {
          const tailWorld = worldPtOf(elements, seg.levelId, seg[pieceTail]);
          out.push({
            reason: "building_exit",
            elementId: seg.id,
            levelId: seg.levelId,
            at: seg[pieceTail],
            piece: p,
            line,
            fromHeadMm: total - CLEAR_MM,
            // Only a cleanout serves the junction: a water closet's removal never does (708.1.3).
            servedBy: near(tailWorld, exitNearMm),
            message: `Building drain ${runLabel(elements, seg)} meets the sewer connection with no cleanout within ${lengthText(exitNearMm, units, { round: "down" })} of the junction (${code} / IPC 708.1.3; a water closet doesn't count there)`,
            words: "where the drain meets the sewer connection",
          });
        }
      }
      stationMm += total;
      planMm += Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
    }
  }
  if (cr.requireAtStackBase) out.push(...stackBaseRequirements(elements, lines, anchorsByLine, { stackNearMm, units, code }));
  return out;
}

/**
 * The base of each drainage stack at least 6 ft tall that turns into these lines (IPC 2015 708.3.4, where the
 * edition asks for it): a stack drawn in pieces is one stack, with its base at its lowest piece. Its cleanout goes on
 * the line piece nearest the base.
 */
function stackBaseRequirements(
  elements: Elements,
  lines: readonly (readonly Piece[])[],
  anchorsByLine: ReadonlyMap<readonly Piece[], readonly RunPoint[]>,
  opts: { readonly stackNearMm: number; readonly units: UnitSystem; readonly code: string },
): CleanoutRequirement[] {
  const systems = new Set(lines.flatMap((l) => l.map((p) => p.seg.systemId)));
  const pieces = new Map(lines.flatMap((line) => line.map((piece) => [piece.seg.id, { piece, line }] as const)));
  const out: CleanoutRequirement[] = [];
  for (const seg of elementsOfKind(elements, "run_segment")) {
    if (seg.domain !== "pipe" || !systems.has(seg.systemId) || !upright(seg)) continue;
    const zStart = levelElevationOf(elements, seg.levelId) + seg.start.z;
    const zEnd = levelElevationOf(elements, seg.levelId) + seg.end.z;
    const lowEnd: "start" | "end" = zStart <= zEnd ? "start" : "end";
    // Only the lowest piece of a stack is its base (not a middle leg above another upright piece).
    if (uprightPieceBeyond(elements, seg, lowEnd)) continue;
    if (stackHeightAbove(elements, seg, lowEnd) < 6 * FT) continue;
    const base = worldPtOf(elements, seg.levelId, seg[lowEnd]);
    // A different drain can cross the base at exactly the same coordinates.
    const joint = elements[seg.links[lowEnd]?.elementId ?? ""];
    const drainId = stepFrom(elements, seg, lowEnd)?.seg.id ?? (joint?.kind === "run_fitting" ? joint.host?.segmentId : undefined);
    const connected = drainId && pieces.get(drainId);
    if (!connected || connected.piece.seg.systemId !== seg.systemId) continue;
    const { piece, line } = connected;
    const s0 = worldPtOf(elements, piece.seg.levelId, piece.seg.start);
    const s1 = worldPtOf(elements, piece.seg.levelId, piece.seg.end);
    const axis = sub3(s1, s0);
    const length = len3(axis);
    if (length < 1e-6) continue;
    const t = Math.max(0, Math.min(1, ((base.x - s0.x) * axis.x + (base.y - s0.y) * axis.y + (base.z - s0.z) * axis.z) / (length * length)));
    const fromStart = t * length;
    const name = runLabel(elements, seg);
    out.push({
      reason: "stack_base",
      elementId: seg.id,
      levelId: seg.levelId,
      at: seg[lowEnd],
      piece,
      line,
      fromHeadMm: Math.max(CLEAR_MM, piece.reversed ? length - fromStart : fromStart),
      servedBy: anchorsByLine.get(line)?.some((p) => nearCleanout(p, base, opts.stackNearMm)) ? "an existing cleanout" : null,
      message: `Base of drainage stack ${name} has no cleanout within ${lengthText(opts.stackNearMm, opts.units, { round: "down" })} (${opts.code} / ${cleanoutEditionDefaults(opts.code).stackBaseCite})`,
      words: `the base of the stack (${name})`,
    });
  }
  return out;
}

/** Whether a drain's end meets the sewer connection: directly, or through the two-port fitting (a reducer or an adapter) at its inlet. */
function meetsSewerConnection(elements: Elements, link: { readonly elementId: string; readonly port: string }): boolean {
  if (sewerConnectionOf(elements, link.elementId)) return true;
  const fit = elements[link.elementId];
  if (fit?.kind !== "run_fitting" || fit.host || fit.ports.length !== 2) return false;
  const beyond = fit.ports.find((p) => p.id !== link.port)?.link;
  return beyond !== undefined && elements[beyond.elementId]?.kind === "part" && sewerConnectionOf(elements, beyond.elementId) !== null;
}

/** Every horizontal drain line of the systems (sanitary and grease waste) these pieces are on. */
function systemLines(elements: Elements, systemIds: ReadonlySet<string>): Piece[][] {
  const lines: Piece[][] = [];
  const visited = new Set<string>();
  const segs = elementsOfKind(elements, "run_segment")
    .filter((s) => s.domain === "pipe" && systemIds.has(s.systemId) && !upright(s))
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const seed of segs) {
    if (visited.has(seed.id)) continue;
    const line = drainLine(elements, [seed.id]);
    if (line.length === 0) continue;
    for (const p of line) visited.add(p.seg.id);
    lines.push(line);
  }
  return lines;
}

/**
 * Propose cleanouts on the drains the selection is on. `roomIds` are the selected pieces (the proposer point's
 * "where"); pieces on different drain lines (a whole system's horizontal drains) each get their line proposed on.
 * The spots are `cleanoutRequirements`' unserved ones, the same ones the model check reports.
 */
export function proposeCleanouts(model: Pick<ModelState, "elements" | "settings">, request: Pick<ProposerRequest, "roomIds" | "options">): CleanoutAnswer | { readonly refused: string } {
  const elements = model.elements;
  const units = unitSystemOf(model);
  const lines: Piece[][] = [];
  const onALine = new Set<string>();
  const uncovered = new Map<string, number>();
  for (const id of request.roomIds) {
    if (onALine.has(id)) continue;
    const found = drainLine(elements, [id]);
    if (found.length === 0) continue;
    for (const p of found) onALine.add(p.seg.id);
    const sys = elements[found[0]?.seg.systemId ?? ""];
    const kind = sys?.kind === "mep_system" ? sys.systemKind : "";
    if (!CLEANOUT_SYSTEM_KINDS.has(kind)) {
      uncovered.set(kind, (uncovered.get(kind) ?? 0) + 1);
      continue;
    }
    lines.push(found);
  }
  if (lines.length === 0 && uncovered.size === 0) return { refused: "Select a level drain pipe to propose cleanouts on" };
  const notes: string[] = [];
  if (uncovered.size > 0) {
    const which = [...uncovered].map(([kind, n]) => `${n} ${kind.replace(/_/g, " ") || "unassigned"} drain${n === 1 ? "" : "s"}`).join(", ");
    notes.push(`Left out ${which}: the cleanout rules (IPC 708) are for sanitary and grease waste drains`);
  }
  const projectSettings = projectPlumbingSettings(elements);
  const codeRules = resolvePlumbingCodeRulesFromEntry(projectSettings);
  const optSpacingFt = typeof request.options?.spacingFt === "number" && request.options.spacingFt > 0 ? request.options.spacingFt : undefined;
  const optBands = parseSpacingBands(request.options?.spacingBySize);
  const spacing: CleanoutSpacingOptions | undefined = optSpacingFt !== undefined ? { spacingFt: optSpacingFt } : optBands !== undefined ? { spacingBySize: optBands } : undefined;
  const nearExistingMm = Math.max(CLEANOUT_OVERLAP_CLEARANCE_MM, codeRules.cleanouts.existingClearanceFt * FT);
  // Unconnected parts still occupy space, even though they cannot serve a drain.
  const existing = new ModelCleanouts(elements, CLEANOUT_OVERLAP_CLEARANCE_MM);
  const required = cleanoutRequirements(elements, lines, { rules: codeRules, units, ...(spacing ? { spacing } : {}) });
  const unserved = required.filter((r) => r.servedBy === null);
  const raw = unserved.map((r): RawSpot => ({ piece: r.piece, line: r.line, fromHeadMm: r.fromHeadMm, spot: SPOT_OF[r.reason], reason: r.words, ...(r.alt ? { alt: r.alt } : {}) }));
  const answer = placeGhosts(model, raw, { nearExistingMm, notes, units, existing, drains: lines.length, pieces: lines.reduce((n, l) => n + l.length, 0) });
  const served = required.length - unserved.length;
  const unplaced = answer.unplaced;
  return {
    ghosts: answer.ghosts,
    notes: answer.notes,
    // Passing means the rules found nothing to add, not merely that no ghost fit.
    passes: unserved.length === 0,
    summary: [
      answer.summary,
      ...(unplaced > 0 ? [`${unplaced} required spot${unplaced === 1 ? "" : "s"} can't take a cleanout as drawn (see the notes)`] : []),
      ...(served > 0 ? [`${served} required spot${served === 1 ? " is" : "s are"} already served (a cleanout or a cleanout equivalent)`] : []),
    ].join("; "),
  };
}

const SPOT_OF: Readonly<Record<CleanoutRequirementReason, CleanoutSpot>> = {
  stack_base: "stack_base",
  upper_end: "upper_end",
  direction_change: "direction_change",
  spacing: "spacing",
  building_exit: "sewer_connection",
};

/** The spots as ghosts on their pipes: clamped to fit, skipping one that has a cleanout (or another ghost) beside it. */
interface RawSpot {
  readonly piece: Piece;
  readonly line: readonly Piece[];
  readonly fromHeadMm: number;
  readonly spot: CleanoutSpot;
  readonly reason: string;
  /** Where else it may go when `piece` is too short (the head of the pipe past a bend). */
  readonly alt?: { readonly piece: Piece; readonly fromHeadMm: number };
}

function placeGhosts(
  model: Pick<ModelState, "elements" | "settings">,
  raw: readonly RawSpot[],
  opts: { readonly nearExistingMm: number; readonly notes: string[]; readonly units: UnitSystem; readonly existing: ModelCleanouts; readonly drains: number; readonly pieces: number },
): CleanoutAnswer & { readonly unplaced: number } {
  const elements = model.elements;
  const { nearExistingMm, notes, units } = opts;
  const name = (p: Piece) => runLabel(elements, p.seg);
  const ghosts: CleanoutGhost[] = [];
  const ghostWorldPoints: RunPoint[] = [];
  const existing = opts.existing;
  const anchorsByLine = new Map<readonly Piece[], readonly RunPoint[]>();
  let unplaced = 0;
  spots: for (const spot of raw) {
    const candidates: readonly { piece: Piece; fromHeadMm: number; head: boolean }[] = [
      { piece: spot.piece, fromHeadMm: spot.fromHeadMm, head: spot.spot === "upper_end" || spot.spot === "stack_base" },
      ...(spot.alt ? [{ ...spot.alt, head: true }] : []),
    ];
    for (let c = 0; c < candidates.length; c += 1) {
      const cand = candidates[c] as { piece: Piece; fromHeadMm: number; head: boolean };
      const r = { ...spot, piece: cand.piece, fromHeadMm: cand.fromHeadMm };
      let anchors = anchorsByLine.get(r.line);
      if (!anchors) {
        anchors = connectedCleanoutAnchors(elements, r.line);
        anchorsByLine.set(r.line, anchors);
      }
      const seg = r.piece.seg;
      const total = len3(sub3(seg.end, seg.start));
      const type = cleanoutInlineType(nominalInOf(seg.size), seg.size.shape === "pipe" ? seg.size.material : undefined);
      if (!type) {
        if (c < candidates.length - 1) continue;
        const material = seg.size.shape === "pipe" ? seg.size.material : undefined;
        notes.push(`No compatible in-line cleanout for ${name(r.piece)} (${material ?? "unknown material"}) at ${r.reason}. Select a matching fitting manually.`);
        unplaced += 1;
        continue spots;
      }
      const half = halfLength(type.definition);
      const min = model.settings.minStraightMm;
      const cut = straightPiece(elements, seg);
      const headRoom = Math.max(min, r.piece.reversed ? cut.cutEnd : cut.cutStart);
      const tailRoom = Math.max(min, r.piece.reversed ? cut.cutStart : cut.cutEnd);
      const ax = segmentAxis(seg);
      const lo = headRoom + half + 1;
      const hi = total - tailRoom - half - 1;
      // Clamp the spot onto the piece so the cleanout fits between its ends.
      const wanted = r.fromHeadMm + (cand.head ? half : r.spot === "spacing" ? 0 : -half);
      const station = (lower: number, upper: number): number => {
        const fromHead = upper < lower ? Math.min(Math.max(wanted, 0), total) : Math.min(Math.max(wanted, lower), upper);
        return Math.round((r.piece.reversed ? total - fromHead : fromHead) * 1000) / 1000;
      };
      let atMm = station(lo, hi);
      let tooShort = hi < lo;
      // An open, unbranched uphill side can move. Only reserve the extra straight length when the kernel
      // actually needs it to isolate a pitched spool and leave connected ends or branches where they are.
      const uphill = ax.z < 0 ? "start" : "end";
      if (!tooShort && Math.abs(ax.z) > 1e-4 && Math.abs(ax.z) < 0.99 && (seg.links[uphill] || seg.branches.length > 0)) {
        const plan = insertPartOnRun(model, { runId: seg.id, atMm, partDefinitionId: type.typeId, partType: type.definition });
        if (isPackRefusal(plan) ? plan.uphillSpoolTooShort : !planRuns(model, seg, type.typeId, plan)) {
          // The uphill spool is too short to stay put (a fixture or a branch holds that end): leave it more room,
          // a step at a time, until the insert goes in as planned.
          const headIsUphill = uphill === (r.piece.reversed ? "end" : "start");
          for (let step = 1; step <= 4; step += 1) {
            const withRoom = headIsUphill ? { lo: lo + step * min, hi } : { lo, hi: hi - step * min };
            atMm = station(withRoom.lo, withRoom.hi);
            tooShort = withRoom.hi < withRoom.lo;
            if (tooShort) break;
            const again = insertPartOnRun(model, { runId: seg.id, atMm, partDefinitionId: type.typeId, partType: type.definition });
            if (!isPackRefusal(again) && planRuns(model, seg, type.typeId, again)) break;
          }
        }
      }
      const point = add3(seg.start, scale3(ax, atMm));
      const worldPoint = { x: point.x, y: point.y, z: levelElevationOf(elements, seg.levelId) + point.z };
      if (existing.near(worldPoint, CLEANOUT_OVERLAP_CLEARANCE_MM) || anchors.some((p) => nearCleanout(p, worldPoint, nearExistingMm))) {
        if (c < candidates.length - 1) continue;
        notes.push(`A nearby cleanout blocks placement at ${r.reason} without serving it. Verify access on ${name(r.piece)}.`);
        unplaced += 1;
        continue spots;
      }
      if (tooShort) {
        // A bend's cleanout may go on the pipe past it instead.
        if (c < candidates.length - 1) continue;
        notes.push(`The ${lengthText(total, units)} ${name(r.piece)} is too short for a cleanout at ${r.reason}; put one on the pipe beside it`);
        unplaced += 1;
        continue spots;
      }
      const minGhostGap = Math.max(CLEANOUT_OVERLAP_CLEARANCE_MM, 2 * half + 2 * min);
      if (ghosts.some((g) => g.segmentId === seg.id && Math.abs(g.atMm - atMm) < minGhostGap)) continue spots;
      if (ghostWorldPoints.some((gp) => len3(sub3(gp, worldPoint)) < minGhostGap)) continue spots;
      ghostWorldPoints.push(worldPoint);
      ghosts.push({
        key: `${seg.id}#${ghosts.length + 1}`,
        roomId: seg.id,
        segmentId: seg.id,
        atMm,
        spot: r.spot,
        typeId: type.typeId,
        partType: type.definition,
        levelId: seg.levelId,
        position: { x: Math.round(point.x * 1000) / 1000, y: Math.round(point.y * 1000) / 1000 },
        heightMm: Math.round(point.z * 1000) / 1000,
        rotationDeg: Math.round((Math.atan2(ax.y, ax.x) * 180) / Math.PI * 1000) / 1000,
        reason: r.reason,
      });
      continue spots;
    }
  }
  const total = ghosts.length;
  const worded = ghosts.map((g, i) => ({ ...g, reason: `Cleanout ${i + 1} of ${total}: ${g.reason}` }));
  const where = opts.drains === 1 ? "this drain" : `these ${opts.drains} drains`;
  return {
    ghosts: worded,
    summary: total === 0 ? `${unplaced ? "No cleanout could be placed" : "No cleanout to add"} on ${where} (${opts.pieces} piece${opts.pieces === 1 ? "" : "s"})` : `${total} cleanout${total === 1 ? "" : "s"} proposed on ${where}`,
    passes: total === 0,
    notes,
    unplaced,
  };
}

// Previewing a pitched drain can repeatedly try the same insertion while a
// designer changes spacing. Keep only the latest few local trials
// on this immutable snapshot. Accept still executes against the full model.
const triedInserts = new WeakMap<ModelState, {
  readonly reader: ReturnType<typeof activePackSet>;
  readonly executor: ReturnType<typeof modelStatePackSet>;
  readonly outcomes: Map<string, boolean>;
}>();

/**
 * Whether an insert plan on `seg` goes through (a plan can drag a run that a fixture holds). It is tried on the
 * pipe's own neighbourhood, a few joints each way with the levels, systems and part types they name, so the cost
 * doesn't grow with the model. Unknown (a partial model): yes.
 */
function planRuns(model: Pick<ModelState, "elements" | "settings">, seg: RunSegment, typeId: string, plan: readonly Command[]): boolean {
  if (!("connections" in model) || !("revision" in model)) return true;
  const full = model as ModelState;
  const reader = activePackSet();
  const executor = modelStatePackSet(full);
  let trials = triedInserts.get(full);
  if (!trials || trials.reader !== reader || trials.executor !== executor) {
    trials = { reader, executor, outcomes: new Map() };
    triedInserts.set(full, trials);
  }
  const key = JSON.stringify([seg.id, typeId, plan]);
  const previous = trials.outcomes.get(key);
  if (previous !== undefined) return previous;
  const ok = tryLocalInsert(full, seg, typeId, plan);
  if (trials.outcomes.size >= 16) trials.outcomes.clear();
  trials.outcomes.set(key, ok);
  return ok;
}

function tryLocalInsert(full: ModelState, seg: RunSegment, typeId: string, plan: readonly Command[]): boolean {
  const near: Record<string, BimElement> = {};
  const take = (id: string) => {
    const el = full.elements[id];
    if (!el || near[id]) return;
    near[id] = el;
    if (el.kind === "part") take(el.typeId);
    if ((el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId) take(el.systemId);
  };
  for (const level of elementsOfKind(full.elements, "level")) take(level.id);
  // A pinned cleanout type is referenced by id in the plan, even if its
  // only instance is on another drain outside this neighbourhood.
  take(typeId);
  const seen = new Set<string>([seg.id]);
  let ring = [seg.id as string];
  for (let hop = 0; hop < 8 && ring.length > 0; hop += 1) {
    const next: string[] = [];
    for (const node of ring) {
      take(node.includes("#") ? node.slice(0, node.indexOf("#")) : node);
      for (const nb of runNeighbours(full.elements, node, { acrossSystems: true })) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        next.push(nb);
      }
    }
    ring = next;
  }
  for (const node of ring) take(node.includes("#") ? node.slice(0, node.indexOf("#")) : node);
  let working: ModelState = { ...full, elements: near };
  for (const c of plan) {
    const run = executeCommand(working, c);
    if (!run.ok) return false;
    working = run.model;
  }
  return true;
}

function halfLength(def: PartTypeDefinition): number {
  const w = def.typeValues.width;
  return typeof w === "number" ? w / 2 : 4 * IN;
}

function worldPtOf(elements: Elements, levelId: string, pt: RunPoint): RunPoint {
  return { x: pt.x, y: pt.y, z: levelElevationOf(elements, levelId) + pt.z };
}

function nearCleanout(point: RunPoint, worldPoint: RunPoint, nearMm: number): boolean {
  const d = sub3(point, worldPoint);
  return len3(d) < nearMm || (Math.hypot(d.x, d.y) < CLEANOUT_OVERLAP_CLEARANCE_MM && Math.abs(d.z) < 1500);
}

/** Spatial index for placement conflicts only. Proximity cannot prove drainage access. */
export class ModelCleanouts {
  private readonly cells = new Map<string, Array<{ readonly point: RunPoint; readonly systemId?: ElementId }>>();

  constructor(elements: Elements, private readonly cellMm: number) {
    for (const part of elementsOfKind(elements, "part")) {
      if (isCleanoutPart(elements, part)) this.add(worldPtOf(elements, part.levelId, { ...part.position, z: part.offsetMm }));
    }
    for (const fit of elementsOfKind(elements, "run_fitting")) {
      if (isCleanoutFitting(fit)) this.add(worldPtOf(elements, fit.levelId, fit.position), fit.systemId);
    }
  }

  private add(point: RunPoint, systemId?: ElementId): void {
    const key = `${Math.floor(point.x / this.cellMm)},${Math.floor(point.y / this.cellMm)}`;
    const entry = { point, systemId };
    const cell = this.cells.get(key);
    if (cell) cell.push(entry);
    else this.cells.set(key, [entry]);
  }

  near(point: RunPoint, nearMm: number, systemId?: ElementId): boolean {
    const col = Math.floor(point.x / this.cellMm);
    const row = Math.floor(point.y / this.cellMm);
    // The cell width is at least the largest search radius in this call, including the plan-overlap test.
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const cell = this.cells.get(`${col + dx},${row + dy}`);
        if (cell?.some((e) => (systemId === undefined || e.systemId === undefined || e.systemId === systemId) && nearCleanout(e.point, point, nearMm))) return true;
      }
    }
    return false;
  }
}

/**
 * Local anchors of existing cleanouts on or branched off `line`. The model index already
 * holds the cleanouts' own locations. A short riser stub or junction within 3 hops
 * also counts at the point where it joins the line.
 */
function connectedCleanoutAnchors(elements: Elements, line: readonly Piece[]): RunPoint[] {
  const out: RunPoint[] = [];
  const lineSegIds = new Set<string>(line.map((p) => p.seg.id));

  const searchBranchForCleanout = (startId: string, anchorWorld: RunPoint) => {
    const seen = new Set<string>([startId]);
    const queue: Array<{ id: string; depth: number }> = [{ id: startId, depth: 0 }];
    while (queue.length > 0) {
      const { id, depth } = queue.shift() as { id: string; depth: number };
      const cleanId = id.includes("#") ? id.slice(0, id.indexOf("#")) : id;
      const el = elements[cleanId];
      if (!el) continue;
      if (isCleanoutPart(elements, el) || isCleanoutFitting(el)) {
        out.push(anchorWorld);
        return;
      }
      if (depth >= 3) continue;
      for (const nb of runNeighbours(elements, id)) {
        const nbId = nb.includes("#") ? nb.slice(0, nb.indexOf("#")) : nb;
        if (seen.has(nb) || lineSegIds.has(nbId)) continue;
        seen.add(nb);
        queue.push({ id: nb, depth: depth + 1 });
      }
    }
  };

  for (const p of line) {
    for (const end of ["start", "end"] as const) {
      const link = p.seg.links[end];
      if (!link) continue;
      const anchor = worldPtOf(elements, p.seg.levelId, p.seg[end]);
      const el = elements[link.elementId];
      if (isCleanoutPart(elements, el) || isCleanoutFitting(el)) {
        out.push(anchor);
      } else if (el && !lineSegIds.has(el.id)) {
        searchBranchForCleanout(el.kind === "part" ? `${el.id}#${link.port}` : el.id, anchor);
      }
    }
    for (const bId of p.seg.branches ?? []) {
      const fit = elements[bId];
      if (fit?.kind !== "run_fitting") continue;
      const anchor = worldPtOf(elements, fit.levelId, fit.position);
      if (isCleanoutFitting(fit)) {
        out.push(anchor);
      } else {
        searchBranchForCleanout(fit.id, anchor);
      }
    }
  }
  return out;
}

/** The upright drain piece joined at `seg`'s `end`, directly or through a two-port fitting; null when it turns or ends there. */
function uprightPieceBeyond(elements: Elements, seg: RunSegment, end: "start" | "end"): { readonly seg: RunSegment; readonly arrived: "start" | "end" } | null {
  const link = seg.links[end];
  if (!link) return null;
  const el = elements[link.elementId];
  let to: { elementId: string; port: string } | undefined;
  if (el?.kind === "run_segment") to = link;
  else if (el?.kind === "run_fitting" && !el.host && el.ports.length === 2) to = el.ports.find((p) => p.id !== link.port)?.link;
  const next = to ? elements[to.elementId] : undefined;
  if (next?.kind !== "run_segment" || next.systemId !== seg.systemId || !upright(next) || (to?.port !== "start" && to?.port !== "end")) return null;
  return { seg: next, arrived: to.port };
}

/** The height (mm) of the stack `seg` is the lowest piece of: it and every upright piece joined above it. */
function stackHeightAbove(elements: Elements, seg: RunSegment, lowEnd: "start" | "end"): number {
  let height = 0;
  let cur = seg;
  let leave: "start" | "end" = lowEnd === "start" ? "end" : "start";
  const seen = new Set<string>();
  for (let guard = 0; guard < 1000 && !seen.has(cur.id); guard += 1) {
    seen.add(cur.id);
    height += Math.abs(cur.end.z - cur.start.z);
    const up = uprightPieceBeyond(elements, cur, leave);
    if (!up) break;
    cur = up.seg;
    leave = up.arrived === "start" ? "end" : "start";
  }
  return height;
}

export interface CleanoutMissingFinding {
  readonly reason: CleanoutRequirementReason;
  readonly elementId: ElementId;
  readonly message: string;
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  readonly levelId: ElementId;
}

/**
 * Audit a drainage system (`sanitary` or `grease_waste`) for missing required cleanouts: the spots
 * `cleanoutRequirements` finds on its horizontal drains that nothing serves (no cleanout, no cleanout
 * equivalent, no cleanout within the 708.1.4 run). The proposer proposes exactly these.
 */
export function missingCleanoutFindings(elements: Elements, systemId: ElementId, units: UnitSystem = DEFAULT_UNIT_SYSTEM): readonly CleanoutMissingFinding[] {
  const sys = elements[systemId];
  if (sys?.kind !== "mep_system" || !CLEANOUT_SYSTEM_KINDS.has(sys.systemKind)) return [];
  const rules = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(elements));
  const lines = systemLines(elements, new Set([systemId]));
  if (lines.length === 0) return [];
  return cleanoutRequirements(elements, lines, { rules, units })
    .filter((r) => r.servedBy === null)
    .map((r) => ({ reason: r.reason, elementId: r.elementId, levelId: r.levelId, at: r.at, message: r.message }));
}

/**
 * Approve: the kept ghosts put on their pipes in one edit (one undo step).
 * Cleanouts on the same pipe go in from its far end back, so each cut lands
 * on the piece that still holds its spot. Returns why not, in words.
 */
export function acceptCleanoutsCommand(model: ModelState, ghosts: readonly CleanoutGhost[], options: { readonly idPrefix?: string } = {}): Command | string {
  if (ghosts.length === 0) return "Nothing to place: no proposed cleanout was kept.";
  const ordered = [...ghosts].sort((a, b) => (a.segmentId === b.segmentId ? b.atMm - a.atMm : a.segmentId.localeCompare(b.segmentId)));
  const steps: EditBatchCommand["commands"] = [];
  const prefix = options.idPrefix ?? "co";
  // Each cleanout is planned on the pipe as the ones before it left it (a cut moves the next spot's piece).
  let working = model;
  for (const g of ordered) {
    const pinned = working.elements[g.typeId]?.kind === "part_type";
    const plan = insertPartOnRun(working, { runId: g.segmentId, atMm: g.atMm, partDefinitionId: g.typeId, ...(pinned ? {} : { partType: g.partType }), idPrefix: `${prefix}-${g.segmentId}-${Math.round(g.atMm)}` });
    if (isPackRefusal(plan)) return plan.refused;
    for (const c of plan) {
      const run = executeCommand(working, c);
      if (!run.ok) return run.error.message;
      working = run.model;
      if (c.type === "batch_edits") steps.push(...c.commands);
    }
  }
  return { type: "batch_edits", label: `Place ${ghosts.length} cleanout${ghosts.length === 1 ? "" : "s"} on the drain`, commands: steps };
}

/** Why Propose cleanouts can't run on this selection, in words; null when it is on a level drain. */
export function cleanoutProposalBlocked(model: Pick<ModelState, "elements">, selectedIds: readonly string[]): string | null {
  return drainLine(model.elements, selectedIds).length > 0 ? null : CLEANOUT_PROPOSAL_WORDS.selectDrain;
}

/** Plumbing's cleanout proposer on the generic proposer point; Approve goes through `acceptCleanoutsCommand`, not the generic device placement. */
export const CLEANOUT_PROPOSER: ProposerDef = {
  id: CLEANOUT_PROPOSER_ID,
  label: "Cleanouts",
  hosts: "drain pipes",
  unfit: (el, elements) => {
    if (el.kind !== "run_segment") return `is ${articleFor(el.kind)} ${el.kind.replace(/_/g, " ")}, not a drain pipe`;
    const drain = drainPiece(elements, el.id);
    if (!drain) return "isn't a drain pipe";
    return upright(drain) ? "is an upright pipe, and cleanouts are proposed on level drains" : null;
  },
  modelKinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "service_catalog"],
  propose: (model, request) => proposeCleanouts(model, request),
  acceptAt: () => null,
};
