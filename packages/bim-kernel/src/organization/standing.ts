import type { BimElement, ModelState } from "../types";
import { isOrganized, organizationOf, phaseStatusAt, viewPhaseFilterId, viewPhaseId, type DisplayContext } from "./model";

/**
 * What stands in a view's phase, for anything one element does to another:
 * a wall's joins, the gap a teeing wall leaves in a face, a door's hole.
 * `displayResolver` says how an element draws; this says whether it is there
 * to shape its neighbours.
 *
 * - Work built later, or demolished earlier, is not there.
 * - Work demolished in the view's phase is on its way out. It still meets what
 *   was there with it, and what stays never makes room for it.
 * - A phase filter that hides new work shows the model before it was built,
 *   and one that hides demolished work shows it already gone. Hidden existing
 *   work still stands: hiding it only leaves it out of the picture.
 */
export type Standing = "absent" | "existing" | "new" | "leaving";

export interface PhaseStanding {
  /** Two standings with the same key answer alike, whatever revision they were read from. */
  readonly key: string;
  of(el: BimElement): Standing;
  /** Whether `el`'s ends and faces are shaped by `other` (not the same both ways: see `leaving`). */
  meets(el: BimElement, other: BimElement): boolean;
  /** Whether what is hosted on `host` cuts it. An opening on its way out stays open while it still draws. */
  cuts(host: BimElement, hosted: BimElement): boolean;
}

/** The phases an element is built and demolished in, as stored: elements with the same key always stand alike. */
export const phasePairKey = (el: BimElement): string => `${el.phaseCreated ?? ""}|${el.phaseDemolished ?? ""}`;

/** What stands in the phase and phase filter a view asks for. Constant work per element, like `displayResolver`. */
export function phaseStandingOf(model: Pick<ModelState, "elements" | "connections">, ctx: DisplayContext, checkpoint = false): PhaseStanding {
  const org = organizationOf(model);
  const at = org.phaseIndex.get(viewPhaseId(org, ctx)) ?? Math.max(0, org.phases.length - 1);
  const statuses = org.filterById.get(viewPhaseFilterId(org, ctx))?.entry.statuses;
  const shown = {
    // A construction checkpoint is after demolition with the temporary works
    // of this phase still present. Display filters never change physical standing.
    new: checkpoint || statuses?.new !== "hide",
    demolished: !checkpoint && statuses?.demolished !== "hide",
    temporary: checkpoint || statuses?.temporary !== "hide",
  };
  const read = (el: BimElement): Standing => {
    const status = phaseStatusAt(org, el, at);
    if (status === "existing") return "existing";
    if (status === "new" || status === "temporary") return shown[status] ? "new" : "absent";
    return status === "demolished" && shown.demolished ? "leaving" : "absent";
  };
  // Most elements name no phase and stand alike; the rest share a few pairs of phases.
  let plain: Standing | undefined;
  const byPair = new Map<string, Standing>();
  const of = (el: BimElement): Standing => {
    if (!isOrganized(el)) return "existing";
    if (el.phaseCreated === undefined && el.phaseDemolished === undefined) return (plain ??= read(el));
    const key = phasePairKey(el);
    let hit = byPair.get(key);
    if (hit === undefined) byPair.set(key, (hit = read(el)));
    return hit;
  };
  return {
    key: `${org.phases.map((p) => p.id).join(",")}@${at}:${shown.new ? "n" : ""}${shown.demolished ? "d" : ""}${shown.temporary ? "t" : ""}`,
    of,
    // Demolition in a phase comes before that phase's new work, so the two never meet (`phasesCoexist`).
    meets: (el, other) => {
      const o = of(other);
      if (o === "existing") return true;
      if (o === "absent") return false;
      return (of(el) === "leaving") === (o === "leaving");
    },
    cuts: (host, hosted) => {
      const h = of(hosted);
      return h !== "absent" && !(h === "new" && of(host) === "leaving");
    },
  };
}
