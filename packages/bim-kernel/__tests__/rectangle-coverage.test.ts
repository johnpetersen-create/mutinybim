import { measureIn } from "@permitzip/bim-units";
import { measureFloorRectangles, type RoomRectangle, type SlabRectangle } from "../src/spaces/rectangle-coverage";

const at = (minX: number, minY: number, maxX: number, maxY: number) => ({ minX, minY, maxX, maxY });
const inside = (p: { x: number; y: number }, box: ReturnType<typeof at>) =>
  box.minX < p.x && box.maxX > p.x && box.minY < p.y && box.maxY > p.y;

// Small independent integer-cell count. No production splitting or classification.
test("agrees with unit cells for overlapping slabs, owned holes and several room claims", () => {
  for (let i = 0; i < 36; i++) {
    const offset = i % 4;
    const width = 5 + Math.floor(i / 12);
    const floors: SlabRectangle[] = [
      { id: "a", outline: at(0, 0, width, 6), openings: [at(1, offset, 4, offset + 2)] },
      { id: "b", outline: at(offset, 1, 7, 7), openings: [at(4, 3, 6, 6)] },
      { id: "c", outline: at(3, 2, 8, 8), openings: i % 2 ? [at(7, 2, 8, 3)] : [] },
    ];
    const rooms: RoomRectangle[] = [
      { id: "x", ...at(0, 1, 3 + offset, 7) }, { id: "y", ...at(2, 2, 7, 5) },
      { id: "z", ...at(3, i % 3, 6, 4 + i % 3) },
    ];
    let gross = 0, net = 0, shared = 0, covered = 0, overlap = 0, unclaimed = 0;
    for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
      const probe = { x: x + 0.5, y: y + 0.5 };
      const outer = floors.filter((floor) => inside(probe, floor.outline));
      const solid = outer.filter((floor) => !floor.openings.some((hole) => inside(probe, hole)));
      const claims = rooms.filter((room) => inside(probe, room)).length;
      gross += Number(outer.length > 0);
      net += Number(solid.length > 0);
      shared += Number(solid.length > 1);
      covered += Number(solid.length > 0 && claims > 0);
      overlap += Number(solid.length > 0 && claims > 1);
      unclaimed += Number(solid.length > 0 && claims === 0);
    }
    const result = measureFloorRectangles(floors, rooms);
    expect([result.grossArea, result.netArea, result.slabOverlapArea, result.coveredArea, result.overlap.area, result.unclaimed.area]
      .map((value) => measureIn(value, "mm2"))).toEqual(
      [gross, net, shared, covered, overlap, unclaimed].map((value) => expect.closeTo(value, 9)),
    );
  }
});
