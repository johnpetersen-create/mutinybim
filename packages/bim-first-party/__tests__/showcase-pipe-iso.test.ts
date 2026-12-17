/**
 * @jest-environment node
 *
 * P-108 (#1279): the Showcase's coordination iso is fitted to the cold-water
 * service pipes, its camera aims at the fitted box, and the print keeps the
 * pipes while the rest of the floor plate stays out.
 */
import { boxAabb, buildViewScene, elementsAabb, type ViewElement } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { PIPE_ISO_SHEET, PIPE_ISO_VIEW, pipeIsoElements } from "../src/seed/showcase-pipe-iso";

describe("Showcase P-108 pipe iso", () => {
  const model = createShowcaseDemoModel("showcase-p108");
  const view = model.elements[PIPE_ISO_VIEW] as ViewElement;

  it("fits the view to the service pipes and aims at the box", () => {
    const pipes = pipeIsoElements(model);
    expect(pipes.length).toBeGreaterThanOrEqual(3);
    const box = boxAabb(view.props!.cropBox3d!);
    const fitted = elementsAabb(model, pipes)!;
    expect(fitted.min.x).toBeGreaterThanOrEqual(box.min.x - 1);
    expect(fitted.max.x).toBeLessThanOrEqual(box.max.x + 1);
    expect(fitted.min.y).toBeGreaterThanOrEqual(box.min.y - 1);
    expect(fitted.max.y).toBeLessThanOrEqual(box.max.y + 1);
    expect(fitted.min.z).toBeGreaterThanOrEqual(box.min.z - 1);
    expect(fitted.max.z).toBeLessThanOrEqual(box.max.z + 1);
    // Far smaller than the campus: the floor plate stays out.
    expect(box.max.x - box.min.x).toBeLessThan(20_000);
    expect(view.props!.camera3d!.target).toEqual(view.props!.cropBox3d!.center);
    expect(view.props!.camera3d!.eye.x).toBeGreaterThan(view.props!.camera3d!.target.x);
    expect(Object.values(model.elements).some((e) => e.kind === "viewport" && !e.deleted && e.sheetId === PIPE_ISO_SHEET && e.viewId === PIPE_ISO_VIEW)).toBe(true);
  });

  it("prints the pipes in ink and the building around them", () => {
    const { scene } = buildViewScene(model, PIPE_ISO_VIEW);
    const lines = scene.primitives.filter((p) => p.kind === "line");
    expect(lines.length).toBeGreaterThan(50);
    expect(lines.some((p) => p.kind === "line" && p.tone !== "halftone")).toBe(true);
  });
});
