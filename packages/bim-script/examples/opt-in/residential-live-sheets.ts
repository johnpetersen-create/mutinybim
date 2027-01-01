// SPDX-License-Identifier: Apache-2.0
// On a model with the Residential add-on, add RES-101 once, then inspect
// its live calculation blocks and proof after each design change.
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const cottage = () => ctx.model.ofKind("sheet").find((s) => !s.deleted && s.number === "RES-101");
    const added = !cottage();
    if (added) {
      const level = ctx.model.levels()[0];
      if (!level) throw new Error("Add a level for the residential Showcase.");
      ctx.note({ publicNote: "Add the RES-101 cottage, deck and live takeoff and screening blocks." });
      const { commands } = ctx.read<{ commands: Parameters<typeof ctx.edit>[0][] }>(
        "residential.showcase_commands", { levelId: level.id },
      );
      for (const command of commands) ctx.edit(command);
    }

    const sheet = cottage();
    if (!sheet) throw new Error("The residential Showcase did not create RES-101.");
    const items = ctx.model.ofKind("drawing_item").filter((item) =>
      !item.deleted && item.ownerId === sheet.id && item.shape === "field_block");
    const blocks = ["residential.takeoff_sheet", "residential.screening_sheet"].map((template) => {
      const block = items.find((item) => item.block?.calc?.template === template);
      if (!block) throw new Error(`Place the live ${template} calculation on RES-101.`);
      return { id: block.id, template };
    });
    const takeoff = ctx.read<{
      format: string;
      rows: { scopeKind: string }[];
      structuralHandoff: { ownedSets: { id: string }[]; lines: object[]; missing: object[] };
    }>("residential.master_takeoff", {});
    const audit = ctx.read<{
      format: string; fingerprintStatus: string; complete: boolean;
      totalUaProposed: number; totalUaReference: number; uaUnit: string; provisionSetId: string;
    }>("residential.energy_ua_audit", {});
    if (takeoff.format !== "residential.master-takeoff/v1" || audit.format !== "residential.energy-ua-audit/v1") {
      throw new Error("Check the Residential add-on version for the takeoff and energy audit reads.");
    }
    const wood = takeoff.structuralHandoff;
    ctx.report("RES-101 live sheets", {
      sheetId: sheet.id, added, blocks,
      residential: ["demo", "tie_in", "new"].map((scope) => ({
        scope, lines: takeoff.rows.filter((row) => row.scopeKind === scope).length,
      })),
      structural: { sets: wood.ownedSets.length, lines: wood.lines.length, missing: wood.missing.length },
      energy: {
        provisionSetId: audit.provisionSetId, complete: audit.complete,
        proposed: audit.totalUaProposed, reference: audit.totalUaReference, unit: audit.uaUnit,
        fingerprint: audit.fingerprintStatus,
      },
      proof: documents.proofSheet(ctx, sheet.id).counts,
    });
  },
});
