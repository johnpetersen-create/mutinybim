/**
 * @jest-environment node
 *
 * #1238: auto-tag tags a frame's and the fabric's members (beams, columns,
 * walls, slabs, footings) by the mark they keep in `values.mark`, a line
 * member at midspan and clear of the members beside it, and `dedupeBy`
 * gives a piece made of several elements (a double tee's flange and two
 * stems) a single tag. Tag text reads `values.mark` as schedules do.
 */
import { AUTO_TAG_CATEGORIES, DEFAULT_SETTINGS, MEMBER_TAG_CATEGORIES, buildViewScene, executeCommand, planAutoTags, tagLines, tagSituation, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Vec2 } from "../src";

const FT = 304.8;
const pt = (x: number, y: number): Vec2 => ({ x: x * FT, y: y * FT });

function run(model: ModelState, commands: readonly Command[]): ModelState {
  // Every peer reads drawn elements (a current server), as in the editor and the Showcase.
  return withUpgradePolicy(
    () => true,
    () =>
      commands.reduce((m, command) => {
        const res = executeCommand(m, command);
        if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
        return res.model;
      }, model),
  );
}

const beam = (id: string, from: Vec2, to: Vec2, mark: string | null, widthMm = 203): Command => ({
  type: "create_element",
  elementId: id,
  levelId: "L2",
  kind: "beam",
  placement: { kind: "line", start: from, end: to },
  size: { widthMm, depthMm: 762 },
  ...(mark ? { values: { mark } } : {}),
});

/**
 * One bay of a precast deck at 1/8" = 1'-0": grid lines 1 and 2, columns at
 * their ends, an inverted tee on each line, and two double tees spanning
 * between them, each a flange (slab) and two stems (beams) sharing a mark.
 */
function deck(): ModelState {
  const seed: ModelState = { modelId: "auto-tag-members", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: Math.round(10.5 * FT) },
    { type: "create_view", viewId: "plan", name: "Framing", viewType: "floor_plan", crop: { min: pt(-12, -12), max: pt(72, 36) }, props: { level: "Level 2", scale: 96 } },
    { type: "create_element", elementId: "grid-1", levelId: "L2", kind: "grid", label: "1", placement: { kind: "line", start: pt(0, -6), end: pt(0, 30) } },
    { type: "create_element", elementId: "grid-2", levelId: "L2", kind: "grid", label: "2", placement: { kind: "line", start: pt(60, -6), end: pt(60, 30) } },
    ...[[0, 0], [0, 24], [60, 0], [60, 24]].map(([x, y], i): Command => ({
      type: "create_element", elementId: `col-${i}`, levelId: "L2", kind: "column", placement: { kind: "point", position: pt(x!, y!) }, size: { widthMm: 610, depthMm: 610, heightMm: 3000 }, values: { mark: `C${i + 1}` },
    })),
    beam("it-1", pt(0, 0), pt(0, 24), "IT-1", 610),
    beam("it-2", pt(60, 0), pt(60, 24), "IT-2", 610),
  ];
  for (const [i, y0] of [0, 12].entries()) {
    const mark = `DT-${101 + i}`;
    const c = y0 + 6;
    commands.push(
      { type: "create_element", elementId: `dt${i}-flange`, levelId: "L2", kind: "slab", placement: { kind: "area", outline: [pt(1, y0), pt(59, y0), pt(59, y0 + 12), pt(1, y0 + 12)] }, size: { thicknessMm: 102 }, values: { mark } },
      beam(`dt${i}-stem-a`, pt(1, c - 2.5), pt(59, c - 2.5), mark),
      beam(`dt${i}-stem-b`, pt(1, c + 2.5), pt(59, c + 2.5), mark),
    );
  }
  return run(seed, commands);
}

function asItem(viewId: string, item: ReturnType<typeof planAutoTags>["items"][number]): DrawingItem {
  return { id: item.itemId, kind: "drawing_item", ownerId: viewId, shape: "tag", points: [item.at], tag: item.tag } as unknown as DrawingItem;
}

/** Distance (model mm) from a point to a segment, and where along it (0..1) the nearest point sits. */
function along(p: Vec2, a: Vec2, b: Vec2): { d: number; t: number } {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
  return { d: Math.hypot(p.x - (a.x + t * (b.x - a.x)), p.y - (a.y + t * (b.y - a.y))), t };
}

