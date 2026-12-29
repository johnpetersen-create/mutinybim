/** @jest-environment node */
import * as THREE from "three";
import { ElementTints } from "../src/element-tints";
import type { Solid } from "../src/native-geometry";

const base = { version: 1, group: "wall", yaw: 0 } as const;
const solids: Record<string, Solid[]> = {
  a: [{ ...base, elementId: "a", shape: "box", center: [0, 1, 0], size: [4, 2.7, 0.2] }] as unknown as Solid[],
  b: [{ ...base, elementId: "b", shape: "box", center: [5, 1, 0], size: [4, 2.7, 0.2] }] as unknown as Solid[],
  c: [{ ...base, elementId: "c", shape: "box", center: [10, 1, 0], size: [4, 2.7, 0.2] }] as unknown as Solid[],
};

function tinting() {
  const parent = new THREE.Group();
  const changed = jest.fn();
  const tints = new ElementTints(parent, changed);
  let hidden = new Set<string>();
  const solidsOf = (id: string) => (hidden.has(id) ? [] : (solids[id] ?? []));
  return { parent, tints, changed, solidsOf, hide: (ids: string[]) => { hidden = new Set(ids); } };
}

const fills = (parent: THREE.Group) => parent.children.map((layer) => (layer.children[0] as THREE.Mesh | undefined)?.material as THREE.MeshBasicMaterial | undefined);

describe("ElementTints (#2291 colour by installed status)", () => {
  it("lays one colour per set over its elements, see-through and never picked, and clears back to nothing", async () => {
    const { parent, tints, changed, solidsOf } = tinting();
    tints.set([{ color: "#3E8A3A", ids: ["a", "b"] }, { color: "#B8402C", ids: new Set(["c"]) }, { color: "#626C73", ids: [] }], solidsOf);
    const drawn = await tints.drawn();
    expect([...drawn.entries()].map(([color, ids]) => [color, [...ids].sort()])).toEqual([["#3e8a3a", ["a", "b"]], ["#b8402c", ["c"]]]);
    expect(changed).toHaveBeenCalled();
    const [green, red] = fills(parent);
    expect(green?.color.getHexString()).toBe("3e8a3a");
    expect(red?.color.getHexString()).toBe("b8402c");
    expect(green?.transparent && (green.opacity ?? 1) < 1 && green.depthWrite === false).toBe(true);
    // The layers are drawn over the model but a pick goes to the element: SeeThrough meshes are not in the pickable roots.
    expect(parent.children.every((layer) => layer.name.startsWith("element-tint-"))).toBe(true);

    tints.set(null, solidsOf);
    expect((await tints.drawn()).size).toBe(0);
    expect(parent.children.every((layer) => layer.children.length === 0)).toBe(true);
  });

  it("follows what the view hides and redraws after an edit", async () => {
    const { tints, solidsOf, hide } = tinting();
    tints.set([{ color: "#3E8A3A", ids: ["a", "b"] }], solidsOf);
    hide(["b"]);
    tints.redraw(solidsOf);
    expect([...((await tints.drawn()).get("#3e8a3a") ?? [])]).toEqual(["a"]);
    hide([]);
    tints.redraw(solidsOf);
    expect([...((await tints.drawn()).get("#3e8a3a") ?? [])].sort()).toEqual(["a", "b"]);
  });

  it("retains unchanged layers across redraws, colour changes and unrelated edits", async () => {
    const { parent, tints, changed, solidsOf, hide } = tinting();
    tints.set([{ color: "#123", ids: ["b", "a"] }, { color: "#456", ids: ["c"] }], solidsOf);
    await tints.drawn();
    const [first, second] = parent.children.map((layer) => layer.children[0]);
    expect(first).toBeInstanceOf(THREE.Mesh);
    changed.mockClear();
    tints.redraw(solidsOf);
    expect(changed).not.toHaveBeenCalled();
    tints.set([{ color: "#789", ids: ["a", "b"] }, { color: "#456", ids: ["c"] }], solidsOf);
    await tints.drawn();
    expect(fills(parent)[0]?.color.getHexString()).toBe("778899");
    expect(parent.children[0]?.children[0]).toBe(first);
    hide(["b"]);
    tints.redraw(solidsOf);
    await tints.drawn();
    expect(parent.children[0]?.children[0]).not.toBe(first);
    expect(parent.children[1]?.children[0]).toBe(second);
    tints.set(null, solidsOf);
    changed.mockClear();
    tints.redraw(solidsOf);
    expect(parent.children).toHaveLength(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it("keeps the other chunk of a large class, including its pending draw", async () => {
    const { parent, tints, solidsOf } = tinting();
    const ids = ["a", ...Array.from({ length: 4095 }, (_, i) => `b-${i}`), "c"];
    tints.set([{ color: "#123", ids }], solidsOf);
    expect(parent.children).toHaveLength(2);
    tints.redraw(solidsOf);
    expect([...(await tints.drawn()).get("#112233") ?? []]).toEqual(["a", "c"]);
    const last = parent.children[1]?.children[0];
    expect(last).toBeInstanceOf(THREE.Mesh);
    tints.redraw((id) => id === "a" ? [] : solidsOf(id));
    expect([...(await tints.drawn()).get("#112233") ?? []]).toEqual(["c"]);
    expect(parent.children[1]?.children[0]).toBe(last);
  });

  it("refuses a colour it can't draw instead of drawing white", () => {
    const { tints, solidsOf } = tinting();
    expect(() => tints.set([{ color: "var(--mutiny-warning)", ids: ["a"] }], solidsOf)).toThrow(/#rrggbb/);
  });

  it("costs nothing while no filter has ever been set", () => {
    const { parent, tints, changed, solidsOf } = tinting();
    tints.redraw(solidsOf);
    expect(parent.children).toHaveLength(0);
    expect(changed).not.toHaveBeenCalled();
  });
});
