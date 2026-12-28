// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase M-206, plan 3: a mechanical plan turned 30 degrees prints its room
 * names, sizes and marks upright and clear of each other.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, buildViewScene, modelToPaper, paperTextWidth, planAutoPartMarks, sheetProof, type Primitive } from "@permitzip/bim-kernel";
import { RISER_CAP_SHEET } from "../src/seed/showcase-duct-riser-cap";
import { TURNED_PLAN } from "../src/seed/showcase-turned-plan";

const m = createShowcaseDemoModel("showcase-turned-plan");
type Text = Extract<Primitive, { kind: "text" }>;

it("prints every word upright and clear of the others", () => {
  const words = buildViewScene(m, TURNED_PLAN).scene.primitives.filter((p): p is Text => p.kind === "text" && p.text.trim() !== "");
  for (const w of ["RECEPTION & BREAK", "103", "DESIGN STUDIO", "104", '16"x8"', "SD-1", "RG-3"]) expect(words.map((t) => t.text)).toContain(w);
  const ink = words.map((t) => {
    const w = paperTextWidth(t.text, t.size, t.bold === true);
    const x = t.anchor === "middle" ? t.at.x - w / 2 : t.anchor === "end" ? t.at.x - w : t.at.x;
    return { text: t.text, rotate: t.rotate, x0: x, x1: x + w, y0: t.at.y - t.size * 0.72, y1: t.at.y };
  });
  expect(ink.filter((t) => t.rotate)).toEqual([]);
  expect(ink.flatMap((a, i) => ink.slice(i + 1).filter((b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1).map((b) => `${a.text} | ${b.text}`))).toEqual([]);
});

it("prints the note placed on the plan", () => {
  expect(buildViewScene(m, TURNED_PLAN).scene.textBlocks?.map((b) => b.itemId)).toEqual(["note-m206-on-the-plan"]);
});

it("prints each diffuser's mark beside its symbol, not inside it", () => {
  const { frame } = buildViewScene(m, TURNED_PLAN);
  const view = m.elements[TURNED_PLAN];
  if (view?.kind !== "view") throw new Error("Missing the view");
  const marks = planAutoPartMarks(m, view, frame).filter((h) => h.text === "SD-1");
  expect(marks).toHaveLength(4);
  for (const mark of marks) {
    const part = m.elements[mark.partId];
    if (part?.kind !== "part") throw new Error("Missing the diffuser");
    const at = modelToPaper(frame, part.position);
    // A 24 in. symbol is 6.4 mm from its middle to each side at this scale.
    expect(Math.hypot(mark.at.x - at.x, mark.at.y - at.y)).toBeGreaterThan(6.4);
  }
});

it("is on M-206 with nothing overlapping", () => {
  expect(buildSheetSceneFor(m, RISER_CAP_SHEET, { projectName: "Showcase" }).primitives.some((p) => p.kind === "text" && p.text.includes("RECEPTION & BREAK"))).toBe(true);
  expect(sheetProof(m, RISER_CAP_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
});
