import { elementsOfKind, isVerticalLeg, loadPointQuantities, mergePipeDesign, nominalInOf, slopeAssessment, slopeColumn, slopeInPerFt, specOfSize, type ElementId, type LoadPointElement, type MepSystem, type ModelState, type PartInstance, type RunSegment } from "@permitzip/bim-kernel";
import { pipeLoadWalk, pipeNodeId, type PipeLoadWalk, type PipeWarning } from "../../routing/pipe/hydraulics";
import { nominalLabel, methodCite, ipcCite, type IpcEdition, round, ipcTables } from "@permitzip/bim-calc";
import type { CalcStep, Citation } from "@permitzip/bim-calc";
import { changeFindings, checkSlopePrecision, labelOf, lengthFt, MM_PER_FT, proposalOf, segOf } from "./sizing-common";
import { ventByTable } from "./vent-table";
import { type StackView } from "../../plumbing/stacks";
import { sanitaryWalkViews, stackFinderFor, sumStackDfu, walkVentSystemComponents } from "../../plumbing/vent-stacks";
import type { PipeSizeProposal, PipeSizingFinding, PipeSizingRole, PipeSystemSizing, SizingOutcome, systemSizingMode, VentKind } from "./system-sizing";

const { NOT_IN_LIBRARY, STORM_MIN_SLOPE_IN_PER_FT, TABLE_1106_2_1, TABLE_1106_3, TABLE_1106_3_SLOPES, TABLE_710_1_2, TABLE_906_1_VENT_IN, VENT_MIN_IN, VENT_UPSIZE_OVER_FT } = ipcTables;

/**
 * Vent and storm sizing on the same path as water and sanitary
 * (`plumbing.size_system`, then `bim_size_pipes` or auto-sizing): a proposal
 * per pipe against what is drawn, findings in plain words, never an edit.
 *
 * Vent (VPC 2021 906): each vent pipe vents the fixtures whose vent
 * connections lie beyond it from the open air. What it vents is their
 * drainage fixture units; the drain it serves is where their drains come
 * together in the sanitary system; its developed length runs from the
 * farthest of those connections to the chosen sizing endpoint.
 * - A vertical vent serving a stack (a stack vent or vent stack): Table
 *   906.1 by the stack's size, the units vented and the developed length;
 *   never less than half the stack or 1-1/4 in. (906.1).
 * - Every other vent (individual, branch, circuit, relief; 906.4 common
 *   branch vents on their total): half the drain Table 710.1(2) requires for
 *   the units vented, 1-1/4 in. at least, one size larger over 40 ft of
 *   developed length (906.2).
 *
 * Storm (VPC 2021 1106): each storm pipe carries the roof area of the drains
 * beyond it. The rainfall rate is the system's, from approved local weather
 * data: the code library holds Figure 1106.1 only as images, so with no
 * rate this refuses by name rather than guessing.
 * - Vertical: Table 1106.2(1), leaders.
 * - Horizontal: Table 1106.3 at its slope (1/8 in/ft least, 1106.3).
 * - Read in the column for the next whole inch per hour at or above the
 *   rate (conservative); never smaller than a pipe draining into it.
 */

type Mode = ReturnType<typeof systemSizingMode>;
type Node = string;

/** One sq ft of roof at 1 in/h drains 0.0104 gpm (IPC Appendix B): sq ft = gpm x 96.23 / rate. */
export const SQFT_PER_GPM_AT_1_IN_PER_HR = 96.23;
const ROOF_AREA_KEYS = ["roof_area_sqft", "roof_area"] as const;

const vertical = (s: RunSegment) => isVerticalLeg({ x: s.end.x - s.start.x, y: s.end.y - s.start.y, z: s.end.z - s.start.z });

/** The smallest listed size of the pipe's own product at or above `inches`, or null when the product doesn't come that large. */
function listedAtLeast(seg: RunSegment, inches: number): number | null {
  const spec = seg.size.shape === "pipe" ? specOfSize(seg.size) : null;
  if (!spec) return inches;
  return [...spec.sizes].map((s) => s.nominalIn).sort((a, b) => a - b).find((s) => s >= inches - 1e-9) ?? null;
}

