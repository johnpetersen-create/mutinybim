/** @jest-environment node */
import { buildViewScene, type ModelState } from "@permitzip/bim-kernel";
import { withPackSet } from "@permitzip/bim-pack";
import { holesOnSection } from "../src/section";
import { M, SET, Site } from "./fixtures/site";

/** Looks north from 2.5 m south of the hole, 8 m deep into the view. */
const VIEW = {
  type: "create_view", viewId: "sec", name: "Section", viewType: "section", crop: { min: { x: 0, y: 85 * M }, max: { x: 30 * M, y: 106 * M } },
  props: { scale: 100, section: { start: { x: -10 * M, y: -2.5 * M }, end: { x: 20 * M, y: -2.5 * M }, depthMm: 8 * M, direction: 1 } },
};

function draw(model: ModelState) {
  const { scene, frame } = withPackSet(SET, () => buildViewScene(model, "sec"));
  const texts = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
  /** Paper heights of level lines at the hole, as model elevations in metres. */
  const up = (paperY: number) => Math.round((95.5 * M + (frame.center.y - paperY) * 100) * 1000) / 1e6;
  const across = scene.primitives.flatMap((p) => (p.kind === "line" && Math.abs(p.a.y - p.b.y) < 1e-6 && Math.abs(p.b.x - p.a.x) < 12
    ? [{ z: up(p.a.y), mm: Math.round(Math.abs(p.b.x - p.a.x) * 100) / 100, dash: p.dash, x: (p.a.x + p.b.x) / 2 }] : []));
  return { texts, across, frame };
}

