/** @jest-environment node */
import { commandSchema, evaluateDiagram, executeCommand, unitSystemOf, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

const metric = (model: ModelState): ModelState => {
  const r = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};
/** What a live diagram prints, as every caller reads it: for the model's own units. */
const texts = (model: ModelState, viewId: string): string[] => {
  const ev = evaluateDiagram(model.elements, model.elements[viewId] as ViewElement, unitSystemOf(model));
  if (!ev) throw new Error(`${viewId} is not a live diagram`);
  return ev.texts.map((t) => t.text);
};
/** A printed nominal pipe size in inches (`3"`, `1-1/2"`, `4" SAN`), not a slope (`1/8"/FT`). */
const INCH_SIZE = /(^|\s|\()\d+(?:[-\s]\d+\/\d+|\/\d+)?"(?!\/)/;

describe("live diagrams print in the model's units", () => {
  const imperial = createShowcaseDemoModel("metric-diagram-units");
  const si = metric(imperial);

  it("the DWV riser names DN sizes on a metric model and keeps the same IPC capacities", () => {
    // Turn the riser's IPC capacity annotations on (`10 / 42 DFU`), then draw it in both unit systems.
    const view = imperial.elements["view-plumb-riser-dwv"] as ViewElement;
    const def = view.props?.diagram;
    if (!def) throw new Error("the DWV riser is not a live diagram");
    const on = executeCommand(imperial, commandSchema.parse({ type: "set_view_properties", viewId: view.id, props: { diagram: { kind: def.kind, hints: { ...(def.hints ?? {}), showCapacity: true } } } }));
    if (!on.ok) throw new Error(on.error.message);
    const before = texts(on.model, "view-plumb-riser-dwv");
    const after = texts(metric(on.model), "view-plumb-riser-dwv");
    expect(before.some((t) => INCH_SIZE.test(t))).toBe(true);
    expect(after.filter((t) => INCH_SIZE.test(t))).toEqual([]);
    expect(after.some((t) => /\bDN\d+\b/.test(t))).toBe(true);
    // The capacity is read from the edges' numbers, so naming the size in DN changes none of them.
    const capacities = (lines: readonly string[]) => lines.flatMap((t) => t.match(/\d[\d,.]* \/ [\d,]+ DFU/g) ?? []);
    expect(capacities(before).length).toBeGreaterThan(0);
    expect(capacities(after)).toEqual(capacities(before));
  });

  it("the water riser and the plumbing isometric name DN sizes and print lengths in metres", () => {
    for (const viewId of ["view-plumb-riser-water", "view-plumb-iso"]) {
      const after = texts(si, viewId);
      expect(after.filter((t) => INCH_SIZE.test(t))).toEqual([]);
      expect(after.filter((t) => /\b\d+ LF\b/.test(t))).toEqual([]);
      expect(after.some((t) => /\bDN\d+\b/.test(t))).toBe(true);
    }
  });

  it("the air schematic prints duct sizes in millimetres on a metric model", () => {
    const before = texts(imperial, "view-diag-air");
    const after = texts(si, "view-diag-air");
    expect(before.some((t) => /\d+"(?:x\d+"|Ø)/.test(t))).toBe(true);
    expect(after.filter((t) => /\d+"(?:x\d+"|Ø)/.test(t))).toEqual([]);
    expect(after.some((t) => /\b\d{2,4}(?:x\d{2,4}|Ø)/.test(t))).toBe(true);
  });
});