describe("auto-tag members by mark (#1238)", () => {
  it("lists the member categories, asked for by name and left out of Tag all", () => {
    expect(MEMBER_TAG_CATEGORIES).toEqual(["beam", "column", "wall", "slab", "footing"]);
    // A placed tag replaces the plan's own label (a beam's size, a footing's mark and size): Tag all leaves members alone.
    for (const c of MEMBER_TAG_CATEGORIES) expect(AUTO_TAG_CATEGORIES).not.toContain(c);
    const m = deck();
    expect(planAutoTags(m, "plan", { categories: AUTO_TAG_CATEGORIES, idPrefix: "all" }).items).toEqual([]);
  });

  it("tags every beam, column and slab with its mark, a beam at midspan, every tag clear of the members, grid lines and the others", () => {
    const m = deck();
    const plan = planAutoTags(m, "plan", { categories: ["beam", "column", "slab"], idPrefix: "t", leader: "never" });
    expect(plan.skipped).toEqual([]);
    const byElement = new Map(plan.items.map((i) => [i.elementId, i]));
    // 4 columns, 2 inverted tees, 2 flanges and 4 stems: every element, each with its own mark.
    expect([...byElement.keys()].sort()).toEqual(["col-0", "col-1", "col-2", "col-3", "dt0-flange", "dt0-stem-a", "dt0-stem-b", "dt1-flange", "dt1-stem-a", "dt1-stem-b", "it-1", "it-2"]);
    expect(byElement.get("it-1")?.text).toBe("IT-1");
    expect(byElement.get("dt1-stem-b")?.text).toBe("DT-102");
    expect(byElement.get("col-3")?.text).toBe("C4");
    for (const item of plan.items) {
      expect(item.tag.template).toBe("mark");
      expect(item.crosses).toBeUndefined();
      expect({ id: item.itemId, clear: tagSituation(m, "plan", asItem("plan", item))?.clear }).toEqual({ id: item.itemId, clear: true });
    }
    // A girder's tag sits beside it at midspan, within a tag's reach of its line.
    for (const [id, a, b] of [["it-1", pt(0, 0), pt(0, 24)], ["it-2", pt(60, 0), pt(60, 24)]] as const) {
      const hit = along(byElement.get(id)!.at, a, b);
      expect({ id, t: Math.round(hit.t * 100) / 100 }).toEqual({ id, t: 0.5 });
      expect(hit.d).toBeLessThan(6 * FT);
    }
    // No two tags overlap on paper.
    for (const item of plan.items) {
      const others = tagSituation(m, "plan", asItem("plan", item));
      expect(others?.overlaps ?? []).toEqual([]);
    }
  });

  it("a deck of abutting double tees, each one wide beam, tags every tee on itself at midspan; a girder's tag still sits beside it", () => {
    // Four 12 ft tees side by side between the girders, as a precast section draws them: one beam each, as wide as its flange.
    const tees = [0, 6, 12, 18].map((y0, i) => ({ id: `tee-${i}`, a: pt(1, y0 + 3), b: pt(59, y0 + 3) }));
    let m = deck();
    m = run(m, [
      { type: "delete_elements", ids: ["dt0-flange", "dt0-stem-a", "dt0-stem-b", "dt1-flange", "dt1-stem-a", "dt1-stem-b"], policy: "refuse" } as Command,
      ...tees.map((t, i) => beam(t.id, t.a, t.b, `DT-${201 + i}`, 6 * FT)),
    ]);
    const plan = planAutoTags(m, "plan", { categories: ["beam"], idPrefix: "t", leader: "never" });
    expect(plan.skipped).toEqual([]);
    const byElement = new Map(plan.items.map((i) => [i.elementId, i]));
    for (const [i, t] of tees.entries()) {
      const item = byElement.get(t.id)!;
      expect(item.text).toBe(`DT-${201 + i}`);
      const hit = along(item.at, t.a, t.b);
      // On its own tee, at midspan: within its half-width of its centreline, so inside it and clear of the tees beside it.
      expect({ id: t.id, t: Math.round(hit.t * 100) / 100 }).toEqual({ id: t.id, t: 0.5 });
      expect(hit.d).toBeLessThan(3 * FT);
      expect({ id: t.id, clear: tagSituation(m, "plan", asItem("plan", item))?.clear }).toEqual({ id: t.id, clear: true });
    }
    // A 2 ft girder is too narrow on paper to hold its tag, so it keeps the spot beside it.
    for (const [id, a, b] of [["it-1", pt(0, 0), pt(0, 24)], ["it-2", pt(60, 0), pt(60, 24)]] as const) expect(along(byElement.get(id)!.at, a, b).d).toBeGreaterThan(305);
  });

  it("a section cut down a tee's centreline keeps its tag off the cut: the tag moves across the tee, still on it", () => {
    const tees = [0, 6, 12, 18].map((y0, i) => ({ id: `tee-${i}`, a: pt(1, y0 + 3), b: pt(59, y0 + 3) }));
    let m = deck();
    m = run(m, [
      { type: "delete_elements", ids: ["dt0-flange", "dt0-stem-a", "dt0-stem-b", "dt1-flange", "dt1-stem-a", "dt1-stem-b"], policy: "refuse" } as Command,
      ...tees.map((t, i) => beam(t.id, t.a, t.b, `DT-${201 + i}`, 6 * FT)),
      // A section along tee-1's centreline (y = 9 ft), drawn on the framing plan.
      { type: "create_view", viewId: "cut", name: "Along tee-1", viewType: "section", crop: { min: { x: 0, y: -FT }, max: { x: 62 * FT, y: 20 * FT } }, props: { scale: 96, section: { start: pt(-6, 9), end: pt(66, 9), depthMm: FT, direction: 1, referencingViewId: "plan" } } } as Command,
    ]);
    const plan = planAutoTags(m, "plan", { categories: ["beam"], idPrefix: "t", leader: "never" });
    const tee1 = plan.items.find((i) => i.elementId === "tee-1")!;
    expect(tee1.crosses).toBeUndefined();
    const hit = along(tee1.at, tees[1]!.a, tees[1]!.b);
    // Off the cut, and still on its own 6 ft tee.
    expect(hit.d).toBeGreaterThan(0.5 * FT);
    expect(hit.d).toBeLessThan(3 * FT);
  });

  it("does not mistake a wall on the same centreline for the tagged member", () => {
    const a = pt(2, 30), b = pt(58, 30);
    const m = run(deck(), [
      beam("wide", a, b, "DT", 10 * FT),
      { type: "create_element", elementId: "wall", levelId: "L2", kind: "wall", placement: { kind: "line", start: a, end: b }, size: { thicknessMm: 203, heightMm: 3000 } },
    ]);
    const plan = planAutoTags(m, "plan", { categories: ["beam"], idPrefix: "t", onlyElementIds: new Set(["wide"]) });
    const item = plan.items[0]!;
    const hit = along(item.at, a, b);
    expect(hit.d).toBeGreaterThan(FT);
    expect(hit.d).toBeLessThan(5 * FT);
    expect(tagSituation(m, "plan", asItem("plan", item))?.clear).toBe(true);
  });

  it("keeps a long mark beside a short wide member when the tag would extend past its ends", () => {
    const a = pt(25, 30), b = pt(30, 30);
    const m = run(deck(), [beam("short", a, b, "TRANSFER-MEMBER-101", 10 * FT)]);
    const plan = planAutoTags(m, "plan", { categories: ["beam"], idPrefix: "t", onlyElementIds: new Set(["short"]) });
    expect(along(plan.items[0]!.at, a, b).d).toBeGreaterThan(5 * FT);
  });

  it("respects a rotated heading and keeps a near-edge mark leaderless on either side", () => {
    const a = pt(66, 0), b = pt(66, 24);
    const m = run(deck(), [
      beam("vertical", a, b, "TRANSFER-101", 10 * FT),
      { type: "create_tag_style", styleId: "turned", name: "Along", lines: ["{mark}"], orientation: "along" },
      { type: "create_element", elementId: "grid-on", levelId: "L2", kind: "grid", label: "3", placement: { kind: "line", start: a, end: b } },
      { type: "create_element", elementId: "grid-right", levelId: "L2", kind: "grid", label: "4", placement: { kind: "line", start: pt(70, 0), end: pt(70, 24) } },
    ]);
    const opts = { categories: ["beam"] as const, idPrefix: "t", onlyElementIds: new Set(["vertical"]), styleId: "turned" };
    const item = planAutoTags(m, "plan", opts).items[0]!;
    expect(Math.abs(tagSituation(m, "plan", asItem("plan", item))!.rotationDeg)).toBe(90);
    expect(item.at.x).toBeLessThan(a.x);
    expect(along(item.at, a, b).d).toBeLessThan(5 * FT);
    expect(item.tag.leader).toBe(false);
    expect(planAutoTags(m, "plan", { ...opts, leader: "always" }).items[0]!.tag.leader).toBe(true);
  });

  it("dedupeBy mark: one tag per double tee, the rest of the piece skipped with the tag's holder named", () => {
    const m = deck();
    const plan = planAutoTags(m, "plan", { categories: ["beam", "column", "slab"], idPrefix: "t", leader: "never", dedupeBy: "mark" });
    expect(plan.items.map((i) => i.text).sort()).toEqual(["C1", "C2", "C3", "C4", "DT-101", "DT-102", "IT-1", "IT-2"]);
    const same = plan.skipped.filter((s) => s.code === "same_piece");
    expect(same).toHaveLength(4);
    expect(plan.skipped).toHaveLength(4);
    const dt101 = plan.items.find((i) => i.text === "DT-101")!;
    for (const s of same.filter((x) => x.elementId.startsWith("dt0-"))) {
      expect(s.elementId).not.toBe(dt101.elementId);
      expect(s.reason).toBe(`same mark as ${dt101.elementId}, already tagged (DT-101): one tag per mark`);
    }
    // The tag a stem carries sits at its midspan.
    const stem = dt101.elementId === "dt0-stem-a" ? [pt(1, 3.5), pt(59, 3.5)] : dt101.elementId === "dt0-stem-b" ? [pt(1, 8.5), pt(59, 8.5)] : null;
    if (stem) expect(Math.round(along(dt101.at, stem[0]!, stem[1]!).t * 100) / 100).toBe(0.5);
  });

  it("dedupeBy counts a piece already tagged in the view, and includeTagged (skipTagged: false) tags it again", () => {
    let m = deck();
    m = run(m, [{ type: "add_drawing_item", itemId: "hand-dt101", ownerId: "plan", shape: "tag", points: [pt(30, 3)], tag: { elementId: "dt0-stem-a", template: "mark", leader: false } }]);
    const plan = planAutoTags(m, "plan", { categories: ["beam", "slab"], idPrefix: "t", dedupeBy: "mark" });
    expect(plan.items.map((i) => i.text).sort()).toEqual(["DT-102", "IT-1", "IT-2"]);
    expect(plan.alreadyTagged).toBe(1);
    const same = plan.skipped.filter((s) => s.code === "same_piece").map((s) => s.elementId);
    // DT-101's other two elements, and the two of DT-102's three that don't carry its new tag.
    expect(same.filter((id) => id.startsWith("dt0-")).sort()).toEqual(["dt0-flange", "dt0-stem-b"]);
    expect(same.filter((id) => id.startsWith("dt1-"))).toHaveLength(2);
    expect(plan.skipped.find((s) => s.elementId === "dt0-flange")?.reason).toContain("same mark as dt0-stem-a");
    const again = planAutoTags(m, "plan", { categories: ["beam", "slab"], idPrefix: "t", dedupeBy: "mark", skipTagged: false });
    expect(again.items.map((i) => i.text).sort()).toEqual(["DT-101", "DT-102", "IT-1", "IT-2"]);
  });

  it("when a piece's first element is too short to label, the next element with its mark carries the tag", () => {
    let m = deck();
    // A 1 ft stub of DT-101 at the top of the plan sorts first and is too short at this scale.
    m = run(m, [beam("dt0-stub", pt(20, 30), pt(21, 30), "DT-101")]);
    const plan = planAutoTags(m, "plan", { categories: ["beam"], idPrefix: "t", dedupeBy: "mark" });
    expect(plan.skipped.find((s) => s.elementId === "dt0-stub")?.reason).toBe("too short on paper to label at this scale");
    expect(plan.items.filter((i) => i.text === "DT-101")).toHaveLength(1);
  });

  it("skips a member with no mark instead of tagging it ?", () => {
    let m = deck();
    m = run(m, [beam("bare", pt(10, 30), pt(50, 30), null)]);
    const plan = planAutoTags(m, "plan", { categories: MEMBER_TAG_CATEGORIES, idPrefix: "t" });
    expect(plan.items.some((i) => i.text === "?")).toBe(false);
    expect(plan.skipped.find((s) => s.elementId === "bare")).toEqual({ elementId: "bare", reason: "has no mark to print; give it one (values.mark) or tag it with a style that prints another field", code: "no_mark" });
  });

  it("tags a wall by its mark, a footing by its size and a slab by its note; a slab tag sits inside it", () => {
    const seed: ModelState = { modelId: "auto-tag-walls", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const m = run(seed, [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_view", viewId: "plan", name: "Foundation", viewType: "floor_plan", crop: { min: pt(-10, -10), max: pt(50, 40) }, props: { level: "Level 1", scale: 48 } },
      { type: "create_element", elementId: "sw-1", levelId: "L1", kind: "wall", placement: { kind: "line", start: pt(0, 0), end: pt(40, 0) }, size: { thicknessMm: 203, heightMm: 3000 }, values: { mark: "SW-1" } },
      { type: "create_element", elementId: "ftg-1", levelId: "L1", kind: "component", category: "footing", placement: { kind: "point", position: pt(20, 20) }, size: { widthMm: 1524, depthMm: 1524 }, values: { mark: "F1" } },
      { type: "create_element", elementId: "sog", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [pt(2, 2), pt(38, 2), pt(38, 30), pt(2, 30)] }, size: { thicknessMm: 152 }, values: { mark: "SOG-1" } },
    ]);
    const plan = planAutoTags(m, "plan", { categories: ["wall", "footing", "slab"], idPrefix: "t" });
    expect(plan.skipped).toEqual([]);
    expect(Object.fromEntries(plan.items.map((i) => [i.elementId, i.text]))).toEqual({ "sw-1": "SW-1", "ftg-1": "F5.0", sog: expect.stringContaining('6" CONC SLAB') });
    const wall = plan.items.find((i) => i.elementId === "sw-1")!;
    expect(Math.round(along(wall.at, pt(0, 0), pt(40, 0)).t * 100) / 100).toBe(0.5);
    const slab = plan.items.find((i) => i.elementId === "sog")!;
    expect(slab.at.x).toBeGreaterThan(2 * FT);
    expect(slab.at.x).toBeLessThan(38 * FT);
    expect(slab.at.y).toBeGreaterThan(2 * FT);
    expect(slab.at.y).toBeLessThan(30 * FT);
    expect(slab.tag.leader).toBe(false);
    // Asking for walls alone leaves the footing and slab untagged: categories still choose.
    expect(planAutoTags(m, "plan", { categories: ["wall"], idPrefix: "t" }).items.map((i) => i.elementId)).toEqual(["sw-1"]);
  });
});

