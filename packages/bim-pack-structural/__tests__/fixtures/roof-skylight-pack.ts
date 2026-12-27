// SPDX-License-Identifier: Apache-2.0
/**
 * A test add-on's skylight, hosted in an Architecture roof, as the kernel's
 * outside-pack test makes one (a13a): a `zz.skylight` drawn at a point,
 * naming its roof in `zz.roof`, cutting a `widthMm` x `depthMm` rectangle.
 * No first-party pack hosts a void in a roof; this stands in for one.
 */
import { asElementId, ELEMENT_KIND_POINT, HOST_VOID_POINT, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { contribute, definePack, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";

interface Skylight { readonly id: string; readonly kind: "zz.skylight"; readonly hostId: string; readonly position: Vec2; readonly size: Vec2 }

const skylight = (el: BimElement): Skylight | null => ((el.kind as string) === "zz.skylight" ? (el as unknown as Skylight) : null);

export const SKYLIGHT_PACK = definePack({ id: "zz", name: "ZZ skylights", version: "1.0.0", kernel: "^1.11.0" }, [
  contribute(ELEMENT_KIND_POINT, [{
    kind: "zz.skylight",
    label: "Skylight",
    nature: "physical",
    create: {
      placements: ["point"],
      make: (input) => {
        if (input.placement.kind !== "point") return { refused: "A skylight is placed at a point" };
        const host = input.values?.["zz.roof"];
        if (typeof host !== "string") return { refused: "A skylight sits in a roof; name the roof" };
        const rec: Skylight = { id: asElementId(input.id), kind: "zz.skylight", hostId: host, position: input.placement.position, size: { x: input.size?.widthMm ?? 1200, y: input.size?.depthMm ?? 1200 } };
        return { ...rec, version: 0, authoredRev: {} } as unknown as BimElement;
      },
    },
  }]),
  contribute(HOST_VOID_POINT, [{
    kind: "zz.skylight",
    label: "Skylight",
    hostKinds: ["architecture.roof"],
    voidOf: (el, host) => {
      const s = skylight(el);
      if (!s || (host.kind as string) !== "architecture.roof") return null;
      const { x, y } = s.position;
      const hx = s.size.x / 2;
      const hy = s.size.y / 2;
      return { elementId: asElementId(s.id), hostId: host.id, role: "fill", profile: [{ x: x - hx, y: y - hy }, { x: x + hx, y: y - hy }, { x: x + hx, y: y + hy }, { x: x - hx, y: y + hy }] };
    },
  }]),
]);

/** Runs `fn` with the first-party add-ons and the skylight add-on installed. */
export const withSkylights = <R,>(fn: () => R): R => withPackSet(PackSet.create([...FIRST_PARTY_ADDONS, SKYLIGHT_PACK]), fn);

/** A skylight `id` in roof `roof`, centred at `at`, `w` x `d` mm. */
export const skylightCommand = (id: string, roof: string, level: string, at: Vec2, w: number, d: number) =>
  ({ type: "create_element", elementId: id, kind: "zz.skylight", levelId: level, values: { "zz.roof": roof }, placement: { kind: "point", position: at }, size: { widthMm: w, depthMm: d } }) as const;
