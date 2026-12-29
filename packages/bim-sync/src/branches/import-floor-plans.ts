import { levelFloorPlans, MAX_BATCH_STEPS, type Actor, type IfcImportPlan, type IfcImportReport, type ImportSource } from "@permitzip/bim-kernel";
import type { Sequencer } from "../sequencer";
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
  sequencer: Pick<Sequencer, "head" | "submit">,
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
    const plans = levelFloorPlans(head, { elementIds: landed.map((r) => r.id), levelIds: landed.filter((r) => r.kind === "level").map((r) => r.id), linked });
    if (plans.passedOver.length > 0) notes.push(passedOverNote(plans.passedOver));
    if (plans.strays > 0) notes.push(`${plans.strays} ${plans.strays === 1 ? "object stands" : "objects stand"} far from the rest of the building, so the new floor plans don't reach ${plans.strays === 1 ? "it" : "them"}`);
    for (let at = 0; at < plans.commands.length; at += MAX_BATCH_STEPS) {
      const commands = plans.commands.slice(at, at + MAX_BATCH_STEPS);
      const outcome = await sequencer.submit(
        {
          idempotencyKey: `${session}-plans-${at}`.slice(0, 128),
          baseRevision: (await sequencer.head()).revision,
          actor,
          clientSessionId: session,
          command: { type: "batch_documents", label: `Floor plans for ${source.label}`.slice(0, 160).trim(), commands },
        },
        { writerReads: thisServerReads },
      );
      if (outcome.status !== "committed") {
        console.error("[bim-sync/import-floor-plans] the floor plans were refused; the import stays", { error: outcome.error });
        notes.unshift(`The floor plans couldn't be made: ${outcome.error.message}`);
        break;
      }
      made.push(...commands.map((c) => c.name));
      if (outcome.revision === landedRevision + 1) landedRevision = outcome.revision;
    }
  } catch (err) {
    console.error("[bim-sync/import-floor-plans] making the floor plans failed; the import stays", { err });
    notes.unshift("The floor plans couldn't be made. Everything else came in; make them with New floor plan");
  }
  return { made, notes, revisions: Math.ceil(made.length / MAX_BATCH_STEPS), landedRevision };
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
