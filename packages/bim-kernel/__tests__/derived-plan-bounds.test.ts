/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, ELEMENT_KIND_POINT, freezeElements, type BimElement, type ElementKindItem, type ModelState } from "../src";
import { reachesPlanBox } from "../src/drawing/plan-bounds";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";

const probe = { id: "probe", kind: "bounds.probe", version: 1, authoredRev: {} } as unknown as BimElement;
const model: ModelState = { modelId: "bounds", revision: asRevision(0), elements: freezeElements({ probe }), connections: [], settings: DEFAULT_SETTINGS };
const crop = { minX: 10, maxX: 20, minY: 5, maxY: 15 };
const style = { category: "structure", role: "architecture" } as const;

function packs(solid: NonNullable<ElementKindItem["solid"]>) {
  const row: ElementKindItem = { kind: "bounds.probe", label: "Probe", nature: "physical", solid };
  return PackSet.create([definePack({ id: "bounds", name: "Bounds", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(ELEMENT_KIND_POINT, [row])])]);
}

it("uses a derived mesh once per state, following a moved host even when the dependent record is unchanged", () => {
  const host = (x: number): ModelState => ({
    ...model, elements: freezeElements({ probe, host: { ...probe, id: "host", position: { x, y: 0 } } as BimElement }),
  });
  const near = host(0);
  const far = host(100);
  let calls = 0;
  const set = packs((_, { elements }) => {
    calls++;
    const h = elements.host;
    if (!h || !("position" in h)) return null;
    const x = h.position.x;
    return { ...style, form: "mesh", positionsMm: [x, 0, 0, x + 10, 5, 0, x, 10, 0], indices: [0, 1, 2] };
  });
  withPackSet(set, () => {
    expect(reachesPlanBox(near, probe, crop)).toBe(true);
    expect(reachesPlanBox(near, probe, { ...crop, minX: 11 })).toBe(false);
    expect(reachesPlanBox(far, probe, crop)).toBe(false);
    expect(reachesPlanBox(model, probe, crop)).toBeNull();
    expect(reachesPlanBox(model, probe, crop)).toBeNull();
    expect(calls).toBe(3);
  });
  withPackSet(packs(() => ({ ...style, form: "prism", outline: [{ x: 11, y: 6 }, { x: 12, y: 7 }, { x: 11, y: 9 }], z0: 0, z1: 10 })), () => {
    expect(reachesPlanBox(far, probe, crop)).toBe(true);
  });
});

it("keeps empty, partial and non-finite bodies unlocated", () => {
  const unlocated = (solid: NonNullable<ElementKindItem["solid"]>) => {
    expect(withPackSet(packs(solid), () => reachesPlanBox(model, probe, crop))).toBeNull();
  };
  unlocated(() => ({ ...style, form: "prisms", blocks: [] }));
  unlocated(() => ({ ...style, form: "prism", outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: Infinity }], z0: 0, z1: 10 }));
  unlocated(() => ({ ...style, form: "mesh", positionsMm: [0, 0, 0, 10, 5, 0, 0, NaN, 0], indices: [0, 1, 2] }));
  unlocated(() => ({ ...style, form: "mesh", positionsMm: [0, 0, 0, 10, 5, 0, 0, 10, 0], indices: [0, 1, 3] }));
});

it("retains a positioned add-on with an incomplete body even when its insertion point misses the crop", () => {
  const positioned = { ...probe, position: { x: 0, y: 0 } } as BimElement;
  const scene = { ...model, elements: freezeElements({ probe: positioned }) };
  const near = { outline: [{ x: 11, y: 6 }, { x: 12, y: 7 }, { x: 11, y: 9 }], z0: 0, z1: 10 };
  const far = { ...near, outline: near.outline.map(({ x, y }) => ({ x: x + 100, y })) };
  const empty = { ...near, outline: [] };
  for (const first of [near, far]) {
    const partial = packs(() => ({ ...style, form: "prisms", blocks: [first, empty] }));
    withPackSet(partial, () => {
      expect(reachesPlanBox(scene, positioned, crop)).toBe(true);
      expect(reachesPlanBox(scene, positioned, crop)).toBe(true);
    });
  }
  const complete = packs(() => ({ ...style, form: "prisms", blocks: [far] }));
  expect(withPackSet(complete, () => reachesPlanBox(scene, positioned, crop))).toBe(false);
});

it("keeps a path component when the crop sees a distant segment or only an arc bulge", () => {
  const start = { x: 0, y: 0 };
  const component = {
    id: "line", kind: "component", version: 1, authoredRev: {}, category: "paving", typeName: "Station line",
    position: start, size: { x: 1, y: 1 }, rotationDeg: 0,
    placement: {
      kind: "path", start, levelId: "L1", offsetMm: 0, lateral: "center",
      segments: [
        { kind: "line", to: { x: 100000, y: 0 } },
        { kind: "arc", to: { x: 120000, y: 0 }, bulge: 1 },
      ],
    },
  } as unknown as BimElement;
  const state = { ...model, elements: freezeElements({ line: component }) };
  const sees = (x: number, y: number) => reachesPlanBox(state, component, { minX: x - 10, maxX: x + 10, minY: y - 10, maxY: y + 10 });
  expect(sees(50000, 0)).toBe(true);
  expect(sees(110000, -10000)).toBe(true);
  expect(sees(110000, 50000)).toBe(false);
});
