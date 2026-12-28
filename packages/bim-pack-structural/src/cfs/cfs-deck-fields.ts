import type { FieldProvider } from "@permitzip/bim-kernel";
import { cfsDeckOf, NOT_SHARED, type CfsDeckRead } from "./cfs-deck-from-model";
import { CFS_FLOOR_CLASS, CFS_ROOF_CLASS } from "./cfs-deck-settings";

/**
 * What the Inspector and schedules read of a steel floor or roof framing set. Each is worked out, so none can be typed:
 * the framing follows its floor or roof, and the settings are written with the steel floor and roof functions.
 */
type Field = NonNullable<FieldProvider["fields"]>[number];

const FROM = "Worked out from the floor or roof, its supports and the stated settings. Change those with structural.steelFloor or structural.steelRoof.";
const ENGINEERING: Readonly<Record<CfsDeckRead["engineering"], string>> = {
  none: "No loads stated: nothing is checked", open: "Checks still open", over: "A member or connection is over its strength", complete: "Every check worked out or settled elsewhere",
};
const CHOICE: Readonly<Record<CfsDeckRead["choice"], string>> = { none: "Not accepted", current: "Accepted for these inputs", stale: "Accepted for other inputs: check it again" };

const row = (path: string, label: string, read: (r: CfsDeckRead) => string | null): Field => ({
  path, label, classes: [CFS_FLOOR_CLASS, CFS_ROOF_CLASS], valueType: "text", writer: { kind: "none", reason: FROM }, group: "Steel framing",
  read: (el, ctx) => { const r = cfsDeckOf(ctx.elements, el, ctx.unitSystem); return r ? read(r) : null; },
});

export const CFS_DECK_FIELD_PROVIDER: FieldProvider = {
  id: "struct.cfs_deck",
  fields: [
    row("steel_framed_host", "Frames", (r) => (r.hostId ? `${r.kind === "floor" ? "Floor" : "Roof"} ${r.hostId}` : "Nothing: no floor or roof is named")),
    row("steel_framing_section", "Section", (r) => r.settings.floor?.joist ?? r.settings.roof?.rafter ?? (r.trusses.length ? `Trusses ${[...new Set(r.trusses.map((t) => t.mark))].join(", ")}` : null)),
    row("steel_framing_pieces", "Pieces", (r) => String(r.members.length + r.trusses.length)),
    row("steel_framing_layout", "Layout", (r) => (r.complete ? "Complete" : "Not complete")),
    row("steel_framing_engineering", "Engineering", (r) => (r.settings.drawingOnly ? `Not shown: ${NOT_SHARED}` : ENGINEERING[r.engineering])),
    row("steel_framing_open", "Open items", (r) => { if (r.settings.drawingOnly) return null; const all = [...new Set([...r.findings.map((f) => f.message), ...r.unresolved])]; return all.length ? `${all.length}: ${all[0]}` : "None"; }),
    row("steel_framing_acceptance", "Acceptance", (r) => (r.settings.drawingOnly ? null : r.settings.trusses ? "The supplier's design, accepted outside this model" : CHOICE[r.choice])),
    row("steel_framing_saved", "Saved parts", (r) => (r.settings.trusses ? "The trusses are parts already" : !r.saved ? "None" : r.settings.drawingOnly ? "Not verified in this drawing copy" : r.stale ? "Missing or out of date: check the full model" : "Up to date")),
  ],
};
