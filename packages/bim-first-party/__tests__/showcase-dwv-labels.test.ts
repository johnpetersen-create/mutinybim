/** @jest-environment node */
import { buildSheetSceneFor, buildViewScene, clipSegment, evaluateDiagram, executeCommand, modelToPaper, partPlanOutline, planAutoPartMarks, sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

it("prints P-102 room, fixture and stack labels once without collisions and keeps potable water off the DWV plans", () => {
  const model = createShowcaseDemoModel("showcase-dwv-labels");
  const labels = (viewId: string) => buildViewScene(model, viewId).scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
  const view = model.elements["view-plumb-dwv-l1"];
  if (view?.kind !== "view") throw new Error("Missing DWV plan");
  const { scene: plan, frame: planFrame } = buildViewScene(model, view.id);
  const overall = plan.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
  // Neither an erased service code nor an invisible hit target can fix a collision.
  expect(overall.filter((text) => text === "SAN")).toHaveLength(2);
  const heater = plan.primitives.find((p) => p.kind === "text" && p.text === "WH-2");
  if (heater?.kind !== "text") throw new Error("Missing water heater mark");
  const hit = planAutoPartMarks(model, view, planFrame).find((m) => m.partId === "wh-2");
  expect(hit?.at.x).toBeCloseTo(heater.at.x);
  expect(hit?.at.y).toBeCloseTo(heater.at.y - heater.size * 0.35);
  for (const text of ["RESTROOM", "102", "RECEPTION & BREAK", "103", "WC-2", "KS-1", '3" PVC SAN UP/DN', '4" cast iron ST UP/DN']) {
    expect(overall.filter((s) => s === text)).toEqual([text]);
  }
  for (const plan of [overall, labels("view-plumb-dwv-enlarged")]) {
    expect(plan).not.toContain('4" Ductile iron pipe (DIP)');
    expect(plan).not.toContain("U-201");
  }
  expect(labels("view-plumb-dwv-l2").filter((s) => s === "U-201")).toHaveLength(1);
  const sheet = buildSheetSceneFor(model, "sheet-p102", { projectName: "Showcase" });
  const scales = sheet.primitives.flatMap((p) => p.kind === "text" && p.text === "SCALE: NONE" ? [p.at.y] : []);
  expect(scales).toHaveLength(2);
  // The riser and isometric captions must clear the half-inch sheet border.
  expect(Math.max(...scales)).toBeLessThan(sheet.paper.y - 12.7);
  // The label proof can miss a note printing across a live calculation table.
  const vent = sheet.textBlocks?.find((block) => block.itemId === "note-p102-venting-check");
  const sizing = sheet.primitives.find((p) => p.kind === "text" && p.noteId === "calc-sanitary-sizing" && p.text === "SANITARY DRAIN SIZING");
  if (!vent || sizing?.kind !== "text") throw new Error("missing P-102 venting note or sizing block");
  expect(vent.origin.x + vent.layout.width).toBeLessThan(sizing.at.x);
  // A text-only proof cannot detect a white mask erasing part of a fixture.
  const metric = executeCommand(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
  if (!metric.ok) throw new Error(metric.error.message);
  // Seen from the northeast a DN50 / 1 DFU backing used to erase 6.5 mm of a pipe.
  // Check the masks that actually print rather than inferring them from letter counts.
  const iso = metric.model.elements["view-plumb-iso"];
  if (iso?.kind !== "view" || !iso.props?.diagram) throw new Error("Missing DWV isometric");
  const diagram = iso.props.diagram;
  const drawing = evaluateDiagram(metric.model.elements, {
    id: iso.id, props: { ...iso.props, diagram: { ...diagram, hints: { ...diagram.hints, azimuth: "ne" } } },
  }, "metric");
  if (!drawing) throw new Error("Missing northeast isometric");
  const masks = drawing.items.filter((i) => i.shape === "region" && i.fill?.masking);
  const pipes = drawing.items.filter((i) => i.shape === "line" && i.lineStyle?.weight !== "thin");
  expect(pipes.length).toBeGreaterThan(0);
  expect(masks.length).toBeGreaterThan(0);
  expect(drawing.items.some((i) => i.note?.paragraphs.some((p) => p.runs.some((r) => r.text === "DN50")))).toBe(true);
  const covered = masks.filter((mask) => pipes.some((pipe) => {
    const [p, q] = pipe.points;
    const [min, , max] = mask.points;
    if (!p || !q || !min || !max) throw new Error("Missing pipe or mask geometry");
    const cut = clipSegment(p, q, min, max);
    return cut && Math.hypot(cut[0].x - cut[1].x, cut[0].y - cut[1].y) > 0.01;
  }));
  expect(covered).toEqual([]);
  for (const study of [model, metric.model]) {
    const { frame, scene } = buildViewScene(study, "view-plumb-dwv-enlarged");
    const tag = scene.tags.find((t) => t.elementId === "vent-l1-east-s2");
    if (!tag) throw new Error("Missing vent size");
    const label = scene.primitives.find((p) => p.kind === "text" && p.text === tag.text && p.at.x === tag.at.x && p.at.y === tag.at.y);
    if (label?.kind !== "text") throw new Error("Vent label did not print");
    expect(label.size).toBeGreaterThanOrEqual(1.8);
    const halfWidth = label.size * label.text.length * 0.36;
    const bounds = (id: string) => {
      const part = study.elements[id];
      if (part?.kind !== "part") throw new Error("Missing lavatory");
      const box = partPlanOutline(study, part, { scale: frame.scale, detail: "medium" }).bounds;
      if (!box) throw new Error("Missing lavatory outline");
      return box;
    };
    expect(label.at.x - halfWidth).toBeGreaterThan(modelToPaper(frame, bounds("lav-101").max).x);
    expect(label.at.x + halfWidth).toBeLessThan(modelToPaper(frame, bounds("lav-102").min).x);
    expect(scene.primitives.some((p) => p.kind === "text" && p.text === "SAN")).toBe(true);
  }
  // Even a tight overlap can let a room or pipe tag's white mask erase a fixture mark in the PDF.
  expect(sheetProof(model, "sheet-p102").findings.filter((f) => f.kind === "collision" || f.kind === "tight")).toEqual([]);
});
