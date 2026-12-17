/** @jest-environment node */
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import { NODE_DEMAND_ZONE_KEY, resolveLinkedArea } from "../src/connections/demand-area";
const id = asElementId;
const base = { version: 1, authoredRev: {} };
it("distinguishes an absent link from a missing selected zone", () => {
  const deps: Array<readonly [string, BimElement | undefined]> = [];
  expect(resolveLinkedArea({}, { values: {} }, deps)).toBeNull();
  const part = { values: { [NODE_DEMAND_ZONE_KEY]: "unit" } };
  expect(resolveLinkedArea({}, part, deps)).toMatchObject({ zoneId: "unit", reason: expect.stringContaining("missing") });
  expect(deps).toEqual([["unit", undefined]]);
});
it("retains each assigned use and recomputes area after a plan edit", () => {
  const part = { values: { [NODE_DEMAND_ZONE_KEY]: "unit" } };
  const elements: Record<string, BimElement> = {
    unit: { ...base, kind: "zone", id: id("unit"), name: "A", purpose: "electrical_load_region", spaceIds: [id("s")] },
    l: { ...base, id: id("l"), kind: "level", name: "Level 1", elevationMm: 0 },
  };
  const read = (width: number) => resolveLinkedArea({ ...elements, s: {
    ...base, id: id("s"), kind: "space", origin: { kind: "drawn" }, levelId: id("l"), number: "1", name: "A",
    use: { libraryId: "test", useId: "kitchen" },
    bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: 0, y: 4000 }] },
  } }, part, []);
  expect(read(3000)).toMatchObject({ areaM2: 6, spaces: [{ id: "s", category: "kitchen" }] });
  expect(read(5000)).toMatchObject({ areaM2: 10 });
});
