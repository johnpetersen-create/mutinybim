/**
 * @jest-environment node
 *
 * A class body's run takes part in the clash check. A `KindSolidShape` run is
 * a straight run of one cross-section from `a` to `b` (a track, a shaft); the
 * lint already sweeps a run segment's section from end to end, and now sweeps
 * a class body's run the same way. On a door or window, the part of a run
 * inside the host wall is left to the wall, as for prisms: its centreline is
 * clipped to the wall box, so a duct in the wall is reported once.
 *
 * Fails on the old code: `classSolidConvexes` and the opening's outside-wall
 * pieces only read prisms, so a door whose tracks are runs had no body and the
 * duct through its track was clear.
 */
import { CLASS_POINT, CLASS_SOLIDS_POINT, hostVoidsOf, withUpgradePolicy, type ClassSolidPart, type ModelState } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { elementShape } from "../src";
import { config, engineFor, FT, IN, Model, SUPPLY } from "./fixtures";

const TRACK = { shape: "rect", width: 60, height: 100 } as const;

/**
 * A door whose tracks are runs: a level track from the wall's centreline 4 ft into the room at 8 ft,
 * on the left jamb, and a high-lift track rising from 8 ft to 10 ft over the same reach, on the right.
 */
const RUN_TRACKS = definePack({ id: "zzrt", name: "ZZ run tracks", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
  contribute(CLASS_POINT, [{ id: "zzrt.door", label: "Overhead doors with run tracks (test)", parent: "arch.door", discipline: "architecture" }]),
  contribute(CLASS_SOLIDS_POINT, [
    {
      classId: "zzrt.door",
      label: "Level and high-lift tracks",
      solids(el, ctx) {
        if (el.kind !== "opening") return null;
        const v = hostVoidsOf(ctx.elements, el.hostId).find((x) => x.elementId === el.id);
        if (!v) return null;
        const xs = v.profile.map((p) => p.x);
        const ys = v.profile.map((p) => p.y);
        const [a, b, lo] = [Math.min(...xs), Math.max(...xs), Math.min(...ys)];
        const at = ctx.floorMm + lo;
        return [
          { shape: { form: "run", a: { x: a + 30, y: 0, z: at + 8 * FT }, b: { x: a + 30, y: 4 * FT, z: at + 8 * FT }, size: TRACK, sizeMm: TRACK.width, category: "equipment", role: "equipment" } },
          { shape: { form: "run", a: { x: b - 30, y: 150, z: at + 8 * FT }, b: { x: b - 30, y: 4 * FT, z: at + 10 * FT }, size: TRACK, sizeMm: TRACK.width, category: "equipment", role: "equipment" } },
        ] satisfies ClassSolidPart[];
      },
    },
  ]),
]);

/** A 40 ft wall along x on Level 1, 200 mm thick and 12 ft high, with a 10 ft x 7 ft door D1 at its middle (jambs at 15 ft and 25 ft). */
function building(duct: ReadonlyArray<readonly [number, number]>, elevationFt: number, size = { shape: "rect", width: 12 * IN, height: 8 * IN } as const): Model {
  return withUpgradePolicy(
    () => true,
    () => {
      const m = new Model();
      m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", size: { thicknessMm: 200, heightMm: 12 * FT }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 40 * FT, y: 0 } } });
      m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "D1", hostId: "w", s: 20 * FT, side: 1, size: { widthMm: 10 * FT, heightMm: 7 * FT } });
      m.ok({ type: "set_element_class", elementIds: ["d1"], classId: "zzrt.door" });
      m.duct("sa", SUPPLY, duct, elevationFt, size);
      return m;
    },
  );
}

function hardClashes(model: ModelState) {
  return engineFor(model)
    .check({ config: config({ ruleset: "issue" }) })
    .filter((f) => f.rule === "clash-hard")
    .map((f) => [...f.elementIds].sort());
}

const levelOf = (n: string) => (n === "Level 1" ? 0 : null);

describe("a class body's run takes part in the clash check", () => {
  it("a door's run tracks are its body, from the wall's face into the room", () => {
    withPackSet(PackSet.create([RUN_TRACKS]), () => {
      const m = building([[5, 2], [35, 2]], 8);
      const door = m.head.elements.d1;
      if (!door) throw new Error("no door");
      const shape = elementShape(m.head.elements, door, levelOf);
      // The level track from the wall's face (its in-wall half is the wall's) and the whole high-lift track.
      expect(shape?.pieces()).toHaveLength(2);
      expect(shape?.box.min.y).toBeCloseTo(100, 0);
      expect(shape?.box.max.z).toBeGreaterThan(10 * FT);
    });
  });

  it("a duct across the level track 2 ft into the room is reported against the door", () => {
    withPackSet(PackSet.create([RUN_TRACKS]), () => {
      expect(hardClashes(building([[5, 2], [35, 2]], 8).head)).toEqual([["d1", "sa-s1"]]);
    });
  });

  it("a duct in the wall under the level track's in-wall half is the wall's clash alone", () => {
    withPackSet(PackSet.create([RUN_TRACKS]), () => {
      const m = building([[5, 50 / FT], [35, 50 / FT]], 8, { shape: "rect", width: 2 * IN, height: 2 * IN });
      expect(hardClashes(m.head)).toEqual([["sa-s1", "w"]]);
    });
  });

  it("the high-lift track is tested along its slope", () => {
    withPackSet(PackSet.create([RUN_TRACKS]), () => {
      // 3.5 ft into the room, crossing only the right-hand track, where it has risen to about 9'-8".
      const reach = (3.5 * FT - 150) / (4 * FT - 150);
      const trackFt = 8 + 2 * reach;
      expect(hardClashes(building([[22, 3.5], [28, 3.5]], trackFt).head)).toEqual([["d1", "sa-s1"]]);
      // At 8 ft, where the track starts, the duct passes under it.
      expect(hardClashes(building([[22, 3.5], [28, 3.5]], 8).head)).toEqual([]);
    });
  });
});

