// SPDX-License-Identifier: Apache-2.0
import { partHosting, previewTypeChangeImpact, type Command, type ModelState, type TypeChangeImpact } from "@permitzip/bim-kernel";

/**
 * E-102: what raising the F3 linear pendant type's input power would reach, worked at seed time
 * with the same read a script runs through `parts.typeChangeImpact` (the type-change-impact
 * example). Nothing is saved: the note lists every placed pendant of the type and what each
 * would read differently.
 */
export const TYPE_CHANGE_IMPACT_TYPE = "builtin:linear-pendant-led@1";
export const TYPE_CHANGE_IMPACT_NOTE = "note-e102-type-change-impact";
export const TYPE_CHANGE_IMPACT_TRY = { watts: 40 } as const;

export function showcaseTypeChangeImpact(model: ModelState): TypeChangeImpact {
  return previewTypeChangeImpact(model, { typeId: TYPE_CHANGE_IMPACT_TYPE, values: TYPE_CHANGE_IMPACT_TRY }, "Showcase E-102");
}

/** The E-102 note: every figure is the read's output for the model it is given. */
export function showcaseTypeChangeImpactNote(model: ModelState): Command {
  const impact = showcaseTypeChangeImpact(model);
  const levelName = (id: string) => {
    const level = model.elements[id];
    return level?.kind === "level" ? level.name : id;
  };
  const byLevel = new Map<string, string[]>();
  for (const p of impact.changed) {
    const marks = byLevel.get(p.levelId) ?? [];
    marks.push(p.mark ?? p.partId);
    byLevel.set(p.levelId, marks);
  }
  const first = impact.changed[0];
  const reads = first ? first.changes.map((c) => `${c.label} ${String(c.before)} to ${String(c.after)}${c.unit ? ` ${c.unit}` : ""}`).join(", ") : "nothing";
  const type = model.elements[TYPE_CHANGE_IMPACT_TYPE];
  const mounts = type?.kind === "part_type" ? partHosting(type.id, type.definition)?.mode : undefined;
  // On the last line, not one of its own: the track light's note starts right below.
  const mounting = mounts ? ` F3 mounts as "${mounts}", so the ceiling check asks for no ceiling over it (native-ceiling-hosts).` : "";
  const where = [...byLevel].map(([level, marks]) => `${levelName(level)}: ${marks.join(", ")}`).join("; ");
  return {
    type: "create_text_note", itemId: TYPE_CHANGE_IMPACT_NOTE, ownerId: "sheet-e102", at: { x: 45, y: 40 }, width: 720, textSize: 2.8,
    paragraphs: [
      { runs: [{ bold: true, text: `TYPE CHANGE CHECK, F3 ${impact.typeName}  |  Snapshot at model creation. The type is unchanged.` }] },
      { runs: [{ text: `Raising the type's input power to ${TYPE_CHANGE_IMPACT_TRY.watts} W would reach ${impact.changed.length} of ${impact.instanceCount} placed pendants (${where}). Each would read ${reads}. ${impact.unchanged.length} would read the same.` }] },
      { runs: [{ text: `Check a shared type before editing it with parts.typeChangeImpact, as in the type-change-impact example.${mounting}` }] },
    ],
  };
}