describe("tag text reads a typed element's mark from values (#1238)", () => {
  it("a mark tag and a fields tag on a beam and a slab print values.mark, as schedules do", () => {
    let m = deck();
    m = run(m, [{ type: "set_element_values", elementIds: ["dt1-flange"], values: { mark: "DT-9" } }]);
    expect(tagLines(m, { elementId: "it-1", template: "mark", leader: false })).toEqual(["IT-1"]);
    expect(tagLines(m, { elementId: "it-1", template: "fields", fields: ["mark"], leader: false })).toEqual(["IT-1"]);
    expect(tagLines(m, { elementId: "dt1-flange", template: "mark", leader: false })).toEqual(["DT-9"]);
    expect(tagLines(m, { elementId: "dt1-flange", template: "fields", fields: ["mark"], leader: false })).toEqual(["DT-9"]);
    expect(tagLines(m, { elementId: "col-0", template: "auto", leader: false })).toEqual(["C1"]);
  });
});

describe("hideDrafting and placed tags", () => {
  const texts = (m: ModelState): string[] => buildViewScene(m, "plan").scene.primitives.flatMap((p) => ("text" in p && typeof p.text === "string" ? [p.text] : []));
  const tagged = (): ModelState => run(deck(), [{ type: "add_drawing_item", itemId: "tag-it-1", ownerId: "plan", shape: "tag", points: [pt(3, 12)], tag: { elementId: "it-1", template: "mark", leader: false } }]);

  it("shows a placed tag by default; tags (every tag) and explicit_tags (placed tags only) each hide it", () => {
    expect(texts(tagged())).toContain("IT-1");
    for (const hide of [["tags"], ["explicit_tags"]] as const) {
      const m = run(tagged(), [{ type: "set_view_properties", viewId: "plan", props: { hideDrafting: [...hide] } }]);
      expect({ hide, shows: texts(m).includes("IT-1") }).toEqual({ hide, shows: false });
    }
  });
});