describe("swept disk clashes", () => {
  it.each([120, 121, -120, -121])("checks the outside of a 60 mm track against the wall trim tolerance at y=%i mm", y => {
    const a = { x: 15 * FT, y, z: 8 * FT }, b = { ...a, x: 25 * FT };
    const pieces = (shape: ClassSolidPart["shape"]) => withPackSet(PackSet.create([
      definePack({ id: "zzrt", name: "Round track", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
        contribute(CLASS_POINT, [{ id: "zzrt.door", label: "Round track", parent: "arch.door", discipline: "architecture" }]),
        contribute(CLASS_SOLIDS_POINT, [{ classId: "zzrt.door", label: "Track", solids: () => [{ shape }] }]),
      ]),
    ]), () => {
      const m = building([[5, 2], [35, 2]], 8).head;
      return elementShape(m.elements, m.elements.d1!, levelOf)?.pieces().length ?? 0;
    });
    // 100 mm half wall + 50 mm trim allowance. The axis alone is inside in all four cases.
    const expected = Math.abs(y) + 30 > 150 ? 1 : 0;
    const common = { category: "structure", role: "architecture" } as const;
    expect(pieces({ ...common, form: "run", a, b, size: { shape: "round", diameter: 60 }, sizeMm: 60 })).toBe(expected);
    const track = { pointsMm: [a, b], radiusMm: 30 };
    expect(pieces({ ...common, form: "swept_disk", paths: [track] })).toBe(expected);
    // A separate track in the room must not change whether the first one is trim.
    const exposed = { ...track, pointsMm: [{ ...a, y: 300 }, { ...b, y: 300 }] };
    expect(pieces({ ...common, form: "swept_disk", paths: [track, exposed] })).toBe(expected + 1);
  });

  function tracks(invalidBore = false, missingStation = false) {
    const shape = { form: "swept_disk", category: "structure", role: "architecture", paths: [
      { pointsMm: [0, 4 * FT].map(y => ({ x: 15 * FT, y, z: 8 * FT })), radiusMm: 30 },
      { pointsMm: [-50, missingStation ? NaN : 50].map(y => ({ x: 25 * FT, y, z: 8 * FT })), radiusMm: 20, innerRadiusMm: invalidBore ? 20 : 10 },
    ] } as const;
    return PackSet.create([definePack({ id: "zzrt", name: "Round tracks", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(CLASS_POINT, [{ id: "zzrt.door", label: "Round tracks", parent: "arch.door", discipline: "architecture" }]),
      contribute(CLASS_SOLIDS_POINT, [{ classId: "zzrt.door", label: "Track", solids: () => [{ shape }, { shape: { form: "mesh", category: "structure", role: "architecture",
        positionsMm: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] } }] }]),
    ])]);
  }

  it("omits a damaged set instead of reporting only its surviving sibling", () => {
    withPackSet(tracks(false, true), () => {
      const m = building([[5, 2], [35, 2]], 8).head;
      const member = { ...m.elements.d1, kind: "component" } as typeof m.elements[string];
      expect(elementShape(m.elements, member, () => 0)?.pieces().length ?? 0).toBe(0);
    });
  });
  it("reports only the exposed track, leaving the in-wall section to its host", () => {
    withPackSet(tracks(), () => {
      const m = building([[5, 2], [35, 2]], 8).head;
      const shape = elementShape(m.elements, m.elements.d1!, () => 0);
      expect(shape?.pieces()).toHaveLength(1);
      expect(shape?.box.min.y).toBeCloseTo(100, 6);
      expect(hardClashes(m)).toEqual([["d1", "sa-s1"]]);
    });
  });
  it.each([true, false])("keeps the same all-or-nothing bore rule on structural bodies (invalid %s)", invalid => {
    withPackSet(tracks(invalid), () => {
      const m = building([[5, 2], [35, 2]], 8).head;
      const member = { ...m.elements.d1, kind: "component" } as typeof m.elements[string];
      const shape = elementShape(m.elements, member, () => 0);
      expect(shape?.pieces().length ?? 0).toBe(invalid ? 0 : 2);
    });
  });
});
