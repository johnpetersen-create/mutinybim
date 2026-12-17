/** @jest-environment node */
import { asElementId, serviceLinksByRun, threeWayMerge, validateModel, type ModelState, type ServiceLink } from "../src";
import { referenceDistribution, type Building } from "./fixtures/electrical-building";

function site() {
  const b = referenceDistribution();
  for (const [prefix, y] of [["north", 0], ["south", 2000]] as const) {
    b.ok({
      type: "route_run", idPrefix: prefix, levelId: "lvl-1", domain: "conduit",
      system: { id: "power", kind: "power", name: "Power" },
      size: { shape: "conduit", tradeSizeMm: 50.8, conduitType: "emt" },
      elevationMm: 2500, points: [{ x: 0, y }, { x: 5000, y }],
    });
  }
  return b;
}

function link(b: Building, id = "f-h1"): ServiceLink {
  const el = b.el(id);
  if (el.kind !== "service_link") throw new Error(id);
  return el;
}

const assign = (b: Building, ...realizedBy: string[]) => b.ok({ type: "edit_service_link", linkId: "f-h1", realizedBy });
const north = asElementId("north-s1");
const south = asElementId("south-s1");

test("explicit service run IDs survive unrelated edits, replay, reload and a one-step undo", () => {
  const b = site();
  const before = link(b);
  const segment = b.el(north);
  assign(b, north, south);
  const first = serviceLinksByRun(b.head.elements);
  expect(first.get(north)).toEqual([link(b)]);
  expect(link(b)).toMatchObject({ realizedBy: [north, south], source: before.source, members: before.members });
  expect(b.el(north)).toEqual(segment);
  b.ok({ type: "edit_service_link", linkId: "f-h1", description: "Distribution" });
  const swap = assign(b, south);
  expect(serviceLinksByRun(b.head.elements).has(north)).toBe(false);
  expect(first.get(north)?.map(l => l.id)).toEqual(["f-h1"]);
  b.ok({ type: "undo", revision: swap.revision });
  expect(link(b)).toMatchObject({ description: "Distribution", realizedBy: [north, south] });
  const restored: ModelState = JSON.parse(JSON.stringify(b.head));
  expect(validateModel(restored)).toEqual([]);
  expect(serviceLinksByRun(restored.elements).get(south)).toEqual([link(b)]);
  assign(b);
  expect(link(b)).not.toHaveProperty("realizedBy");
  expect(serviceLinksByRun(b.head.elements).size).toBe(0);
  b.valid();
});

test("shared route membership follows each link ID, independent of matching marks", () => {
  const b = site();
  assign(b, north);
  b.ok({ type: "edit_service_link", linkId: "f-t1", electrical: { feederType: "F225" } });
  expect(link(b, "f-t1").realizedBy).toBeUndefined();
  b.ok({ type: "edit_service_link", linkId: "f-t1", description: "Shared", realizedBy: [north] });
  expect(serviceLinksByRun(b.head.elements).get(north)?.map(l => l.id)).toEqual(["f-h1", "f-t1"]);
  assign(b);
  expect(serviceLinksByRun(b.head.elements).get(north)?.map(l => l.id)).toEqual(["f-t1"]);
  b.ok({ type: "delete_elements", ids: ["f-t1"], policy: "disconnect" });
  expect(serviceLinksByRun(b.head.elements).has(north)).toBe(false);
  expect(b.el(north).kind).toBe("run_segment");
  b.valid();
});

test.each([["missing"], ["mdp"], ["power"], [north, north]])("invalid assignment %s is atomic", (...realizedBy) => {
  const b = site();
  const before = b.head;
  expect(b.submit({ type: "edit_service_link", linkId: "f-h1", realizedBy, description: "Ignored" }).ok).toBe(false);
  expect(b.head).toBe(before);
});

test.each(["refuse", "disconnect", "cascade"] as const)("deleting a referenced segment (%s) requires clearing the surviving link first", (policy) => {
  const b = site();
  assign(b, north);
  const remove = { type: "delete_elements" as const, ids: [north], policy };
  expect(b.refused(remove)).toContain(north);
  expect(link(b).realizedBy).toEqual([north]);
  assign(b);
  b.ok(remove);
  b.valid();
});

test("loaded models reject a dangling segment, a part or a repeated assignment", () => {
  const b = site();
  const original = link(b);
  for (const realizedBy of [[asElementId("removed")], [asElementId("mdp")], [north, north]]) {
    const elements = { ...b.head.elements, [original.id]: { ...original, realizedBy } };
    expect(validateModel({ ...b.head, elements })).toContainEqual(expect.objectContaining({ elementIds: [original.id, realizedBy[0]] }));
  }
});

test("two branches choosing different run assignments cannot silently combine", () => {
  const b = site();
  const base = link(b);
  const id = base.id;
  const main = { ...base, realizedBy: [north] };
  const branch = { ...base, realizedBy: [south] };
  const merge = threeWayMerge(() => base, () => main, () => branch, [id], [id]);
  expect(merge.conflicts).toHaveLength(1);
});

test("a mixed route and description edit leaves the selected source port intact", () => {
  const b = site();
  b.ok({ type: "edit_service_link", linkId: "f-h1", sourcePort: "custom-out" });
  const before = link(b);
  expect(before.source.port).toBe("custom-out");
  b.ok({ type: "edit_service_link", linkId: "f-h1", description: "Shared", realizedBy: [north] });
  expect(link(b)).toMatchObject({ description: "Shared", source: before.source, members: before.members, realizedBy: [north] });
  b.valid();
});