/** The next listed size of the pipe's own product above `inches` (906.2's "one nominal pipe size"). */
function listedAbove(seg: RunSegment, inches: number): number | null {
  const spec = seg.size.shape === "pipe" ? specOfSize(seg.size) : null;
  const sizes = spec ? [...spec.sizes].map((s) => s.nominalIn).sort((a, b) => a - b) : [...TABLE_906_1_VENT_IN];
  return sizes.find((s) => s > inches + 1e-9) ?? null;
}

// ------------------------------------------------------------------ vent

/**
 * A stack's diameter for 906.1: the larger of what is drawn and what its
 * sizing requires, along its whole height. Reading the drawn size keeps a
 * vent from being cut below half a stack that stays as drawn.
 */
function stackDiameter(model: ModelState, s: StackView, proposedBySeg: ReadonlyMap<string, number>): number {
  let inches = s.sizeIn ?? 0;
  for (const id of s.chain.pieces) {
    const seg = model.elements[id];
    if (seg?.kind !== "run_segment") continue;
    inches = Math.max(inches, nominalInOf(seg.size), proposedBySeg.get(id) ?? 0);
  }
  return inches;
}

/** A stack's name in a sentence: its number when it has one. */
function stackName(s: StackView): string {
  return s.number ? `stack ${s.number}` : `the stack at ${s.key}`;
}

