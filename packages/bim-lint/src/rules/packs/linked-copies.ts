// SPDX-License-Identifier: Apache-2.0
import { linkedCopiesOf, linkedCopyDeltas, unitSystemOf, type LinkedCopyDeltaRow, type LinkedSurfaceSource } from "@permitzip/bim-kernel";
import { clip, feet } from "../format";
import type { RuleContext, RuleDef } from "../registry";

/**
 * Flags native elements converted or copied from a linked IFC model (`provenance.linkedCopy`)
 * when a newer revision of that linked model moves, rotates, changes the type/class of, or
 * removes the source IFC element. Shares the kernel's `linkedCopyDeltas` engine with scripts
 * and the editor so every surface reports the same deltas.
 */

const TRACKED_KINDS = ["part", "wall", "slab", "opening", "room", "column", "beam", "component"] as const;

function deltaMap(ctx: RuleContext): ReadonlyMap<string, LinkedCopyDeltaRow> {
  return ctx.once("linked-copy-delta:map", () => {
    const sources: readonly LinkedSurfaceSource[] = ctx.linked.map((m) => ({
      modelId: m.modelId,
      ...(m.linkId ? { linkId: m.linkId } : {}),
      label: m.label,
      ...(m.partlyRead ? { partlyRead: m.partlyRead } : {}),
      elements: m.elements,
    }));
    const report = linkedCopyDeltas(ctx.model.elements, sources, { units: unitSystemOf(ctx.model) });
    const byId = new Map<string, LinkedCopyDeltaRow>();
    for (const row of report.rows) {
      if (row.status !== "current") byId.set(row.elementId, row);
    }
    return byId;
  });
}

export const linkedCopyRules: readonly RuleDef[] = [
  {
    id: "linked-copy-delta",
    version: 1,
    pack: "coordination",
    severity: "warning",
    title: "Converted linked IFC element out of sync with linked model revision",
    scope: "element",
    kinds: [...TRACKED_KINDS],
    reads: ["level"],
    available: (a) => {
      if (a.linked.length === 0) return "No linked IFC model is loaded";
      if (linkedCopiesOf(a.model.elements).length === 0) return "No elements carry linked IFC provenance";
      return null;
    },
    run: (ctx, el) => {
      const row = deltaMap(ctx).get(el.id);
      if (!row) return;
      const box = ctx.body(el.id)?.box;
      const at = box
        ? { level: ctx.levelNameOf(el), x_ft: feet((box.min.x + box.max.x) / 2), y_ft: feet((box.min.y + box.max.y) / 2), z_ft: feet((box.min.z + box.max.z) / 2), hasPoint: true }
        : el.kind === "part"
          ? { level: ctx.levelNameOf(el), x_ft: feet(el.position.x), y_ft: feet(el.position.y), z_ft: feet(el.offsetMm), hasPoint: true }
          : { level: ctx.levelNameOf(el), x_ft: 0, y_ft: 0, z_ft: 0 };
      const linkedRef = row.sourceElement
        ? [{ modelId: row.linkId, globalId: row.globalId, name: row.currentName ?? row.globalId, ifcClass: row.currentIfcClass ?? row.sourceElement.ifcClass }]
        : undefined;
      const subject = `linked-copy:${row.linkId}:${row.globalId}@${row.currentVersion}:${row.currentFingerprint ?? "deleted"}`;
      const hint =
        row.status === "deleted"
          ? "Review whether to delete this converted element or keep it via ifc.syncLinkedParts(ctx, { action: \"keep\" })."
          : row.status === "type_changed"
            ? "Review the updated linked IFC type and re-sync or keep your native part via ifc.syncLinkedParts."
            : "Update this converted element to match the revised linked IFC position/rotation or acknowledge it via ifc.syncLinkedParts.";
      ctx.emit({
        rule: "linked-copy-delta",
        severity: "warning",
        elementIds: [el.id],
        ...(linkedRef ? { linked: linkedRef } : {}),
        subject,
        at,
        message: clip(row.words),
        fix: { tool: "bim_run_script", hint },
      });
    },
  },
];
