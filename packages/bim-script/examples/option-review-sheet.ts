// SPDX-License-Identifier: Apache-2.0
/**
 * One saved design option on a draft review sheet (#2353): a plan, the south
 * elevation, a 3D view and an areas schedule of the option, with a draft note
 * that ties the sheet to the option's saved version.
 *
 * Run it on the option's own branch, right after you save the option in the
 * Versions panel. Put that saved version's exact name or id in reads.stageAt.at
 * and the reviewed Level 1 room ids in reads.stageAt.ids. For the next save,
 * update that one version value and choose a new sheet number. The views on
 * every sheet stay live. The note records only the source at creation.
 * `branches.current` says which branch and revision the script reads.
 * `schedule.stageAt` resolves that version through the same Versions panel read,
 * on this branch only: a version saved on Main or another branch is refused.
 * The note ties the sheet to the save only when the branch is still at the
 * saved revision, so what the sheet draws is what was saved. `branches.savedVersionGuard`
 * checks the branch commit history between the previous saved version (or branch fork base)
 * and this saved version: if another actor made intervening edits or saved one of the two
 * versions (or if commit history is incomplete), the script refuses to draw or record the
 * review sheet (0 edits) and reports why. Otherwise, on Main, on a stale head, or on a host
 * without saved versions, the sheet is still drawn as a draft and the note says why it is
 * not tied. Nothing is issued, approved, merged or published.
 *
 * `compare-to-base` lists what each option changed against its base;
 * `compare-to-base-metrics` evaluates energy, quantities, cost and embodied carbon
 * across saved option branches. Showcase G-979 shows this sheet for the model as it stands.
 *
 * Run it: npm run example -- option-review-sheet --showcase
 */
