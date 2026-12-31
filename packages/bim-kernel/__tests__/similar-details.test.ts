/**
 * @jest-environment node
 *
 * #2265 similar details read: ranks drafting detail views and drafting detail
 * groups by components, categories, shapes, keynotes, tags, linked element and
 * part types, discipline, and scale — explaining every property transparently,
 * keeping missing properties as `not_compared`, and refusing unknown or
 * wrong-kind targets cleanly.
 */
import { asElementId, executeCommand, type BimElement, type ModelState } from "../src";
import { detailGroupTargetId, similarDetails, similarDetailWeightsProblem, type SimilarDetails } from "../src/drawing/similar-details";
import { Log } from "./a13a-fixtures";
import { modelWith, wall } from "./a13b-fixtures";

function buildDetailsModel(): ModelState {
  const m = new Log(
    modelWith(
      [
        wall("w-ext", { x: 0, y: 0 }, { x: 6000, y: 0 }, { wallType: "Exterior 8in" }),
        {
          id: asElementId("pt-curb"),
          kind: "part_type",
          version: 1,
          authoredRev: {},
          definition: {
            id: "pt-curb",
            familyName: "Roof Curb",
            typeName: "14in Insulated",
            category: "equipment",
            discipline: "mechanical",
            geometry: [{ kind: "box", center: [0, 0, 175], size: [600, 600, 350] }],
            symbol: [],
            tagFields: [],
            clearances: [],
            connectors: [],
            typeParams: [],
            instanceParams: [],
            typeValues: {},
          },
        } as unknown as BimElement,
        {
          id: asElementId("pt-drain"),
          kind: "part_type",
          version: 1,
          authoredRev: {},
          definition: {
            id: "pt-drain",
            familyName: "Floor Drain",
            typeName: "4in Cast Iron",
            category: "plumbing_fixture",
            discipline: "plumbing",
            geometry: [{ kind: "box", center: [0, 0, 50], size: [200, 200, 100] }],
            symbol: [],
            tagFields: [],
            clearances: [],
            connectors: [],
            typeParams: [],
            instanceParams: [],
            typeValues: {},
          },
        } as unknown as BimElement,
        {
          id: asElementId("p-curb-1"),
          kind: "part",
          version: 1,
          authoredRev: {},
          typeId: "pt-curb",
          levelId: "L1",
          position: { x: 1000, y: 1000 },
          offsetMm: 0,
          rotationDeg: 0,
          mark: "CB-1",
          values: { keynote: "07-50" },
        } as unknown as BimElement,
        {
          id: asElementId("p-drain-1"),
          kind: "part",
          version: 1,
          authoredRev: {},
          typeId: "pt-drain",
          levelId: "L1",
          position: { x: 2000, y: 1000 },
          offsetMm: 0,
          rotationDeg: 0,
          mark: "FD-1",
          values: { keynote: "22-10" },
        } as unknown as BimElement,
      ],
      "similar-details",
    ),
  );

  // Non-detail plan view and live diagram detail view (both must be excluded from candidates and refused as query targets).
  m.ok({ type: "create_view", viewId: "v-plan", name: "Level 1 Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
  m.ok({ type: "create_view", viewId: "v-diag", name: "One-Line Diagram", viewType: "detail", props: { discipline: "electrical", diagram: { kind: "one_line" } } });
  // Tags placed on the plan view for the linked parts (tags label the model in plan/section/3D views).
  m.ok({ type: "add_drawing_item", itemId: "t-curb", ownerId: "v-plan", shape: "tag", points: [{ x: 1000, y: 1200 }], tag: { elementId: "p-curb-1", template: "mark", leader: false } });
  m.ok({ type: "add_drawing_item", itemId: "t-drain", ownerId: "v-plan", shape: "tag", points: [{ x: 2000, y: 1200 }], tag: { elementId: "p-drain-1", template: "mark", leader: false } });

  // Detail 1 (query): roof curb detail with 2 component rails, concrete hatch, line, linked element, scale 16.
  m.ok({ type: "create_view", viewId: "d-curb-1", name: "Roof Curb Detail A", viewType: "detail", props: { discipline: "mechanical", scale: 16, linkedElementIds: ["p-curb-1"] } });
  m.ok({ type: "add_drawing_item", itemId: "i-1a", ownerId: "d-curb-1", shape: "component", points: [{ x: 0, y: 0 }], component: { symbolId: "flow_arrow" }, detailGroup: "curb-left" });
  m.ok({ type: "add_drawing_item", itemId: "i-1b", ownerId: "d-curb-1", shape: "component", points: [{ x: 500, y: 0 }], component: { symbolId: "flow_arrow" }, detailGroup: "curb-right" });
  m.ok({ type: "add_drawing_item", itemId: "i-1c", ownerId: "d-curb-1", shape: "region", points: [{ x: 0, y: -100 }, { x: 500, y: -100 }, { x: 500, y: 0 }, { x: 0, y: 0 }], fill: { pattern: "concrete" }, detailGroup: "curb-left" });
  m.ok({ type: "add_drawing_item", itemId: "i-1d", ownerId: "d-curb-1", shape: "line", points: [{ x: 0, y: 0 }, { x: 500, y: 0 }] });

  // Detail 2 (exact twin of Detail 1): identical components, categories, shapes, tags, linked type, keynotes, discipline, scale.
  m.ok({ type: "create_view", viewId: "d-curb-2", name: "Roof Curb Detail B", viewType: "detail", props: { discipline: "mechanical", scale: 16, linkedElementIds: ["p-curb-1"] } });
  m.ok({ type: "add_drawing_item", itemId: "i-2a", ownerId: "d-curb-2", shape: "component", points: [{ x: 0, y: 0 }], component: { symbolId: "flow_arrow" }, detailGroup: "curb-copy" });
  m.ok({ type: "add_drawing_item", itemId: "i-2b", ownerId: "d-curb-2", shape: "component", points: [{ x: 500, y: 0 }], component: { symbolId: "flow_arrow" } });
  m.ok({ type: "add_drawing_item", itemId: "i-2c", ownerId: "d-curb-2", shape: "region", points: [{ x: 0, y: -100 }, { x: 500, y: -100 }, { x: 500, y: 0 }, { x: 0, y: 0 }], fill: { pattern: "concrete" }, detailGroup: "curb-copy" });
  m.ok({ type: "add_drawing_item", itemId: "i-2d", ownerId: "d-curb-2", shape: "line", points: [{ x: 0, y: 0 }, { x: 500, y: 0 }] });

  // Detail 3 (partial overlap): shares concrete hatch + line, different discipline, scale 8, different linked part/keynote.
  m.ok({ type: "create_view", viewId: "d-drain", name: "Floor Drain Detail", viewType: "detail", props: { discipline: "plumbing", scale: 8, linkedElementIds: ["p-drain-1"] } });
  m.ok({ type: "add_drawing_item", itemId: "i-3a", ownerId: "d-drain", shape: "region", points: [{ x: 0, y: -100 }, { x: 300, y: -100 }, { x: 300, y: 0 }, { x: 0, y: 0 }], fill: { pattern: "concrete" } });
  m.ok({ type: "add_drawing_item", itemId: "i-3b", ownerId: "d-drain", shape: "batt", points: [{ x: 0, y: -200 }, { x: 300, y: -200 }], batt: { thicknessMm: 90 } });
  m.ok({ type: "add_drawing_item", itemId: "i-3c", ownerId: "d-drain", shape: "line", points: [{ x: 0, y: 0 }, { x: 300, y: 0 }] });

  // Detail 4 (sparse): one line only, scale 1 (not to scale), no discipline, no components/tags/keynotes/links.
  m.ok({ type: "create_view", viewId: "d-sparse", name: "Stub Note Detail", viewType: "detail", props: { scale: 1 } });
  m.ok({ type: "add_drawing_item", itemId: "i-4a", ownerId: "d-sparse", shape: "line", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] });

  // Sheet placement for Detail 1 and Detail 2 so refCode is populated.
  m.ok({ type: "create_sheet", sheetId: "sh-d1", number: "M-501", name: "DETAILS", discipline: "mechanical", titleBlock: "ansi_b_mutinybim" });
  m.ok({ type: "place_viewport", viewportId: "vp-1", sheetId: "sh-d1", viewId: "d-curb-1", center: { x: 100, y: 100 } });
  m.ok({ type: "place_viewport", viewportId: "vp-2", sheetId: "sh-d1", viewId: "d-curb-2", center: { x: 250, y: 100 } });

  // Open question on the drain part linked to Detail 3.
  const asked = executeCommand(m.head, { type: "add_question", questions: [{ questionId: "q-d3", number: "Q-12", text: "Confirm trap primer?", askOf: "Plumbing", anchor: { elementIds: ["p-drain-1"] } }] });
  if (!asked.ok) throw new Error(asked.error.message);
  return asked.model;
}

const ALL = { components: 1, categories: 1, shapes: 1, keynotes: 1, tags: 1, linkedTypes: 1, discipline: 1, scale: 1 } as const;

function read(model: ModelState, to: string, weights: Record<string, number>, extra?: { limit?: number; scope?: "views" | "groups" | "all" }): SimilarDetails {
  const r = similarDetails(model.elements, to, { weights, ...extra });
  if ("refused" in r) throw new Error(r.refused);
  return r;
}

describe("similarDetails (#2265)", () => {
  const model = buildDetailsModel();

  it("ranks an identical detail view first with 1.000 across every property and explains each match", () => {
    const r = read(model, "d-curb-1", ALL);
    expect(r.scope).toBe("views");
    expect(r.compared).toBe(3); // d-curb-2, d-drain, d-sparse (excludes v-plan and v-diag)
    expect(r.query.refCode).toBe("1/M-501");
    expect(r.query.keynotes).toEqual(["07-50"]);
    expect(r.query.linkedTypes).toEqual(["part_type:Roof Curb: 14in Insulated"]);

    const twin = r.results[0];
    expect(twin?.detailId).toBe("d-curb-2");
    expect(twin?.refCode).toBe("2/M-501");
    expect(twin?.weighted).toBe(1);
    expect(twin?.missing).toEqual([]);
    expect(twin?.properties.every((p) => p.status === "compared" && p.close === 1)).toBe(true);
    expect(twin?.properties.find((p) => p.name === "components")?.explanation).toMatch(/^identical/);
  });

  it("explains partial overlap and extras clearly, and keeps missing properties as not_compared without inflating sparse details", () => {
    const r = read(model, "d-curb-1", ALL);
    const drain = r.results.find((m) => m.detailId === "d-drain");
    expect(drain?.weighted).toBeGreaterThan(0);
    expect(drain?.weighted).toBeLessThan(1);
    expect(drain?.properties.find((p) => p.name === "components")).toMatchObject({
      status: "compared",
      shared: ["hatch:concrete"],
      onlyInQuery: ["flow_arrow"],
      onlyInMatch: ["insulation_batt"],
    });
    expect(drain?.properties.find((p) => p.name === "scale")).toMatchObject({
      status: "compared",
      close: 0.5,
      explanation: "1:16 vs 1:8 (ratio 0.500)",
    });
    expect(drain?.properties.find((p) => p.name === "discipline")).toMatchObject({
      status: "compared",
      close: 0,
      explanation: "mechanical vs plumbing",
    });
    expect(drain?.extra).toEqual({
      components: ["insulation_batt"],
      linkedTypes: ["part_type:Floor Drain: 4in Cast Iron"],
      keynotes: ["22-10"],
      openQuestions: [{ id: "q-d3", number: "Q-12", text: "Confirm trap primer?" }],
    });

    // Sparse detail has no components, keynotes, tags, linkedTypes, discipline, or scale (scale 1 = NTS).
    const sparse = r.results.find((m) => m.detailId === "d-sparse");
    expect(sparse?.missing).toEqual(["components", "keynotes", "tags", "linkedTypes", "discipline", "scale"]);
    expect(sparse?.properties.find((p) => p.name === "scale")).toMatchObject({
      status: "not_compared",
      close: null,
      missing: { side: "match", reason: "not to scale (no drawing scale set)" },
    });
    expect(sparse?.weighted).toBeLessThan(drain?.weighted ?? 1);
  });

  it("compares drafting detail groups and excludes parent/child containment cleanly in scope: all", () => {
    const gid = detailGroupTargetId("d-curb-1", "curb-left");
    const groupOnly = read(model, gid, { components: 1, shapes: 1 });
    expect(groupOnly.scope).toBe("groups");
    expect(groupOnly.query.kind).toBe("detail_group");
    expect(groupOnly.query.detailGroup).toBe("curb-left");
    // curb-copy in d-curb-2 has identical flow_arrow + concrete hatch; curb-right has only flow_arrow.
    expect(groupOnly.results[0]?.detailId).toBe(detailGroupTargetId("d-curb-2", "curb-copy"));
    expect(groupOnly.results[0]?.weighted).toBe(1);
    expect(groupOnly.results[1]?.detailId).toBe(detailGroupTargetId("d-curb-1", "curb-right"));
    expect(groupOnly.results[1]?.weighted).toBe(0.5);

    // scope: "all" from a detail group excludes its owning view d-curb-1.
    const allFromGroup = read(model, gid, { components: 1 }, { scope: "all", limit: 20 });
    expect(allFromGroup.excluded).toEqual([{ detailId: "d-curb-1", kind: "detail_view", name: "Roof Curb Detail A", reason: "the query group sits inside it" }]);

    // scope: "all" from a detail view excludes its child groups curb-left and curb-right.
    const allFromView = read(model, "d-curb-1", { components: 1 }, { scope: "all", limit: 20 });
    expect(allFromView.excluded.map((e) => e.detailId)).toEqual([
      detailGroupTargetId("d-curb-1", "curb-left"),
      detailGroupTargetId("d-curb-1", "curb-right"),
    ]);
  });

  it("refuses unknown targets, non-detail views, live diagrams, bad scopes, bad limits, and bad weights", () => {
    const refused = (to: string, weights: unknown, extra?: { limit?: number; scope?: string }) => {
      const r = similarDetails(model.elements, to, { weights: weights as Record<string, number>, ...(extra as { limit?: number; scope?: "views" }) });
      return "refused" in r ? r.refused : null;
    };
    expect(refused("no-detail", ALL)).toBe("There is no detail no-detail.");
    expect(refused("w-ext", ALL)).toBe("w-ext is a wall, not a detail view or detail group.");
    expect(refused("v-plan", ALL)).toBe("v-plan is a floor plan view, not a detail view.");
    expect(refused("v-diag", ALL)).toBe("v-diag is a live diagram, not a drafting detail view.");
    expect(refused(detailGroupTargetId("d-curb-1", "missing-group"), ALL)).toMatch(/no detail group "missing-group"/);
    expect(refused("d-curb-1", undefined)).toMatch(/Give the weights/);
    expect(refused("d-curb-1", {})).toMatch(/at least one weight above 0/);
    expect(refused("d-curb-1", { components: 0 })).toMatch(/at least one weight above 0/);
    expect(refused("d-curb-1", { colour: 1 })).toMatch(/no property "colour"/);
    expect(refused("d-curb-1", { scale: -1 })).toMatch(/0 or above/);
    expect(refused("d-curb-1", ALL, { limit: 0 })).toMatch(/1 to 50/);
    expect(refused("d-curb-1", ALL, { scope: "sheets" })).toMatch(/no scope "sheets"/);
    expect(similarDetailWeightsProblem([1])).toMatch(/object/);
  });
});
