// SPDX-License-Identifier: Apache-2.0
/**
 * A test add-on's shaft, hosted in a floor: a `zz.shaft` drawn at a point,
 * naming its slab in `zz.floor`, cutting a `widthMm` x `depthMm` rectangle.
 * No first-party pack hosts a void in a slab; this stands in for one.
 */
import { asElementId, ELEMENT_KIND_POINT, HOST_VOID_POINT, type BimElement, type Command, type Vec2 } from "@permitzip/bim-kernel";
import { contribute, definePack, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";

interface Shaft { readonly id: string; readonly kind: "zz.shaft"; readonly hostId: string; readonly position: Vec2; readonly size: Vec2 }

const PACK = definePack({ id: "zz", name: "ZZ shafts", version: "1.0.0", kernel: "^1.11.0" }, [
  contribute(ELEMENT_KIND_POINT, [{
    kind: "zz.shaft", label: "Shaft", nature: "physical",
    create: {
      placements: ["point"],
      make: (input) => {
        const host = input.values?.["zz.floor"];
        if (input.placement.kind !== "point" || typeof host !== "string") return { refused: "A shaft is placed at a point in a named floor" };
        const rec: Shaft = { id: asElementId(input.id), kind: "zz.shaft", hostId: host, position: input.placement.position, size: { x: input.size?.widthMm ?? 1200, y: input.size?.depthMm ?? 1200 } };
        return { ...rec, version: 0, authoredRev: {} } as unknown as BimElement;
      },
    },
  }]),
  contribute(HOST_VOID_POINT, [{
    kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"],
    voidOf: (el, host) => {
      const { position: { x, y }, size } = el as unknown as Shaft;
      if (host.kind !== "slab") return null;
      const [hx, hy] = [size.x / 2, size.y / 2];
      return { elementId: el.id, hostId: host.id, role: "open", profile: [{ x: x - hx, y: y - hy }, { x: x + hx, y: y - hy }, { x: x + hx, y: y + hy }, { x: x - hx, y: y + hy }] };
    },
  }]),
]);

/** Runs `fn` with the first-party add-ons and the shaft add-on installed. */
export const withShafts = <R,>(fn: () => R): R => withPackSet(PackSet.create([...FIRST_PARTY_ADDONS, PACK]), fn);

/** A shaft `id` in floor `floor`, centred at `at`, `w` x `d` mm. */
export const shaftCommand = (id: string, floor: string, level: string, at: Vec2, w: number, d: number) =>
  ({ type: "create_element", elementId: id, kind: "zz.shaft", levelId: level, values: { "zz.floor": floor }, placement: { kind: "point", position: at }, size: { widthMm: w, depthMm: d } }) as unknown as Command;
