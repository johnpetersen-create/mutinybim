import { isLiveElement, levelFloorPlans, MAX_BATCH_STEPS, type Actor, type ElementId, type IfcImportPlan, type IfcImportReport, type ImportSource } from "@permitzip/bim-kernel";
import type { Sequencer } from "../sequencer";
import { StaleLeaseError } from "../store";
import { thisServerReads } from "../upgrade-policy";

/** Floors named in one note before it says how many more. */
const NAMED = 10;

export interface FloorPlansLanded {
  /** Their names, lowest floor first. */
  readonly made: readonly string[];
  readonly notes: readonly string[];
  readonly revisions: number;
  /** The revision the import ended on: the plans' own, or the one before when there are none or someone else is editing the branch already. */
  readonly landedRevision: number;
}

/**
 * A floor plan for each floor this import put something on, made on the
 * proposal's branch after its last record (`levelFloorPlans` decides, and
 * `create_view` makes each one). Never throws: the import has landed by now,
 * so whatever goes wrong here is a note in its report.
 */
export async function landFloorPlans(
  sequencer: BranchWriter,
  input: { readonly source: ImportSource; readonly plan: IfcImportPlan; readonly gone: ReadonlySet<string>; readonly actor: Actor; readonly session: string; readonly landedRevision: number },
): Promise<FloorPlansLanded> {
  const { source, plan, gone, actor, session } = input;
  const made: string[] = [];
  const notes: string[] = [];
  let { landedRevision } = input;
  try {
    const head = await sequencer.head();
    const landed = plan.records.filter((r) => !gone.has(r.id));
    const native = new Set<string>();
    for (const [sourceId, id] of plan.converted) if (!gone.has(id)) native.add(sourceId);
    // What stayed linked shows under the plans too, so they reach round it. Ground and site work stand on no storey.
    const linked = source.products.flatMap((p) => {
      const at = p.geometry.bounds;
      return at && p.storeyId && !native.has(p.sourceId) ? [{ minX: at.min.x, minY: at.min.y, maxX: at.max.x, maxY: at.max.y }] : [];
    });
    const plans = levelFloorPlans(head, { elementIds: landed.map((r) => r.id), ...floorsOfFile(source, plan), linked });
    if (plans.passedOver.length > 0) notes.push(passedOverNote(plans.passedOver));
    if (plans.strays > 0) notes.push(`${plans.strays} ${plans.strays === 1 ? "object stands" : "objects stand"} far from the rest of the building, so the new floor plans don't reach ${plans.strays === 1 ? "it" : "them"}`);
    for (let at = 0; at < plans.commands.length; at += MAX_BATCH_STEPS) {
      const commands = plans.commands.slice(at, at + MAX_BATCH_STEPS);
      const before = (await sequencer.head()).revision;
      let revision: number;
      try {
        const outcome = await sequencer.submit(
          {
            idempotencyKey: `${session}-plans-${at}`.slice(0, 128),
            baseRevision: before,
            actor,
            clientSessionId: session,
            command: { type: "batch_documents", label: `Floor plans for ${source.label}`.slice(0, 160).trim(), commands },
          },
          { writerReads: thisServerReads },
        );
        if (outcome.status !== "committed") {
          console.error("[bim-sync/import-floor-plans] the floor plans were refused; the import stays", { error: outcome.error });
          notes.unshift(`${made.length > 0 ? "Some of the" : "The"} floor plans couldn't be made: ${outcome.error.message}`);
          break;
        }
        revision = outcome.revision;
      } catch (err) {
        // The answer can be lost after the plans went in.
        const saved = err instanceof StaleLeaseError ? null : await savedWith(sequencer, commands.map((c) => c.viewId), before);
        if (saved === null) throw err;
        revision = saved;
      }
      made.push(...commands.map((c) => c.name));
      if (revision === landedRevision + 1) landedRevision = revision;
    }
  } catch (err) {
    console.error("[bim-sync/import-floor-plans] making the floor plans failed; the import stays", { err });
    notes.unshift(`${made.length > 0 ? "Some of the" : "The"} floor plans couldn't be made. Everything else came in; make them with New floor plan`);
  }
  return { made, notes, revisions: Math.ceil(made.length / MAX_BATCH_STEPS), landedRevision };
}

type BranchWriter = Pick<Sequencer, "head" | "submit"> & Partial<Pick<Sequencer, "durableRevision">>;

/** The revision that added these views when it is the one after `before` and is saved, else null: also when nothing can say so. */
async function savedWith(sequencer: BranchWriter, viewIds: readonly string[], before: number): Promise<number | null> {
  try {
    const head = await sequencer.head();
    // Edits show before they are saved. A host that can't say what is saved hasn't said this is.
    const saved = sequencer.durableRevision?.(head.revision) ?? before;
    return head.revision === before + 1 && saved >= head.revision && viewIds.every((id) => isLiveElement(head.elements[id])) ? head.revision : null;
  } catch {
    // The first error is the one to report.
    return null;
  }
}

/** The levels the file's storeys stand for, each to be answered for, and why nothing of the file is on one that stays empty. */
function floorsOfFile(source: ImportSource, plan: IfcImportPlan): { readonly levelIds: Iterable<string>; readonly emptyReasons: ReadonlyMap<string, string> } {
  const reasons = new Map<ElementId, string>();
  for (const id of plan.storeyLevels?.values() ?? []) reasons.set(id, "the file has nothing on it");
  for (const p of source.products) {
    const id = p.storeyId ? plan.storeyLevels?.get(p.storeyId) : undefined;
    if (id) reasons.set(id, "nothing the file has on it came in");
  }
  return { levelIds: reasons.keys(), emptyReasons: reasons };
}

export function withFloorPlans(report: IfcImportReport, plans: FloorPlansLanded): IfcImportReport {
  return { ...report, floorPlans: plans.made, notes: [...plans.notes, ...report.notes] };
}

function passedOverNote(floors: readonly { readonly level: string; readonly reason: string }[]): string {
  const byReason = new Map<string, string[]>();
  for (const f of floors) byReason.set(f.reason, [...(byReason.get(f.reason) ?? []), f.level]);
  const said = [...byReason].map(([reason, levels]) => {
    const more = levels.length - NAMED;
    return `${levels.slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""} (${reason})`;
  });
  return `No floor plan was made for ${said.join("; ")}`;
}