describe("a boring on a section", () => {
  it("draws the contact as a solid line at 97 m, before and after grade goes up a metre", () => {
    const site = new Site();
    site.boring();
    site.ok(VIEW);
    site.grade(100);
    const before = draw(site.model);
    site.grade(101);
    const after = draw(site.model);
    for (const { across, frame } of [before, after]) {
      const contact = across.find((l) => l.mm === 8);
      expect(contact).toMatchObject({ z: 97, dash: undefined });
      // 10 m along a 30 m cut, at 1:100.
      expect(contact?.x).toBeCloseTo(frame.center.x - 50, 6);
    }
    expect(before.texts).toEqual(expect.arrayContaining(["B-1 CONTACT 97.00 m, COVER 3.00 m", "PROPOSED GRADE 100.00 m"]));
    expect(after.texts).toEqual(expect.arrayContaining(["B-1 CONTACT 97.00 m, COVER 4.00 m", "PROPOSED GRADE 101.00 m"]));
  });

  it("prints how far the hole is from the section line, and leaves out one behind the viewer or beyond the view", () => {
    const site = new Site();
    site.boring();
    site.ok(VIEW);
    expect(draw(site.model).texts).toContain("OFFSET 2.50 m FROM SECTION LINE");
    site.boring({ name: "B-2" }, { x: 5 * M, y: -5 * M }, "behind");
    site.boring({ name: "B-3" }, { x: 5 * M, y: 7 * M }, "beyond");
    site.boring({ name: "B-4" }, { x: 5 * M, y: -2.5 * M }, "on");
    const { texts } = draw(site.model);
    expect(texts.filter((t) => /^B-\d$/.test(t)).sort()).toEqual(["B-1", "B-4"]);
    expect(texts).toContain("ON THE SECTION LINE");
  });

  it("prints every water reading with its date and method", () => {
    const site = new Site();
    site.boring({ water: [{ depth: 2.1, date: "2026-03-02", method: "Open hole" }, { depth: 4.6, date: "2026-03-03", method: "Standpipe" }, { depth: null, date: "2026-03-10", method: "Standpipe" }] });
    site.ok(VIEW);
    expect(draw(site.model).texts.filter((t) => /WATER/.test(t))).toEqual(["B-1 WATER 2.1 m DEEP, 2026-03-02, Open hole", "B-1 WATER 4.6 m DEEP, 2026-03-03, Standpipe", "NO WATER SEEN 2026-03-10, Standpipe"]);
  });

  it("draws a gap as a gap, with no contact line past the column", () => {
    const site = new Site();
    site.boring({ layers: [{ top: 0, bottom: 3, description: "Made ground" }, { top: 5, bottom: 10, description: "Dense sand" }] });
    site.ok(VIEW);
    const { texts, across } = draw(site.model);
    expect(texts).toContain("NOT LOGGED");
    expect(texts.some((t) => /CONTACT/.test(t))).toBe(false);
    expect(across.some((l) => l.mm === 8)).toBe(false);
  });

  it("draws no log for a boring in another datum, and prints why", () => {
    const site = new Site().datum("NAVD88", 95);
    site.boring({ collar: { elevation: 100, unit: "m", datum: "NGVD29" } });
    site.ok({ ...VIEW, crop: { min: { x: 0, y: -8 * M }, max: { x: 30 * M, y: 6 * M } } });
    const { texts, across, frame } = draw(site.model);
    expect(texts).toContain("B-1 NOT DRAWN");
    expect(texts.join(" ")).toMatch(/NGVD29.*NAVD88.*no conversion/);
    expect(texts.some((t) => /CONTACT|COLLAR/.test(t))).toBe(false);
    expect(across.filter((l) => Math.abs(l.x - (frame.center.x - 50)) < 10)).toEqual([]);
  });

  describe("with a nearer hole over it", () => {
    /** B-1 stands 2.5 m off the line and B-2 half a metre nearer, so only B-2 is drawn and it names B-1. */
    const crowded = (view: object = VIEW) => {
      const site = new Site();
      site.boring();
      site.boring({ name: "B-2" }, { x: 0.2 * M, y: -0.5 * M }, "near");
      site.ok(view);
      return site;
    };
    const names = (texts: readonly string[]) => texts.filter((t) => /^B-\d$/.test(t)).sort();

    it("draws the hole behind once the nearer one is hidden in the view", () => {
      const site = crowded();
      expect(names(draw(site.model).texts)).toEqual(["B-2"]);
      expect(draw(site.model).texts.some((t) => /^B-1 STANDS BEHIND/.test(t))).toBe(true);
      site.ok({ type: "set_view_properties", viewId: "sec", props: { hiddenElementIds: ["near"] } });
      const { texts } = draw(site.model);
      expect(names(texts)).toEqual(["B-1"]);
      expect(texts.some((t) => t.includes("B-2"))).toBe(false);
    });
  });

  it.each([["left to right", 1], ["right to left", -1]] as const)("a hole past the end of a cut drawn %s takes no other hole's place", (_, direction) => {
    // The cut stops at x = 0.5 m. B-1 is on it, and B-2, nearer the line, stands 0.4 m past the end.
    const site = new Site();
    site.boring({}, { x: 0.3 * M, y: -0.5 * M });
    site.boring({ name: "B-2" }, { x: 0.9 * M, y: -1.5 * M }, "past");
    // Both look north and stop at the same place: only the stored ends are swapped.
    const left = { x: -10 * M, y: -2.5 * M };
    const cut = (x: number) => {
      const right = { x: x * M, y: -2.5 * M };
      return { ...(direction === 1 ? { start: left, end: right } : { start: right, end: left }), depthMm: 8 * M, direction };
    };
    site.ok({ ...VIEW, props: { scale: 100, section: cut(0.5) } });
    // A second section along the same line that runs on past B-2 says nothing about this one.
    site.ok({ ...VIEW, viewId: "longer", name: "Longer section", props: { scale: 100, section: cut(20) } });
    const { texts } = draw(site.model);
    expect(texts).toContain("B-1");
    expect(texts.some((t) => t.includes("B-2"))).toBe(false);
  });
});


it("keeps the earliest representative when two columns both crowd a third, but permits exact spacing", () => {
  const cut = { cutStart: { x: 0, y: 0 }, axis: { x: 1, y: 0 }, look: { x: 0, y: 1 }, depthMm: 1000, scale: 100 };
  const hole = (id: string, x: number, y: number) => ({ id, name: id, position: { x, y }, placed: true });
  const holes = [hole("left", 0, 200), hole("right", 900, 100), hole("middle", 450, 300)];
  const seen = holesOnSection(holes, cut);
  expect([...seen.keys()]).toEqual(["right", "left"]);
  expect(seen.get("right")?.behind).toEqual([{ name: "middle", offset: 300, placed: true }]);
  expect(seen.get("left")?.behind).toEqual([]);
});
