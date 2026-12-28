/**
 * @jest-environment node
 *
 * Showcase S-538: notes composed across a view. The composed jamb, duct and slab views carry the composer's own moves;
 * the jamb kept as dropped carries none. Composing the Showcase again proposes nothing more, the note placed by hand is
 * where it was drawn, every routed tip still resolves, and the caged note is reported unresolved without blocking print.
 */
import { annotationReferencePrintRefusal, buildSheetSceneFor, composeViewAnnotations, leaderRoutes } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { COMPOSITION_CAGED_NOTE, COMPOSITION_MANUAL_NOTE, COMPOSITION_SHEET, COMPOSITION_VIEWS as V } from "../src/seed/showcase-composition";

const m0 = createShowcaseDemoModel("showcase-s538");

describe("Showcase S-538", () => {
  it("is on the sheet list and prints", () => {
    expect(m0.elements[COMPOSITION_SHEET]).toMatchObject({ number: "S-538" });
    expect(annotationReferencePrintRefusal(buildSheetSceneFor(m0, COMPOSITION_SHEET, { projectName: "Sample" }).annotationRefProblems)).toBeNull();
  });

  it("the composed views are already composed: composing again moves nothing", () => {
    for (const v of [V.architectural, V.mechanical, V.structural]) expect(composeViewAnnotations(m0, v).moves).toEqual([]);
  });

  it("the jamb as dropped would still be improved, and its composed twin reads clean", () => {
    const dropped = composeViewAnnotations(m0, V.dropped);
    expect(dropped.moves.length).toBeGreaterThan(0);
    expect(dropped.before.definiteConflicts).toBeGreaterThan(0);
    const composed = composeViewAnnotations(m0, V.architectural);
    expect(composed.status).toBe("composed");
    expect(composed.before.definiteConflicts).toBe(0);
    expect(composed.before.routes.unresolved).toBe(0);
  });

  it("leaves the note placed by hand where it was drawn", () => {
    const manual = m0.elements[COMPOSITION_MANUAL_NOTE];
    expect(manual?.kind === "drawing_item" ? manual.points[0] : null).toEqual({ x: 520, y: 1260 });
    expect(composeViewAnnotations(m0, V.architectural).notes.find((n) => n.itemId === COMPOSITION_MANUAL_NOTE)).toMatchObject({ outcome: "fixed" });
  });

  it("keeps every routed tip on its target", () => {
    for (const v of Object.values(V)) for (const r of leaderRoutes(m0, v)) expect(r.target).toBe("ok");
  });

  it("reports the caged note unresolved, and the sheet still prints", () => {
    const c = composeViewAnnotations(m0, V.structural);
    expect(c.status).toBe("unresolved");
    expect(c.notes.find((n) => n.itemId === COMPOSITION_CAGED_NOTE)).toMatchObject({ outcome: "unresolved" });
  });
});