import { branches, defineScript, documents, drafting, schedule, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const paper = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  // The host reads these literal values before the script runs.
  reads: {
    all: true,
    stageAt: { ids: ["sp-101", "sp-102", "sp-103", "sp-104"], at: ["West layout for review"] },
    savedVersionGuard: { version: "West layout for review" },
  },
  notes: { publicNote: "Drew live views on a draft review sheet and recorded the source revision at creation." },
  parameters: {
    number: { type: "text", label: "Sheet number", default: "G-983", maxLength: 20 },
  },
  run(ctx, { number }) {
    const review = this.reads?.stageAt;
    const version = review?.at[0];
    if (!review || version === undefined) throw new Error("Set the saved version and room ids in reads.stageAt.");
    const branch = branches.current(ctx);
    const revision = branch?.revision ?? ctx.model.revision;
    const guard = branches.savedVersionGuard(ctx);
    if (
      guard.status === "refused" &&
      (guard.reason === "intervening_edits" || guard.reason === "boundary_actor_mismatch" || guard.reason === "history_incomplete")
    ) {
      ctx.report("Option sheet refused", {
        sheet: number,
        branch: branch ? branch.name : "Main",
        revision,
        reason: guard.reason,
        message: guard.message,
        ...(guard.interveningRevisions ? { interveningRevisions: guard.interveningRevisions } : {}),
        ...(guard.interveningActorCount !== undefined ? { interveningActorCount: guard.interveningActorCount } : {}),
      });
      ctx.label(`Refused draft review sheet ${number}: ${guard.reason}`);
      return;
    }
    let tie: { readonly tied: true; readonly name: string; readonly versionId: string } | { readonly tied: false; readonly why: string };
    if (!branch) {
      tie = { tied: false, why: "This run reads Main, not an option branch." };
    } else {
      try {
        const saved = schedule.stageAt(ctx, { at: version });
        if (!saved.versionId) {
          tie = { tied: false, why: `Revision ${saved.revision} has no saved version. Save the option and redraw.` };
        } else if (saved.revision !== revision) {
          tie = { tied: false, why: `The branch is at revision ${revision}, but "${version}" was saved at revision ${saved.revision}. Save the option again and redraw.` };
        } else {
          tie = { tied: true, name: saved.name ?? saved.versionId, versionId: saved.versionId };
        }
      } catch (err) {
        tie = { tied: false, why: err instanceof Error ? err.message : String(err) };
      }
    }

    const level = ctx.model.levels().find(({ id, name }) => id === "L1" || name === "Level 1");
    if (!level) {
      ctx.report("Option sheet not drawn", "This model has no Level 1. Change the reviewed level and the room ids in the script.");
      return;
    }
    const label = branch ? branch.name : "Main";
    const prefix = `${number} r${revision}`;
    // The rooms are what is reviewed: their labels stay; tags, part marks and run labels are left off.
    const plan = documents.planView(ctx, {
      level: level.id, discipline: "architecture", name: `${prefix} ${level.name}`, scale: 48, crop: { from: at(-6, -5), to: at(62, 34) },
      hideDeviceMarks: true, showClearanceLabels: false, hideDrafting: ["callouts", "part_marks", "run_labels", "explicit_tags"],
    });
    const south = documents.elevationView(ctx, { discipline: "architecture", name: `${prefix} South`, referencingView: plan, markOnSourceOnly: true, from: at(-6, -8), to: at(62, -8), depth: ft(45), scale: 96, crop: { from: at(0, -1), to: at(68, 31) } });
    // A section drawing can project into a parallel elevation with its own fixed dimensions.
    // Leave those drawings on their source views. The review elevation shows the live model.
    const drawings = documents.underlays(ctx).filter((u) => u.hostKind === "view_plane").map((u) => u.id);
    if (drawings.length) documents.setView(ctx, south, { hideElements: drawings });
    const rooms = ctx.model.ofKind("space").filter(({ id, levelId }) => levelId === level.id && review.ids.includes(id));
    // Fitted to the reviewed rooms; a model without them shows all of itself.
    const model = documents.view3d(ctx, { name: `${prefix} 3D`, lookFrom: "south_east", projection: "orthographic", ...(rooms.length ? { fitElements: rooms.map(({ id }) => id) } : {}), showCropBox: false });
    documents.setView(ctx, model, { discipline: "architecture", visualStyle: "hidden_line" });
    // Only the reviewed rooms, by their numbers in this model. With none here, every room on the reviewed level.
    const numbers = rooms.flatMap(({ number }) => (number ? [number] : []));
    const areas = documents.schedule(ctx, {
      name: `${prefix} Areas`, classes: ["gen.space"], levels: [level.name], columns: ["number", "name", "level", "area"], sort: ["number"], totals: true,
      ...(numbers.length ? { filters: [{ path: "number", op: "in" as const, value: numbers }] } : {}),
    });

    const sheet = documents.sheet(ctx, { number, name: "DESIGN OPTION REVIEW (DRAFT)" });
    documents.place(ctx, sheet, plan, paper(240, 160));
    documents.place(ctx, sheet, south, paper(240, 455));
    documents.place(ctx, sheet, model, paper(640, 150), 96);
    documents.place(ctx, sheet, areas, paper(640, 300));
    drafting.note(ctx, {
      view: sheet, at: paper(470, 390), width: mm(300),
      text: tie.tied
        ? `DRAFT FOR OPTION REVIEW. Not issued or approved.\nLIVE VIEWS change with the branch. The revision below records only the source at creation.\nDrawn from ${label} at revision ${revision}, saved as "${tie.name}" (${tie.versionId}). Redraw on a new sheet after the next save.`
        : `DRAFT, NOT TIED TO A SAVED OPTION. Not issued or approved.\n${tie.why}\nLIVE VIEWS change with the model. Drawn from ${label} at revision ${revision}. Do not pass it on as an option review.`,
    });

    ctx.report("Option sheet", { sheet: number, branch: label, revision, ...(tie.tied ? { savedVersion: tie.versionId, savedName: tie.name } : { notTied: tie.why }) });
    ctx.report("Areas", documents.scheduleRows(ctx, areas).rows.map(({ display }) => display));
    ctx.label(tie.tied ? `Option ${label} on draft review sheet ${number}, tied to its saved version` : `Draft review sheet ${number}, not tied to a saved option`);
  },
});
