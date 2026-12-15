/**
 * Delete and undo with a different group and phase active.
 *
 * Use a disposable Showcase. Run "prepare-defaults" to give the isolated
 * wall on E-001 implicit General / New construction membership while making
 * Undo exercise / Existing active. Optional named control: "prepare-authored"
 * puts the wall in Review target / Site E&SC 2 under the same active context.
 *
 * Preview and approve the preparation separately. In E-001's Undo exercise
 * wall view, delete the wall and Undo your own delete without switching the
 * active context. Run "inspect" again to check the restored membership.
 * "delete" also previews the deletion from a disposable copy. Like any saved
 * edit, only its author can undo it; the editor cannot undo an agent's save.
 *
 * Read-only start: npm run example -- undo-delete-keeps-phase --showcase
 */
import { defineScript } from "@permitzip/bim-script";

const wall = "group-review-already";
const authoredGroup = "bulk-review-target";
const authoredPhase = "phase-esc-2";
const activeGroup = "showcase-undo-exercise";
const activePhase = "phase-existing";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  notes: { publicNote: "Exercise deleting and restoring synthetic Showcase wall under a different active group and phase." },
  parameters: {
    step: {
      type: "choice", label: "Undo exercise step", default: "inspect",
      choices: [
        { value: "inspect", label: "Read the saved membership" },
        { value: "prepare-defaults", label: "Prepare the implicit General / New construction case" },
        { value: "prepare-authored", label: "Prepare the named Review target / Site E&SC 2 case" },
        { value: "delete", label: "Preview deleting the wall" },
      ],
    },
  },
  run(ctx, { step }) {
    if (ctx.model.find("sheet-e001")?.kind !== "sheet") {
      if (step !== "inspect") throw new Error("Use a disposable copy of the Showcase model.");
      ctx.report("Exercise needs Showcase", "Open a disposable Showcase copy and start with sheet E-001.");
      return;
    }
    const target = () => {
      const el = ctx.model.find(wall);
      return el?.kind === "wall" ? el : undefined;
    };
    const settings = () => {
      const record = ctx.model.find("organization-settings");
      return record?.kind === "organization" && record.entry.type === "settings" ? record.entry : undefined;
    };
    if (step === "prepare-authored" || step === "prepare-defaults") {
      if (!target()) throw new Error("The Showcase undo exercise wall is not present.");
      ctx.edit({ type: "assign_elements_to_group", ids: [wall], groupId: step === "prepare-authored" ? authoredGroup : "grp-general" });
      ctx.edit({ type: "set_element_phases", ids: [wall], phaseCreated: step === "prepare-authored" ? authoredPhase : "phase-new", phaseDemolished: null });
      if (!ctx.model.find(activeGroup)) ctx.edit({ type: "create_group", groupId: activeGroup, name: "Undo exercise" });
      ctx.edit({ type: "set_active_group", groupId: activeGroup });
      ctx.edit({ type: "set_active_phase", phaseId: activePhase });
      ctx.label("Prepare the Showcase delete-and-undo exercise");
    } else if (step === "delete") {
      if (!target()) throw new Error("The Showcase undo exercise wall is not present.");
      const active = settings();
      if (active?.activeGroupId !== activeGroup || active.activePhaseId !== activePhase) throw new Error("Save one of the prepare steps first.");
      ctx.edit({ type: "delete_elements", ids: [wall], policy: "refuse" });
      ctx.label("Delete the isolated Showcase exercise wall");
    } else if (step !== "inspect") {
      throw new Error("Choose inspect, prepare-authored, prepare-defaults, or delete.");
    }
    const el = target();
    const active = settings();
    ctx.report("Undo exercise wall membership", {
      revision: ctx.model.revision,
      present: el !== undefined,
      storedGroup: el?.groupId ?? null,
      storedPhase: el?.phaseCreated ?? null,
      effectiveGroup: el ? el.groupId ?? "grp-general" : null,
      effectivePhase: el ? el.phaseCreated ?? "phase-new" : null,
      activeGroup: active?.activeGroupId ?? "grp-general",
      activePhase: active?.activePhaseId ?? "phase-new",
    });
  },
});
