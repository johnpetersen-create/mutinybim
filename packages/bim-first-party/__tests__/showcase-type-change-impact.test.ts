/**
 * @jest-environment node
 *
 * Sheet E-102: every placed F3 linear pendant a change to its type's input
 * power would reach, read at seed time by the same kernel read a script runs
 * through parts.typeChangeImpact. Nothing is saved.
 */
import { layoutNote } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { TYPE_CHANGE_IMPACT_NOTE, TYPE_CHANGE_IMPACT_TYPE, showcaseTypeChangeImpact, showcaseTypeChangeImpactNote } from "../src/seed/showcase-type-change-impact";

const model = createShowcaseDemoModel();

const pendants = () =>
  Object.values(model.elements) // full-scan-ok: test fixture
    .filter((e) => e.kind === "part" && e.typeId === TYPE_CHANGE_IMPACT_TYPE)
    .map((e) => (e.kind === "part" ? e.mark : null))
    .sort();

describe("Showcase E-102: what a shared type change reaches", () => {
  it("lists every placed F3 pendant with its input power and power connector before and after", () => {
    const impact = showcaseTypeChangeImpact(model);
    const marks = pendants();
    expect(marks).toEqual(["F3-1", "F3-2", "F3-3", "F3-4", "F3-5", "F3-6", "F3-7"]);
    expect(impact.instanceCount).toBe(marks.length);
    expect(impact.changed.map((p) => p.mark).sort()).toEqual(marks);
    expect(impact.unchanged).toEqual([]);
    for (const p of impact.changed) {
      expect(p.changes).toEqual([
        { name: "watts", label: "Input power", kind: "power_real", unit: "W", before: 36, after: 40 },
        { name: "connector:power.flow", label: "Power flow", kind: "power_apparent", unit: "VA", before: 36, after: 40 },
      ]);
    }
    // A read, not an edit: the type still has its 36 W.
    const type = model.elements[TYPE_CHANGE_IMPACT_TYPE];
    if (type?.kind !== "part_type") throw new Error("missing the F3 pendant type");
    expect(type.definition.typeValues.watts ?? type.definition.typeParams.find((p) => p.name === "watts")?.default).toBe(36);
  });

  it("prints the read on E-102 and follows the model", () => {
    const item = model.elements[TYPE_CHANGE_IMPACT_NOTE];
    if (item?.kind !== "drawing_item") throw new Error("missing the E-102 type change note");
    expect(item.ownerId).toBe("sheet-e102");
    const text = JSON.stringify(item.note?.paragraphs);
    expect(text).toContain("would reach 7 of 7 placed pendants");
    expect(text).toContain("Level 2: F3-1, F3-2, F3-3, F3-4");
    expect(text).toContain("Input power 36 to 40 W, Power flow 36 to 40 VA");
    expect(text).toContain('F3 mounts as \\"suspended\\"');
    // It ends above the track light's note under it.
    const below = model.elements["gallery-note"];
    if (below?.kind !== "drawing_item" || !item.note) throw new Error("missing the E-102 notes");
    const { height } = layoutNote(item.note.paragraphs, { width: item.note.box.width, height: null, size: item.textSize ?? 2.8 });
    expect(item.points[0]!.y + height).toBeLessThanOrEqual(below.points[0]!.y);
    // Give F3-1 its own input power: the type change no longer reaches it.
    const part = model.elements["lt-201"];
    if (part?.kind !== "part") throw new Error("missing F3-1");
    const own = { ...model, elements: { ...model.elements, "lt-201": { ...part, values: { ...part.values, watts: 50 } } } };
    const moved = showcaseTypeChangeImpactNote(own);
    if (moved.type !== "create_text_note") throw new Error("expected a text note");
    const movedText = JSON.stringify(moved.paragraphs);
    expect(movedText).toContain("would reach 6 of 7 placed pendants");
    expect(movedText).toContain("1 would read the same");
  });
});
