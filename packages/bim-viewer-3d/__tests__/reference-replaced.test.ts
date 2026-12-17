/**
 * @jest-environment node
 *
 * A linked element the open model has converted is hidden in the linked
 * model, so nothing shows twice; a model without the converted element (Main,
 * another branch, after deleting it) shows the linked one again.
 */
import * as THREE from "three";
import type { ModelState } from "@permitzip/bim-kernel";
import { replacedGlobalIds } from "../src/reference-replaced";
import { ModelViewer3D } from "../src/viewer";

const wall = (id: string, provenance?: Record<string, unknown>, deleted = false) => ({ id, kind: "wall", version: 0, authoredRev: {}, ...(provenance ? { provenance } : {}), ...(deleted ? { deleted: true } : {}) });
const modelOf = (...elements: ReturnType<typeof wall>[]) => ({ elements: Object.fromEntries(elements.map((e) => [e.id, e])) }) as unknown as ModelState;

describe("which linked elements the model has converted", () => {
  it("is every element that remembers the GlobalId and linked version it was converted from", () => {
    const model = modelOf(
      wall("imp.a", { ifcGlobalId: "2O2Fr$t4X7Zf8NOew3FLOH", source: "v1" }),
      wall("imp.b", { ifcGlobalId: "1hqIFTRjfV6AWq_bMtnZwI", source: "v1" }),
      wall("own"),
      // Stamped by hand with a GlobalId only, not converted from a linked version.
      wall("hand", { ifcGlobalId: "3cUkl32yn9qRSPvBJVyWYp" }),
      wall("gone", { ifcGlobalId: "0Lg5pzX3P6kwcSjNIOs1Q1", source: "v1" }, true),
    );
    expect([...replacedGlobalIds(model)].sort()).toEqual(["1hqIFTRjfV6AWq_bMtnZwI", "2O2Fr$t4X7Zf8NOew3FLOH"]);
  });

  it("is empty for a model with nothing converted", () => {
    expect(replacedGlobalIds(modelOf(wall("own"))).size).toBe(0);
  });
});

type Call = readonly [string, ...unknown[]];

/** A Fragments model that knows some GlobalIds and records what the viewer hides. */
function fakeModel(guids: Record<string, number>, categoryIds: Record<string, number[]> = {}) {
  const calls: Call[] = [];
  const model = {
    object: new THREE.Group(),
    getLocalIdsByGuids: async (ids: string[]) => ids.map((g) => guids[g] ?? null),
    setVisible: async (ids: number[] | undefined, v: boolean) => void calls.push(["setVisible", ids, v]),
    resetVisible: async () => void calls.push(["resetVisible"]),
    getItemsOfCategories: async (res: RegExp[]) => {
      const out: Record<string, number[]> = {};
      for (const [cat, ids] of Object.entries(categoryIds)) if (res.some((r) => r.test(cat))) out[cat] = ids;
      return out;
    },
  };
  return { model, calls };
}

interface ViewerInternals {
  setReplacedReferenceItems: ModelViewer3D["setReplacedReferenceItems"];
}

function viewerWith(entries: Record<string, ReturnType<typeof fakeModel>["model"]>, mode: "3d" | "plan" = "3d") {
  const viewer: object = Object.create(ModelViewer3D.prototype);
  const references = new Map(Object.entries(entries).map(([id, model]) => [id, { model, info: { id, label: id, discipline: "architecture", loadMs: 0, levels: [] }, hiddenIds: [], toneHiddenIds: [], categoryIds: new Map() }]));
  let updates = 0;
  Object.assign(viewer, {
    references,
    replacedGlobalIds: new Set(),
    replacedQueue: Promise.resolve(),
    disposed: false,
    isolatedLevel: null,
    mode,
    referencesBoxCache: null,
    fragments: { update: async () => void updates++ },
    invalidateShadows: () => undefined,
  });
  return { viewer: viewer as ViewerInternals & { planCategoriesOf(entry: unknown, visible: boolean): Promise<void> }, references, updates: () => updates };
}

describe("the viewer hides the linked copy of a converted element", () => {
  it("hides it in the linked model that has it, and shows it again when the model no longer has it", async () => {
    const arch = fakeModel({ A: 11, B: 12 });
    const mep = fakeModel({ C: 31 });
    const { viewer, updates } = viewerWith({ arch: arch.model, mep: mep.model });
    await viewer.setReplacedReferenceItems(new Set(["A", "B", "Z"]));
    expect(arch.calls).toEqual([["resetVisible"], ["setVisible", [11, 12], false]]);
    expect(mep.calls).toEqual([]);
    expect(updates()).toBe(1);

    // Deleting the converted B (or switching to a branch without it) brings B back.
    arch.calls.length = 0;
    await viewer.setReplacedReferenceItems(new Set(["A"]));
    expect(arch.calls).toEqual([["resetVisible"], ["setVisible", [11], false]]);

    // Main: nothing converted, the whole linked model shows.
    arch.calls.length = 0;
    await viewer.setReplacedReferenceItems(new Set());
    expect(arch.calls).toEqual([["resetVisible"]]);
  });

  it("does nothing while the set is the same", async () => {
    const arch = fakeModel({ A: 11 });
    const { viewer, updates } = viewerWith({ arch: arch.model });
    await viewer.setReplacedReferenceItems(new Set(["A"]));
    arch.calls.length = 0;
    await viewer.setReplacedReferenceItems(new Set(["A"]));
    expect(arch.calls).toEqual([]);
    expect(updates()).toBe(1);
  });

  it("a quick run of models ends with the last one applied", async () => {
    const arch = fakeModel({ A: 11, B: 12 });
    const { viewer, references } = viewerWith({ arch: arch.model });
    void viewer.setReplacedReferenceItems(new Set(["A"]));
    void viewer.setReplacedReferenceItems(new Set(["A", "B"]));
    await viewer.setReplacedReferenceItems(new Set(["B"]));
    expect((references.get("arch") as { replacedIds?: number[] }).replacedIds).toEqual([12]);
    expect(arch.calls.at(-1)).toEqual(["setVisible", [12], false]);
  });

  it("leaving the plan brings slabs back, but not a converted one", async () => {
    const arch = fakeModel({ S: 40 }, { IFCSLAB: [40, 41] });
    const { viewer, references } = viewerWith({ arch: arch.model });
    await viewer.setReplacedReferenceItems(new Set(["S"]));
    arch.calls.length = 0;
    await viewer.planCategoriesOf(references.get("arch"), true);
    expect(arch.calls).toEqual([["setVisible", [40, 41], true], ["setVisible", [40], false]]);
  });
});