export function sizeVentSystem(model: ModelState, system: MepSystem, ipc: IpcEdition, mode: Mode, sanitarySizing: (systemId: string) => PipeSystemSizing | null): SizingOutcome {
  const findings: PipeSizingFinding[] = [];
  const steps: CalcStep[] = [];
  const cites: Citation[] = [ipcCite(ipc, "vent_stack"), ipcCite(ipc, "vent_branch"), ipcCite(ipc, "vent_length"), ipcCite(ipc, "branch_stack")];
  const proposals: PipeSizeProposal[] = [];
  const views = sanitaryWalkViews(model.elements);
  const stacks = stackFinderFor(model.elements);
  // The size each drain pipe requires (its sizing proposal), to read a stack at no less than that.
  const proposedBySeg = new Map<string, number>();
  for (const v of views) for (const p of sanitarySizing(v.systemId)?.proposals ?? []) proposedBySeg.set(p.segmentId, p.proposedIn);
  const components = walkVentSystemComponents(model.elements, system, views, stacks);
  let totalVented = 0;
  let longest = 0;
  let noTerminal = false;
  // Valves among the endpoints. Their installation and the system's vent to the open air are the lint rule's (air-admittance-valve-check).
  const valveEnds = new Set<string>();
  let anyStack = false;
  const isVentPipe = (n: Node) => segOf(model, n)?.systemId === system.id;
  for (const comp of components) {
    const { tree, served, at, d0, beyond, stackClass, nodeInfo, drainSegmentOf } = comp;
    if (comp.noTerminal) noTerminal = true;
    for (const v of comp.valveEnds) valveEnds.add(v);
    const farEnd = (n: Node) => (d0.get(n) ?? 0) + (isVentPipe(n) ? lengthFt(segOf(model, n) as RunSegment) : 0);
    const pieceStacks = new Map<string, StackView>();
    let pieceLoose = 0;
    for (const s of served.values()) {
      if (s.stack) pieceStacks.set(s.stack.key, s.stack);
      else if (!s.onDrain) pieceLoose += s.dfu;
    }
    const pieceDrainMax = Math.max(0, ...[...served.values()].filter((s) => s.onDrain).map((s) => s.dfu));
    totalVented += pieceStacks.size > 0 || pieceDrainMax > 0 ? Math.max(sumStackDfu([...pieceStacks.values()], [...served.values()]) + pieceLoose, pieceDrainMax) : (beyond.get(tree.root)?.served ?? []).reduce((sum, s) => sum + s.dfu, 0);
    longest = Math.max(longest, beyond.get(tree.root)?.farFt ?? 0);
    // 906.1 note a: a stack vent or vent stack's developed length runs from its vent connection to the open air.
    const classFar = new Map<Node, number>();
    for (let i = tree.order.length - 1; i >= 0; i--) {
      const n = tree.order[i];
      if (n === undefined || !stackClass.has(n)) continue;
      let far = farEnd(n);
      for (const k of tree.children.get(n) ?? []) {
        if (stackClass.has(k)) far = Math.max(far, classFar.get(k) ?? 0);
        const s = served.get(k);
        if (s && (s.onStack || s.onDrain)) far = Math.max(far, d0.get(k) ?? 0);
      }
      classFar.set(n, far);
    }
    // Every other vent's developed length runs to the vent stack or stack vent it joins (906.3).
    const joinsAt = new Map<Node, number>();
    for (const n of tree.order) {
      const p = tree.parent.get(n);
      joinsAt.set(n, p === null || p === undefined ? 0 : stackClass.has(p) && !stackClass.has(n) ? (d0.get(n) ?? 0) : (joinsAt.get(p) ?? 0));
    }
    for (const n of tree.order) {
      if (!isVentPipe(n)) continue;
      const seg = segOf(model, n) as RunSegment;
      const b = beyond.get(n);
      if (!b || b.served.length === 0) continue;
      const drainSeg = drainSegmentOf.get(n) ?? null;
      const drain = drainSeg
        ? {
            inches: Math.max(proposedBySeg.get(drainSeg.id) ?? 0, nominalInOf(drainSeg.size)),
            isStack: vertical(drainSeg) && stacks.own(drainSeg.id) !== null,
          }
        : null;
      const label = labelOf(model, seg);
      let inches: number;
      let governs: string;
      let role: PipeSizingRole;
      let ventKind: VentKind;
      let dfu: number;
      let developed: number;
      let carries: string;
      let stackNames: string[] = [];
      const info = stackClass.has(n) ? nodeInfo.get(n) : undefined;
      if (info) {
        role = "vent_stack";
        anyStack = true;
        const served906 = info.servedStacks;
        stackNames = served906.map(stackName);
        dfu = info.ventedDfu ?? 0;
        ventKind = info.kind;
        const sized = served906.map((s) => stackDiameter(model, s, proposedBySeg));
        // Multiple stacks can empty into a larger horizontal building
        // drain. That common downstream pipe is not a 904.5 stack.
        const largest = Math.max(0, ...sized);
        if (ventKind === "vent_header") {
          // 904.5: from the base of the most distant stack to the open air, as a direct extension of one stack.
          let far = classFar.get(n) ?? farEnd(n);
          for (const s of b.served) {
            if (!s.onStack || !s.stack) continue;
            const z = at.get(s.node)?.z ?? s.stack.chain.bottomMm;
            far = Math.max(far, (d0.get(s.node) ?? 0) + Math.max(0, z - s.stack.chain.bottomMm) / MM_PER_FT);
          }
          developed = far;
        } else {
          developed = Math.max(classFar.get(n) ?? 0, farEnd(n));
        }
        // A header is sized as one stack carrying them all: the table's stack row is never smaller than one that lists that many units.
        const rowStack = ventKind === "vent_header" ? Math.max(largest, ipcTables.TABLE_906_1.find((r) => r.stackIn >= largest - 1e-9 && r.dfu >= dfu - 1e-9)?.stackIn ?? largest) : largest;
        const kindWords = ventKind === "vent_header" ? `vent header joining ${stackNames.join(", ")}` : ventKind === "stack_vent" ? "stack vent" : "vent stack";
        carries = `${round(dfu, 2)} DFU vented, ${round(developed, 1)} ft developed length, serving the ${nominalLabel(largest)}" stack (${kindWords}${ventKind !== "vent_header" && stackNames.length === 1 ? `, ${stackNames[0]}` : ""})`;
        if (largest <= 0) {
          findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `The ${label}: the stack it vents has no size, so Table 906.1 can't be read` });
          continue;
        }
        const t = ventByTable(rowStack, dfu, developed);
        if ("reason" in t) {
          findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `The ${label}: ${t.reason}` });
          continue;
        }
        inches = Math.max(t.inches, largest / 2, VENT_MIN_IN);
        const table = `Table 906.1 (${nominalLabel(t.row.stackIn)}" stack, ${t.row.dfu} DFU row)`;
        governs = inches > t.inches + 1e-9 ? `906.1: half the ${nominalLabel(largest)}" stack, 1-1/4" least` : ventKind === "vent_header" ? `904.5 header, ${table}` : table;
      } else {
        role = "branch_vent";
        dfu = b.served.reduce((sum, s) => sum + s.dfu, 0);
        developed = Math.max(b.farFt, farEnd(n)) - (joinsAt.get(n) ?? 0);
        const relief = b.served.some((s) => s.onDrain);
        ventKind = relief ? "relief_vent" : b.served.length === 1 ? "individual_vent" : "branch_vent";
        carries = `${round(dfu, 2)} DFU vented, ${round(developed, 1)} ft developed length${drain ? `, serving the ${nominalLabel(drain.inches)}" ${drain.isStack ? "stack" : "drain"}` : ""}`;
        const byTable = TABLE_710_1_2.find((r) => r.branch >= dfu - 1e-9)?.nominalIn ?? null;
        if (byTable === null && !(relief && drain)) {
          findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `The ${label}: ${round(dfu, 2)} DFU is beyond Table 710.1(2), so 906.2 has no drain to halve` });
          continue;
        }
        // A relief vent's drain is the one it is tied into, at the size that drain requires.
        const required = relief && drain ? Math.max(byTable ?? 0, drain.inches) : (byTable ?? 0);
        const half = Math.max(required / 2, VENT_MIN_IN);
        governs = half > required / 2 + 1e-9 ? '906.2: 1-1/4" least' : `906.2: half the ${nominalLabel(required)}" drain ${relief && drain && drain.inches >= (byTable ?? 0) ? "it relieves" : "Table 710.1(2) requires"}`;
        inches = half;
        if (developed > VENT_UPSIZE_OVER_FT) {
          const base = listedAtLeast(seg, half) ?? half;
          const up = listedAbove(seg, base);
          if (up === null) {
            findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `The ${label} is over ${VENT_UPSIZE_OVER_FT} ft and its product has no size above ${nominalLabel(base)}"` });
            continue;
          }
          inches = up;
          governs = `${governs}, one size up over ${VENT_UPSIZE_OVER_FT} ft developed length`;
        }
      }
      const listed = listedAtLeast(seg, inches);
      if (listed === null) {
        findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `The ${label}'s product doesn't come as large as ${nominalLabel(inches)}"` });
        continue;
      }
      proposals.push({ ...proposalOf(seg, label, role, listed, carries, governs), ventKind, dfu: round(dfu, 2), developedLengthFt: round(developed, 1), ...(stackNames.length > 0 ? { stacks: stackNames } : {}) });
    }
    for (const [n, s] of served) {
      if (s.sanitary === null && s.dfu > 0) findings.push({ code: "walk", severity: "warning", elementId: n.includes("#") ? pipeNodeId(n) : n, message: `${labelFor(model, n)} vents a fixture whose drain isn't in a sanitary system, so the drain it serves is unknown; vents there are sized on 906.2 alone` });
    }
  }
  if (noTerminal) findings.push({ code: "no_vent_terminal", severity: "warning", elementId: system.id, message: `${system.name} has a piece with no open end to the air (a vent through the roof); its developed length is counted from its highest pipe. Run it through the roof or to a vent stack.` });
  steps.push({ label: "Vented", detail: `${round(totalVented, 2)} DFU. The longest developed length is ${round(longest, 1)} ft from the farthest vent connection to the sizing endpoint (906.3).`, cite: [ipcCite(ipc, "vent_length")] });
  if (valveEnds.size > 0) {
    const n = valveEnds.size;
    steps.push({ label: "Air admittance valves", detail: `${n} valve${n === 1 ? " ends" : "s end"} this vent. Sizing does not check ${n === 1 ? "its" : "their"} installation: the air-admittance-valve-check rule checks branch, height, vent size and a vent to the open air (918.3.1, 918.4, 918.7); listing (918.1), access and ventilation (918.5) and prohibited locations (918.8) are for review.`, cite: [ipcCite(ipc, "aav_branch"), ipcCite(ipc, "aav_location"), ipcCite(ipc, "aav_open_air")] });
  }
  if (anyStack) steps.push({ label: "Stack vents and vent stacks", detail: "Table 906.1 by the stack's size (drawn or required, the larger), the units on the stack at its base and the developed length from the vent connection to the open air; at least half the stack and 1-1/4 in.", cite: [ipcCite(ipc, "vent_stack")] });
  if (proposals.some((p) => p.ventKind === "vent_header")) steps.push({ label: "Vent headers", detail: "Where stack vents or vent stacks join a header to one terminal: Table 906.1 on the sum of the stacks' units and the longest developed length from the base of the most distant stack to the open air, as a direct extension of one stack.", cite: [ipcCite(ipc, "vent_header"), ipcCite(ipc, "vent_stack")] });
  steps.push({ label: "Other vents", detail: `Half the drain Table 710.1(2) requires for the units vented, 1-1/4 in. at least, one size up over ${VENT_UPSIZE_OVER_FT} ft`, cite: [ipcCite(ipc, "vent_branch"), ipcCite(ipc, "branch_stack")] });
  changeFindings(proposals, findings);
  return {
    ok: true,
    sizing: { systemId: system.id, systemName: system.name, systemKind: system.systemKind, service: "vent", sizingMode: mode.mode, sizingModeFrom: mode.from, curve: null, designPoint: null, availablePsi: null, allowablePsiPer100Ft: null, maxVelocityFps: null, developedLengthFt: longest > 0 ? round(longest, 1) : null, totalLoad: round(totalVented, 2), proposals: proposals.sort((a, b) => a.segmentId.localeCompare(b.segmentId)), findings },
    steps,
    cites,
  };
}

