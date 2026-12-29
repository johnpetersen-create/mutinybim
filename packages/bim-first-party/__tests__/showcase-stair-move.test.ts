/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, sceneToSvg, validateModel } from "@permitzip/bim-kernel";
import { asStair, STAIR_KIND_ROW } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel } from "../src/seed";

it("moves the existing Showcase stair 100 mm south to the Level 2 opening on A-102", () => {
  // Observe the real add-on call. Drawing the stair directly at the final coordinates must fail this test.
  const move = jest.spyOn(STAIR_KIND_ROW.create!, "relocate");
  try {
    const model = createShowcaseDemoModel("showcase-stair-move");
    const call = move.mock.calls.find(([saved]) => saved.id === "stair-main");
    if (!call) throw new Error("Showcase never relocated stair-main");
    const [before, requested] = call;
    expect(before).toMatchObject({ start: { x: 9693, y: 4733 }, end: { x: 9693, y: 7533 } });
    const finalRun = { start: { x: 9693, y: 4633 }, end: { x: 9693, y: 7433 } };
    expect(requested).toMatchObject({ kind: "line", ...finalRun });
    const after = model.elements[before.id]!;
    expect(asStair(after)).toMatchObject({
      ...finalRun, levelId: "L1", widthMm: 914, risers: 22, form: "u_shape", turn: "left", arrivalSlabId: "slab-l2-main",
    });
    expect(after).toMatchObject({ ...before, ...finalRun });
    expect(validateModel(model)).toEqual([]);
    const sheet = buildSheetSceneFor(model, "sheet-a102", { projectName: "Showcase" });
    expect(sceneToSvg(sheet).replace(/\u00a0/g, " ")).toContain(drawingCaps("MOVED 100 mm SOUTH"));
  } finally {
    move.mockRestore();
  }
});
