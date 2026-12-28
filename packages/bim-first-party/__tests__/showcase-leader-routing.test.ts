/**
 * @jest-environment node
 *
 * Showcase S-537: note leaders routed automatically. Each routed leader keeps its target; the routes are straight,
 * bent around another note, re-routed after the duct moved, and one is reported unresolved without stopping printing.
 * The leader placed by hand is drawn as stored.
 */
import { annotationReferencePrintRefusal, buildSheetSceneFor, checkDetailView, documentIndex, executeCommand, leaderRoutes, resolveReference, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { LEADER_ROUTING_ITEMS as I, LEADER_ROUTING_SHEET, LEADER_ROUTING_VIEWS as V } from "../src/seed/showcase-leader-routing";

const m0 = createShowcaseDemoModel("showcase-s537");
const route = (m: ModelState, view: string, note: string) => leaderRoutes(m, view).find((r) => r.itemId === note);
const item = (m: ModelState, view: string, id: string) => (documentIndex(m).itemsByOwner.get(view) ?? []).find((i) => i.id === id);

describe("Showcase S-537", () => {
  it("routes straight, around a note, and after a move, each valid and on its target", () => {
    expect(m0.elements[LEADER_ROUTING_SHEET]).toMatchObject({ number: "S-537" });
    expect(route(m0, V.architectural, I.straightNote)).toMatchObject({ status: "valid", bends: 0, target: "ok" });
    expect(route(m0, V.architectural, I.aroundNote)).toMatchObject({ status: "valid", target: "ok" });
    expect(route(m0, V.architectural, I.aroundNote)?.bends).toBeGreaterThan(0);
    for (const note of [I.ductNote, I.pipeNote]) expect(route(m0, V.mechanical, note)).toMatchObject({ status: "valid", target: "ok" });
    // The duct was raised after its note was drawn: the arrow ends on the duct where it is now.
    expect(item(m0, V.mechanical, I.ductNote)?.note?.leader?.to).toEqual({ x: 1200, y: 0 });
    const view = m0.elements[V.mechanical];
    if (view?.kind !== "view") throw new Error("no view");
    expect(resolveReference(m0, view, { elementId: I.duct, anchor: "end" })).toMatchObject({ state: "ok", at: { x: 1200, y: 300 } });
    // The routed path ends where the reference resolves, not at the stored point (300 mm lower is 12.5 paper mm at 1:24).
    const tip = route(m0, V.mechanical, I.ductNote)?.tip;
    const last = route(m0, V.mechanical, I.ductNote)?.path.at(-1);
    expect(last).toEqual(tip);
  });

  it("never keeps a route that runs along another leader to the same point", () => {
    const before = route(m0, V.architectural, I.straightNote);
    const path = before?.path ?? [];
    const [start, tip] = [path[0], path.at(-1)];
    if (!before || before.bends !== 0 || before.status !== "valid" || !start || !tip) throw new Error("expected the clear straight route");
    // Paper to view: 1:24, and paper y runs down when the start (above the head in the view) has the smaller y.
    const flip = start.y < tip.y ? -1 : 1;
    const along = Math.hypot(start.x - tip.x, start.y - tip.y);
    const k = ((along + 4) / along) * 24;
    const elbow = { x: 300 + (start.x - tip.x) * k, y: 1200 + flip * (start.y - tip.y) * k };
    // A note placed by hand whose leader comes in 4 paper mm past the straight route's start and runs down the whole of
    // it to the same point. (View coordinates at 1:24 put it within a hair of the route, never exactly on it: the
    // router's own tests hold the exact cases.)
    const out = executeCommand(m0, {
      type: "create_text_note", itemId: "note-s537-along", ownerId: V.architectural, at: { x: 1900, y: 1300 }, width: 24, textSize: 2.381,
      paragraphs: [{ runs: [{ text: "ALONG" }] }], leaders: [{ to: { x: 300, y: 1200 }, elbow }],
    });
    if (!out.ok) throw new Error(out.error.message);
    const after = route(out.model, V.architectural, I.straightNote);
    // The straight route lies on the other leader for its whole length: it is no longer drawn as a clear route.
    expect(after).toMatchObject({ target: "ok" });
    expect(after?.status === "valid" && after.bends === 0).toBe(false);
    // Whatever is drawn says what it touches: it is clear of that leader, or reports it.
    if (after?.status === "valid") expect(after.path).not.toEqual(before.path);
  });

  it("leaves the leader placed by hand as stored", () => {
    const manual = item(m0, V.architectural, I.manualNote)?.note?.leader;
    expect(manual?.route).toBeUndefined();
    expect(manual?.elbow).toEqual({ x: 380, y: 270 });
    expect(route(m0, V.architectural, I.manualNote)).toBeUndefined();
  });

  it("reports the footing route unresolved, and the sheet still prints", () => {
    expect(route(m0, V.structural, I.unresolvedNote)).toMatchObject({ status: "unresolved", target: "ok" });
    expect(route(m0, V.structural, I.unresolvedNote)?.issues.map((i) => i.kind)).toContain("crosses_dimension");
    expect(checkDetailView(m0, V.structural).unresolvedLeaderRoutes).toEqual([I.unresolvedNote]);
    const scene = buildSheetSceneFor(m0, LEADER_ROUTING_SHEET, { projectName: "Sample" });
    expect(annotationReferencePrintRefusal(scene.annotationRefProblems)).toBeNull();
  });

  it("re-routes when the dimension is removed", () => {
    const out = executeCommand(m0, { type: "delete_drawing_item", itemId: I.heightDim });
    if (!out.ok) throw new Error(out.error.message);
    expect(route(out.model, V.structural, I.unresolvedNote)).toMatchObject({ status: "valid", target: "ok" });
  });
});