function labelFor(model: ModelState, n: Node): string {
  const el = model.elements[n.includes("#") ? pipeNodeId(n) : n];
  if (el?.kind === "load_point") return `Vent point ${el.mark ?? el.connectionType ?? el.id}`;
  return el ? `${el.kind === "part" ? "Fixture" : "Pipe"} ${el.id}` : n;
}

// ------------------------------------------------------------------ storm

/** The roof area entered for a drain, sq ft, and whether it was entered on the drain itself or comes from its library type. */
export interface EnteredRoofArea {
  readonly sqft: number;
  readonly from: "drain" | "type";
}

const roofAreaOf = (bag: { readonly custom?: readonly { readonly name: string; readonly value: number }[] } | undefined): number | null => {
  const area = bag?.custom?.find((c) => /roof\s*area|drain(ed|age)?\s*area/i.test(c.name));
  return area && Number.isFinite(area.value) ? area.value : null;
};

/** What a drain's point or part says its roof area is; null when nothing does. Storm sizing and the roof drainage review both read it here. */
export function enteredRoofArea(elements: ModelState["elements"], el: LoadPointElement | PartInstance): EnteredRoofArea | null {
  if (el.kind === "load_point") {
    const sqft = roofAreaOf(loadPointQuantities(elements, el));
    return sqft === null ? null : { sqft, from: roofAreaOf(el.values) === null ? "type" : "drain" };
  }
  const type = elements[el.typeId];
  for (const k of ROOF_AREA_KEYS) {
    const own = el.values[k];
    if (typeof own === "number" && own > 0) return { sqft: own, from: "drain" };
    const typed = type?.kind === "part_type" ? type.definition.typeValues[k] : undefined;
    if (own === undefined && typeof typed === "number" && typed > 0) return { sqft: typed, from: "type" };
  }
  return null;
}

