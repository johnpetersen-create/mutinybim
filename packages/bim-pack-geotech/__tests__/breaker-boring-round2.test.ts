/** @jest-environment node */
/** Second round of attacks on the boring and its section, aimed at the fixes. All data is made up. */
import { buildViewScene } from "@permitzip/bim-kernel";
import { modelFileText, parseModelFile } from "@permitzip/bim-cli";
import { withPackSet } from "@permitzip/bim-pack";
import { GEOTECH_COMMAND } from "../src";
import { LOG, M, SET, Site } from "./fixtures/site";

const section = (site: Site, cut: object, crop?: object) => {
  site.ok({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", ...(crop ? { crop } : {}), props: { scale: 100, section: cut } });
  const { scene } = withPackSet(SET, () => buildViewScene(site.model, "sec"));
  return scene.primitives.flatMap((p) => (p.kind === "text" ? [{ text: p.text, x: p.at.x, y: p.at.y, anchor: (p as { anchor?: string }).anchor }] : []));
};
const CUT = { start: { x: -10 * M, y: -2.5 * M }, end: { x: 10 * M, y: -2.5 * M }, depthMm: 8 * M, direction: 1 };

describe("sections", () => {
  it("a hole just past the end of the cut, itself not shown, must not hide one on the cut", () => {
    const crop = { min: { x: 0, y: 85 * M }, max: { x: 20 * M, y: 106 * M } };
    const texts = (past: boolean) => {
      const site = new Site();
      site.boring({ name: "B-2" }, { x: 9.7 * M, y: 2 * M }, "b2");
      if (past) site.boring({}, { x: 10.4 * M, y: 0 });
      return section(site, CUT, crop).map((t) => t.text);
    };
    expect(texts(false).join()).toMatch(/B-2/);
    expect(texts(true).join()).toMatch(/B-2/);
  });
  it("a hole that isn't drawn must not print its reason over the log of the hole in front of it", () => {
    const site = new Site();
    site.grade(100);
    site.boring({ layers: [{ top: 0, bottom: 1.7, description: "Made ground" }, { top: 1.7, bottom: 10, description: "Dense sand" }] });
    site.boring({ name: "B-2", collar: { elevation: 100, unit: "m", datum: "NGVD29" } }, { x: 0, y: 2 * M }, "b2");
    const t = section(site, CUT, { min: { x: 0, y: 85 * M }, max: { x: 20 * M, y: 106 * M } });
    // Text is 1.8 mm high, and a letter is at least 0.8 mm wide.
    const box = (l: (typeof t)[number]) => { const w = l.text.length * 0.8; return { x0: l.anchor === "middle" ? l.x - w / 2 : l.anchor === "end" ? l.x - w : l.x, w, y0: l.y - 1.8, y1: l.y }; };
    const over = t.flatMap((a, i) => t.slice(i + 1).filter((b) => { const [p, q] = [box(a), box(b)]; return p.x0 < q.x0 + q.w && q.x0 < p.x0 + p.w && p.y0 < q.y1 - 0.2 && q.y0 < p.y1 - 0.2; }).map((b) => `${a.text} / ${b.text}`));
    expect(over).toEqual([]);
  });
});

describe("held", () => {
  const slope = (site: Site, id: string, west: number, east: number) => site.ok({
    type: "civil.build_grading_surface", id, name: id, role: "proposed", linearUnit: "m", levelId: "L1", featureLineIds: [],
    spotPoints: ([[-20, west], [20, east]] as const).flatMap(([x, z]) => [-20, 20].map((y) => ({ xMm: x * M, yMm: y * M, elevationMm: z * M }))),
  });
  it("cover on sloping ground is read at the hole, and two slopes that cross agree only where they cross", () => {
    const site = new Site();
    slope(site, "g1", 90, 110);
    site.boring({}, { x: 4 * M, y: M });
    expect(site.read().contacts[0]!.coverMm).toBeCloseTo(5 * M, 6);
    slope(site, "g2", 110, 90);
    expect(site.read().contacts[0]).toMatchObject({ coverMm: null, modelZMm: 97 * M });
    site.boring({ name: "B-2" }, { x: 0, y: 0 }, "b2");
    expect(site.read("b2").contacts[0]!.coverMm).toBeCloseTo(3 * M, 6);
  });
  it("revise in other units, save, reopen, undo and redo give the same answers, and a boring's placing can't be undone from under its revision", () => {
    const site = new Site();
    site.grade(101);
    const placed = site.boring();
    const before = site.read();
    const revised = site.ok({ type: GEOTECH_COMMAND.reviseBoring, id: "b1", log: { ...LOG, collar: { elevation: 328.1, unit: "ftUS", datum: "project" }, depthUnit: "ft", water: [{ depth: 1.1, date: "2026-03-02", method: "x" }, { depth: null, date: "2026-03-02", method: "y" }] } });
    const after = site.read();
    expect(site.read("b1", parseModelFile(modelFileText(site.model), "s.mutiny.json"))).toEqual(after);
    site.refusal({ type: "undo", revision: placed });
    const undone = site.ok({ type: "undo", revision: revised });
    expect(site.read()).toEqual(before);
    site.ok({ type: "undo", revision: undone });
    expect(site.read()).toEqual(after);
  });
  it("cover is known on the very edge of the ground and not past it", () => {
    for (const [x, status] of [[20, "read"], [-20, "read"], [20.001, "not_read"]] as const) {
      const site = new Site();
      site.grade(101);
      site.boring({}, { x: x * M, y: 20 * M });
      expect(site.read().grade.status).toBe(status);
    }
  });
});
