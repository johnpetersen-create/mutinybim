/**
 * @jest-environment node
 *
 * Showcase S-602: conceptual steel stopped short of its supports reports no
 * bearing length and no connectivity finding, and pulling one end back does.
 * So does moving a clip off the beam it holds, or a girt off its column.
 */
import { sheetProof } from "@permitzip/bim-kernel";
import type { BimElement } from "@permitzip/bim-kernel/types";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { SHOWCASE_STEEL_BAY_IDS } from "../src/seed/showcase-steel-connectivity";

const model = createShowcaseDemoModel("showcase-steel");
const bay = new Set<string>(Object.values(SHOWCASE_STEEL_BAY_IDS).flat());

function structure(m: typeof model, onlyRules?: readonly string[]) {
  return withModelStatePacks(m, () => {
    const engine = new LintEngine();
    engine.build(m, []);
    return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, ...(onlyRules ? { onlyRules } : {}) }).filter((f) => f.rule.startsWith("struct.") && f.elementIds.some((id) => bay.has(id)));
  });
}

describe("Showcase S-602: steel analytical connectivity", () => {
  it("reports nothing on the conceptual steel bay", () => {
    expect(model.elements["sheet-s602-steel-connectivity"]).toMatchObject({ kind: "sheet", number: "S-602" });
    expect(sheetProof(model, "sheet-s602-steel-connectivity", { projectName: "Showcase" }).findings).toEqual([]);
    expect(structure(model).map((f) => f.message)).toEqual([]);
  });

  it("reports the filler once its end is pulled back from the girder", () => {
    const filler = model.elements[SHOWCASE_STEEL_BAY_IDS.filler];
    if (filler?.kind !== "beam" || filler.placement?.kind !== "line") throw new Error("The filler beam is missing");
    const end = { x: filler.end.x, y: filler.end.y - 203 };
    const moved = { ...model, elements: { ...model.elements, [filler.id]: { ...filler, end, placement: { ...filler.placement, end } } } };
    expect(structure(moved).map((f) => `${f.rule}: ${f.message}`)).toEqual(["struct.steel_connectivity: SB-1's end stops 9\" from the face of SG-2: its centerline connects to nothing"]);
  });

  it("reports the clipped beam once a clip is off the beam or gone, and the girt once it is off its column", () => {
    const edit = (id: string, change: (el: BimElement) => BimElement | null) => {
      const el = model.elements[id];
      if (!el) throw new Error(`${id} is missing`);
      const { [id]: _, ...rest } = model.elements;
      const next = change(el);
      return structure({ ...model, elements: next ? { ...rest, [id]: next } : rest }, ["struct.steel_connectivity", "struct.beam_end_unsupported"]).map((f) => `${f.rule}: ${f.message}`);
    };
    const GAP = ["struct.steel_connectivity: SB-3's start stops 4\" from the face of SG-1: its centerline connects to nothing"];
    const clip = SHOWCASE_STEEL_BAY_IDS.clips[0];
    expect(edit(clip, () => null)).toEqual(GAP);
    // 2 mm off the beam's side.
    expect(edit(clip, (el) => (el.kind === "part" ? { ...el, position: { ...el.position, x: el.position.x + 2 } } : null))).toEqual(GAP);
    const away = edit(SHOWCASE_STEEL_BAY_IDS.girt, (el) => {
      if (el.kind !== "beam" || el.placement?.kind !== "line") return null;
      const start = { ...el.start, x: el.start.x - 60 }, end = { ...el.end, x: el.end.x - 60 };
      return { ...el, start, end, placement: { ...el.placement, start, end } };
    });
    expect(away).toEqual(["start", "end"].map((end) => expect.stringMatching(new RegExp(`struct.steel_connectivity: GT-1's ${end} passes .* beside SC-${end === "start" ? 1 : 3}: its centerline connects to nothing`))));
  });
});