/** A drain's roof area: what the point or part says, else its flow back to area at the design rate. */
function ownRoofArea(model: ModelState, lw: PipeLoadWalk, n: Node, rate: number): number {
  const el = model.elements[n.includes("#") ? pipeNodeId(n) : n];
  if (el?.kind === "load_point" || (el?.kind === "part" && n.includes("#"))) {
    const entered = enteredRoofArea(model.elements, el);
    if (entered) return entered.sqft;
  }
  const gpm = lw.own.get(n) ?? 0;
  return gpm > 0 ? (gpm * SQFT_PER_GPM_AT_1_IN_PER_HR) / rate : 0;
}

export function sizeStormSystem(model: ModelState, system: MepSystem, ipc: IpcEdition, mode: Mode): SizingOutcome {
  const findings: PipeSizingFinding[] = [];
  const steps: CalcStep[] = [];
  const cites: Citation[] = [ipcCite(ipc, "rainfall"), ipcCite(ipc, "storm_leader"), ipcCite(ipc, "storm_drain")];
  const base = { systemId: system.id, systemName: system.name, systemKind: system.systemKind, service: "storm" as const, sizingMode: mode.mode, sizingModeFrom: mode.from, curve: null, designPoint: null, availablePsi: null, allowablePsiPer100Ft: null, maxVelocityFps: null, developedLengthFt: null };
  const rate = system.design?.pipe?.rainfallInPerHr;
  if (rate === undefined) {
    findings.push({ code: "no_rainfall_rate", severity: "error", elementId: system.id, message: `${NOT_IN_LIBRARY.rainfall}, so storm pipe isn't sized by a guessed rate. Set ${system.name}'s design rainfall (100-year, 1-hour, in/h) from approved local weather data (1106.1).` });
    return { ok: true, sizing: { ...base, totalLoad: 0, proposals: [], findings }, steps, cites };
  }
  const leaderCol = Math.ceil(rate - 1e-9);
  const drainCol = leaderCol;
  steps.push({ label: "Rainfall rate", detail: `${rate} in/h (${system.name}'s design rate), read in the ${leaderCol} in/h column${leaderCol > rate + 1e-9 ? " (the next whole inch per hour, conservative)" : ""}`, cite: [ipcCite(ipc, "rainfall")] });
  const design = mergePipeDesign(undefined, system.design?.pipe);
  const proposals: PipeSizeProposal[] = [];
  const seen = new Set<string>();
  let total = 0;
  let flatNoted = false;
  for (const seg0 of elementsOfKind(model.elements, "run_segment")) {
    if (seg0.systemId !== system.id || seg0.size.shape !== "pipe" || seen.has(seg0.id)) continue;
    const warnings: PipeWarning[] = [];
    const lw = pipeLoadWalk(model.elements, system, seg0.id as ElementId, design, warnings);
    for (const id of lw.memberIds) seen.add(id);
    for (const w of warnings) {
      const el = w.elementId === null ? undefined : model.elements[w.elementId];
      // A drain that gives its roof area needs no fixture units or flow.
      if ((el?.kind === "part" || el?.kind === "load_point") && enteredRoofArea(model.elements, el) !== null) continue;
      const message = w.message
        .replace(/has no fixed flow; set it/, "has no roof area or flow; give it a custom quantity \"Roof area\" (sq ft) or a flow")
        .replace(/has no drainage fixture units; add it to the fixture table or the part type/, "has no roof area, so nothing is sized for it; enter the area it drains (roof_area_sqft)");
      findings.push({ code: "walk", severity: "warning", elementId: w.elementId, message });
    }
    const order = lw.walk.order;
    const kids = (n: Node) => lw.walk.children.get(n) ?? [];
    const area = new Map<Node, number>();
    for (let i = order.length - 1; i >= 0; i--) {
      const n = order[i];
      if (n === undefined) continue;
      area.set(n, ownRoofArea(model, lw, n, rate) + kids(n).reduce((sum, k) => sum + (area.get(k) ?? 0), 0));
    }
    total = Math.max(total, area.get(lw.root) ?? 0, ...order.map((n) => area.get(n) ?? 0));
    const required = new Map<Node, { inches: number; role: PipeSizingRole; carries: string; governs: string }>();
    for (const n of order) {
      const seg = segOf(model, n);
      if (!seg) continue;
      const sqft = area.get(n) ?? 0;
      if (sqft <= 0) continue;
      const label = labelOf(model, seg);
      if (vertical(seg)) {
        if (leaderCol > 12) {
          findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `${rate} in/h is beyond Table 1106.2(1)'s 12 in/h (the ${label})` });
          continue;
        }
        const row = TABLE_1106_2_1.find((r) => (r.maxSqFt[leaderCol - 1] ?? 0) >= sqft - 1e-9);
        if (!row) {
          findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `${round(sqft, 0)} sq ft at ${rate} in/h is beyond Table 1106.2(1) (the ${label}); split it between leaders` });
          continue;
        }
        required.set(n, { inches: row.nominalIn, role: "storm_leader", carries: `${round(sqft, 0)} sq ft of roof at ${rate} in/h`, governs: `Table 1106.2(1), leader` });
        continue;
      }
      const slope = slopeInPerFt(seg);
      checkSlopePrecision(seg, label, TABLE_1106_3_SLOPES, findings);
      const grade = slopeAssessment(seg, STORM_MIN_SLOPE_IN_PER_FT);
      if (grade === "ambiguous") {
        findings.push({ code: "not_sized_here", severity: "warning", elementId: seg.id, message: `The ${label} has no confirmed slope column in Table 1106.3. Verify the minimum fall before sizing it.` });
        continue;
      }
      if (slope <= 0) findings.push({ code: "level_drain", severity: "error", elementId: seg.id, message: `The ${label} is level; a storm drain needs fall (1/8 in/ft least, 1106.3). Sized at 1/8 in/ft for now.` });
      else if (grade === "below" && !flatNoted) {
        flatNoted = true;
        findings.push({ code: "storm_slope", severity: "warning", elementId: seg.id, message: `The ${label} falls ${round(slope, 3)} in/ft, under 1106.3's 1/8 in/ft least; sized at 1/8 in/ft. Steepen it or get it approved.` });
      }
      if (drainCol > 6) {
        findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `${rate} in/h is beyond Table 1106.3's 6 in/h (the ${label})` });
        continue;
      }
      const stormCol = Math.max(0, slopeColumn(TABLE_1106_3_SLOPES, seg));
      const s = [TABLE_1106_3_SLOPES[stormCol] ?? TABLE_1106_3_SLOPES[0], stormCol] as const;
      const row = TABLE_1106_3.find((r) => (r.maxSqFt[s[1]]?.[drainCol - 1] ?? 0) >= sqft - 1e-9);
      if (!row) {
        findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `${round(sqft, 0)} sq ft at ${rate} in/h is beyond Table 1106.3 at ${s[0]} in/ft (the ${label})` });
        continue;
      }
      required.set(n, { inches: row.nominalIn, role: "storm_drain", carries: `${round(sqft, 0)} sq ft of roof at ${rate} in/h, ${round(slope, 3)} in/ft`, governs: `Table 1106.3 at ${s[0]} in/ft` });
    }
    // Never smaller than a pipe draining into it.
    const finalIn = new Map<Node, number>();
    for (let i = order.length - 1; i >= 0; i--) {
      const n = order[i];
      if (n === undefined) continue;
      const fromKids = Math.max(0, ...kids(n).map((k) => finalIn.get(k) ?? 0));
      const own = required.get(n);
      finalIn.set(n, own ? Math.max(own.inches, fromKids) : fromKids);
    }
    for (const [n, own] of required) {
      const seg = segOf(model, n);
      if (!seg) continue;
      const inches = finalIn.get(n) ?? own.inches;
      const listed = listedAtLeast(seg, inches);
      if (listed === null) {
        findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `The ${labelOf(model, seg)}'s product doesn't come as large as ${nominalLabel(inches)}"` });
        continue;
      }
      proposals.push(proposalOf(seg, labelOf(model, seg), own.role, listed, own.carries, inches > own.inches + 1e-9 ? "a larger pipe drains into it" : own.governs));
    }
  }
  cites.push(methodCite("Roof drain flow to area", `sq ft = gpm x ${SQFT_PER_GPM_AT_1_IN_PER_HR} / rainfall in/h, for a drain that gives its flow instead of its area`, "IPC Appendix B, 0.0104 gpm per sq ft per in/h"));
  steps.push({ label: "Roof area", detail: `${round(total, 0)} sq ft at the outfall; leaders by Table 1106.2(1), horizontal drains by Table 1106.3 at their fall, never smaller downstream`, cite: [ipcCite(ipc, "storm_leader"), ipcCite(ipc, "storm_drain")] });
  changeFindings(proposals, findings);
  return { ok: true, sizing: { ...base, totalLoad: round(total, 0), rainfallInPerHr: rate, proposals: proposals.sort((a, b) => a.segmentId.localeCompare(b.segmentId)), findings }, steps, cites };
}
