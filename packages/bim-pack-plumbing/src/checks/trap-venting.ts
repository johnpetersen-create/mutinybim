import { elementsOfKind, resolveConnectors, type BimElement, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { closedVentOf, fullSizeStackVent, ownVentState, type ClosedVent } from "./capped-vents";
import { canBeWetVented, canSupplyWetVent, wetVentClassOf, wetVentedFixtures, type FixtureClass } from "./vent-layout";
import {
  checkCircuitVenting,
  checkIslandVenting,
  checkStackVenting,
  checkVentConnections,
  codeRulesFor,
  fixturesDrainingIntoStack,
  isDrainSegment,
  isFixtureTail,
  isPlumbingFixturePart,
  isVentSegment,
  isVentTakeoffBelowCenterline,
  isVertical,
  partDefOf,
  runNeighbours,
  STACK_MIN_RISE_MM,
  throughInlineDrainPart,
  verticalDrainStack,
  type VentingFinding,
} from "./venting";
import type { ResolvedPlumbingCodeRules } from "../routing/pipe/plumbing-settings";

type Elements = Readonly<Record<string, BimElement>>;

// ------------------------------------------------------------------ IPC Trap Venting Compliance (IPC 901.2 / 909.1 / 912)

interface WetVentSource {
  readonly cls: FixtureClass;
  readonly vent: "open" | ClosedVent | null;
}
const wetVentSourceCache = new WeakMap<object, Map<string, WetVentSource>>();

/** What a fixture offers its neighbors as a wet vent: its class, and its own dry vent if one of that class can. Read once per fixture. */
function wetVentSourceOf(els: Elements, part: PartInstance): WetVentSource {
  let known = wetVentSourceCache.get(els);
  if (!known) wetVentSourceCache.set(els, (known = new Map<string, WetVentSource>()));
  let source = known.get(part.id);
  if (!source) {
    const cls = wetVentClassOf(els, part);
    known.set(part.id, (source = { cls, vent: canSupplyWetVent(cls) ? ownVentState(els, part, false) : null }));
  }
  return source;
}

/**
 * The horizontal wet vent this fixture is on (IPC 912), among the fixtures on its branch: open to the air, or
 * the capped vent it would have had. The branch walk has no direction, so it also meets fixtures on other
 * branches of the same building drain. The layout reader follows the flow, and has to find the wet vent too.
 * One case is accepted without it, as it always was: a water closet, urinal, bathtub, shower or floor drain
 * near a dry-vented lavatory.
 */
function wetVentOf(els: Elements, part: PartInstance, branchFixtures: readonly PartInstance[]): "open" | ClosedVent | null {
  const { cls } = wetVentSourceOf(els, part);
  if (!canBeWetVented(cls)) return null;
  let capped: ClosedVent | null = null;
  for (const other of branchFixtures) {
    if (other.levelId !== part.levelId) continue;
    const source = wetVentSourceOf(els, other);
    if (source.vent === null || (capped && source.vent !== "open")) continue;
    const byKind = source.cls === "lavatory" && cls !== "lavatory" && cls !== "bidet";
    if (!byKind && !wetVentedFixtures(els, source.vent === "open" ? "open" : "drawn").has(part.id)) continue;
    if (source.vent === "open") return "open";
    capped = source.vent;
  }
  return capped;
}

/** The most elements a capped vent's finding lists; the rest stay in its `group`. */
const CAPPED_LIST_MAX = 8;

/** The fixtures one capped piece of vent piping leaves without air, as one finding however many they are. */
function cappedVentFinding(vent: ClosedVent, reliesOnIt: readonly PartInstance[], code: string): VentingFinding {
  const parts = [...reliesOnIt].sort((a, b) => (a.id < b.id ? -1 : 1));
  const short = (part: PartInstance): string => {
    const name = part.mark.trim() || part.id;
    const max = parts.length === 1 ? 40 : 16;
    return name.length > max ? `${name.slice(0, max - 1).trimEnd()}…` : name;
  };
  const first = parts[0] as PartInstance;
  const names = parts.slice(0, 3).map(short).join(", ") + (parts.length > 3 ? ` and ${parts.length - 3} more` : "");
  const one = parts.length === 1;
  const ids = [...parts.map((p) => p.id), ...vent.capIds];
  return {
    kind: "trap_vent",
    code: "fixture_vent_capped",
    severity: "error",
    elementIds: ids.slice(0, CAPPED_LIST_MAX),
    ...(ids.length > CAPPED_LIST_MAX ? { group: { lead: [], ids } } : {}),
    anchorId: first.id,
    message: `${one ? `${names}'s vent` : `The vent serving ${names}`} is capped at every end, so no air reaches ${one ? "its trap" : "their traps"} (IPC 901.2 / 904.1)`,
    cite: `${code} / IPC 901.2 / 904.1`,
    fixHint: "take the cap off and carry the vent to the open air, or join it to a vent that goes there",
  };
}

/**
 * Verifies that every connected sanitary/grease plumbing fixture trap is properly vented
 * per IPC Chapter 9:
 *  - Individual / common dry vent attached to the fixture's vent connector (IPC 910 / 911), OR
 *  - Horizontal bathroom-group wet vent from a dry-vented bathroom fixture on the SAME horizontal
 *    branch / story (IPC 912), OR
 *  - Branch / circuit vent tapping the fixture's horizontal drainage branch (IPC 914 / 915), OR
 *  - Compliant single-story waste stack vent extending full-size upward to a vent (IPC 913).
 *
 * Unvented fixtures (especially upper-level fixtures draining into a soil stack with no
 * vent branch tying into the vent stack) are flagged with `unvented_fixture_trap`. A vent whose
 * every end is capped brings no air and counts as none: the fixtures that rely on it are flagged
 * together with `fixture_vent_capped`, once per capped vent.
 */
export function checkTrapVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const els = model.elements;
  const rules = codeRulesFor(els, rulesOverride);
  const code = rules.codeBasis;
  const findings: VentingFinding[] = [];
  // Per vertical drain segment: the above-foot fixtures when the stack continues full-size as a vent.
  const stackVentFixtures = new Map<string, { readonly fixtures: ReadonlyMap<string, string>; readonly vent: "open" | ClosedVent } | null>();
  const onCapped = new Map<ClosedVent, PartInstance[]>();

  for (const part of elementsOfKind(els, "part")) {
    if (part.planned !== undefined) continue;
    if (!isPlumbingFixturePart(els, part)) continue;
    const def = partDefOf(els, part);
    if (!def) continue;

    // Must actually be connected to a sanitary or grease_waste drain (unrouted placeholders are checked separately)
    const drainSeeds: string[] = [];
    for (const c of resolveConnectors(def, part.values)) {
      if (c.domain !== "pipe" || (c.systemKind !== "sanitary" && c.systemKind !== "grease_waste")) continue;
      for (const nb of runNeighbours(els, `${part.id}#${c.id}`)) drainSeeds.push(nb);
    }
    if (drainSeeds.length === 0) continue;

    // 1. A direct individual/common vent, including a modeled AAV on this fixture.
    // AAV presence is topology only. It doesn't establish installation compliance
    // or satisfy the building's outdoor vent or another fixture's wet vent (IPC 918).
    const ownVent = ownVentState(els, part, true);
    if (ownVent === "open") continue;

    // 2. Walk this fixture's SAME-STORY horizontal drainage branch (stop at multi-story vertical soil stacks >= 1800 mm!)
    const seen = new Set<string>([part.id, ...drainSeeds]);
    const queue: string[] = [...drainSeeds];
    const sameBranchFixtures: PartInstance[] = [];
    let hasBranchVent = false;
    let joinedMultiStoryStack = false;
    let hasSingleStoryStackVent = false;
    let cappedBranchVent: ClosedVent | null = null;
    let cappedStackVent: ClosedVent | null = null;

    while (queue.length > 0) {
      const node = queue.shift() as string;
      const hash = node.indexOf("#");
      if (hash >= 0) {
        const pid = node.slice(0, hash);
        if (pid === part.id) continue;
        const other = els[pid];
        if (other?.kind === "part" && isPlumbingFixturePart(els, other)) {
          sameBranchFixtures.push(other);
        }
        // A cleanout or backwater valve on the branch is part of the pipe: go on through it.
        for (const nb of throughInlineDrainPart(els, node)) {
          if (seen.has(nb)) continue;
          seen.add(nb);
          queue.push(nb);
        }
        continue;
      }
      const el = els[node];
      if (!el) continue;
      if (el.kind === "run_segment") {
        const ventFlag: boolean = isVentSegment(els, el);
        if (ventFlag) {
          const capped = closedVentOf(els, el.id);
          if (capped) cappedBranchVent ??= capped;
          else hasBranchVent = true;
          continue;
        }
        const drainFlag: boolean = isDrainSegment(els, el);
        if (!drainFlag) continue;
        if (isVertical(el)) {
          // A stack (not this or another fixture's own tail) that goes on up as a vent: a stack vent.
          // Reaching the stack from its outlet doesn't mean this fixture drains into its vented portion.
          let stackVent = stackVentFixtures.get(el.id);
          if (stackVent === undefined) {
            const stack = verticalDrainStack(els, el.id);
            const vent = isFixtureTail(els, stack.ids, stack.segs) ? null : fullSizeStackVent(els, stack.segs);
            stackVent = vent ? { vent, fixtures: fixturesDrainingIntoStack(els, stack.ids, stack.segs) } : null;
            for (const s of stack.segs) stackVentFixtures.set(s.id, stackVent);
          }
          const drainsIn = stackVent?.fixtures.has(part.id) === true;
          const oneStory = stackVent !== null && [...stackVent.fixtures.values()].every((l) => l === part.levelId);
          if (stackVent?.vent === "open") {
            if (drainsIn) {
              if (oneStory) hasSingleStoryStackVent = true;
              else joinedMultiStoryStack = true;
            }
            continue; // What lies beyond the stack is not this fixture's branch.
          }
          // A capped stack vent is no vent: the walk goes on as if the stack had none.
          if (stackVent && drainsIn) {
            if (!oneStory) {
              joinedMultiStoryStack = true;
              continue; // A stack with fixtures of other stories is never crossed, however short this piece of it is.
            }
            cappedStackVent ??= stackVent.vent as ClosedVent;
          }
          const riseMm = Math.abs(el.end.z - el.start.z);
          if (riseMm >= STACK_MIN_RISE_MM) {
            joinedMultiStoryStack = true;
            continue; // Do NOT cross into another story's fixtures!
          }
        }
      } else if (el.kind !== "run_fitting") {
        continue;
      } else if (isVentTakeoffBelowCenterline(els, el)) {
        // A vent taken off the side or bottom of a horizontal drain doesn't protect the trap (IPC 905.3).
        continue;
      }
      for (const nb of runNeighbours(els, node)) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        queue.push(nb);
      }
    }

    // Direct branch / circuit vent tapping this horizontal branch
    if (hasBranchVent) continue;

    // IPC 912 horizontal wet venting: a bathroom group fixture sharing the SAME horizontal
    // branch on the SAME floor with a bathroom fixture that has its own dry vent.
    const wetVent = wetVentOf(els, part, sameBranchFixtures);
    if (wetVent === "open") continue;

    // IPC 913 single-story waste stack vent (only when not on a multi-story unvented stack)
    if (hasSingleStoryStackVent && !joinedMultiStoryStack) continue;

    // The vent it would have had is capped: reported once for that vent, with every fixture that relies on it.
    const capped = ownVent ?? cappedBranchVent ?? cappedStackVent ?? wetVent;
    if (capped) {
      const parts = onCapped.get(capped);
      if (parts) parts.push(part);
      else onCapped.set(capped, [part]);
      continue;
    }

    const partName = part.mark.trim() || part.id;
    findings.push({
      kind: "trap_vent",
      code: "unvented_fixture_trap",
      severity: "error",
      elementIds: [part.id],
      anchorId: part.id,
      message: `${partName} drains to sanitary/waste with no vent branch, horizontal wet vent (IPC 912), or circuit vent protecting its trap (${code} / IPC 901.2 / 909.1)`,
      cite: `${code} / IPC 901.2`,
      fixHint: `connect ${partName}'s vent port to a branch vent header tied into the vent stack (VTR), or, for a bathroom fixture, wet-vent it from another bathroom fixture with its own dry vent on the same horizontal branch`,
    });
  }
  for (const [vent, parts] of onCapped) findings.push(cappedVentFinding(vent, parts, code));

  return findings;
}

/** The five venting checks together. */
export function checkAllPlumbingVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const rules = codeRulesFor(model.elements, rulesOverride);
  return [
    ...checkCircuitVenting(model, rules),
    ...checkIslandVenting(model, rules),
    ...checkStackVenting(model, rules),
    ...checkTrapVenting(model, rules),
    ...checkVentConnections(model, rules),
  ];
}
