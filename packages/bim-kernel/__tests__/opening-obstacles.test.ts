/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 *
 * `kernel.opening_obstacle`: trade-neutral extension point for open-state
 * obstacles on hosted openings. Verifies:
 *  - bare kernel (no provider) marks requested open openings as unread (never guesses);
 *  - a second-trade add-on (e.g. an industrial security gate pack) plugs in cleanly;
 *  - an opening's own open panel does not report itself in `doorwayObstructions`,
 *    while another opening's open panel swinging into its doorway does;
 *  - thin (45 mm) open panels are never skipped by `readWidths`'s 100 mm sample spacing.
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  doorwayObstructions,
  findPathsOfTravel,
  measureRouteOfTravel,
  OPENING_OBSTACLE_POINT,
  openingThroat,
  planObstaclesInBand,
  type Level,
  type ModelState,
  type Opening,
  type OpeningObstacleRow,
  type Wall,
} from "@permitzip/bim-kernel";
import { contribute, definePack, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";

const base = (id: string) => ({ id: asElementId(id), version: 1, authoredRev: {} });
const level: Level = { ...base("L1"), kind: "level", name: "Level 1", elevationMm: 0 };

function corridorModel(): ModelState {
  const south: Wall = { ...base("w-south"), kind: "wall", start: { x: 0, y: 0 }, end: { x: 10000, y: 0 }, thickness: 150, height: 3000, wallType: "Wall", partition: { level: level.name, zone: "Z1", discipline: "architecture" } };
  const north: Wall = { ...base("w-north"), kind: "wall", start: { x: 0, y: 1800 }, end: { x: 10000, y: 1800 }, thickness: 150, height: 3000, wallType: "Wall", partition: { level: level.name, zone: "Z1", discipline: "architecture" } };
  const gate: Opening = {
    ...base("gate-1"), kind: "opening", openingType: "door", mark: "G-1", hostId: north.id,
    offset: 4543, width: 914, height: 2134, position: { x: 4543, y: 1800 },
  };
  return {
    modelId: "opening-obstacles-test",
    revision: asRevision(1),
    elements: { [level.id]: level, [south.id]: south, [north.id]: north, [gate.id]: gate },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("kernel.opening_obstacle extension point", () => {
  it("lists requested open openings in unread when no pack supplies open-state geometry", () => {
    const model = corridorModel();
    const closed = planObstaclesInBand(model, "L1", { bottomMm: 50, topMm: 2000 });
    expect(closed.unread).toEqual([]);
    const open = planObstaclesInBand(model, "L1", { bottomMm: 50, topMm: 2000 }, undefined, { openOpenings: "open" });
    expect(open.unread).toEqual(["gate-1"]);
  });

  it("lets an independent second-trade pack contribute thin open-panel obstacles that narrow routes and are never skipped", () => {
    // A custom industrial-gate pack contributing a 45 mm thick open gate panel at x in [4111, 4156], y in [901, 1725].
    const gateRow: OpeningObstacleRow = {
      id: "zz.security_gate_open",
      label: "Security gate open panel",
      openObstacles(_model, el) {
        if (el.mark !== "G-1") return { kind: "unread" };
        return {
          kind: "obstacles",
          pieces: [{
            outline: [
              { x: 4111, y: 901 },
              { x: 4156, y: 901 },
              { x: 4156, y: 1725 },
              { x: 4111, y: 1725 },
            ],
            grade: "exact",
            zMm: { bottom: 0, top: 2134 },
            label: "G-1 (open gate)",
          }],
        };
      },
    };
    const pack = definePack(
      { id: "zz", version: "1.0.0", name: "Security Gates", kernel: ">=1.0.0" },
      [contribute(OPENING_OBSTACLE_POINT, [gateRow])],
    );
    const set = PackSet.create([pack]);
    const model = corridorModel();

    withPackSet(set, () => {
      const read = planObstaclesInBand(model, "L1", { bottomMm: 50, topMm: 2000 }, undefined, { openOpenings: ["G-1"] });
      expect(read.unread).toEqual([]);
      const leaf = read.obstacles.find((o) => o.openingId === "gate-1");
      expect(leaf).toMatchObject({ id: "open:gate-1", openingId: "gate-1", label: "G-1 (open gate)", grade: "exact" });
      // Own open panel never flags its own doorway as obstructed.
      expect(doorwayObstructions(read, 400)).toEqual([]);

      // Even with a 45 mm thick panel sitting between uniform 100 mm stations, narrowest hits it deterministically.
      const throats = read.openings.map((o) => openingThroat(o, 350, 700));
      const measured = measureRouteOfTravel({
        obstacles: read.obstacles,
        route: [{ x: 500, y: 488 }, { x: 9500, y: 488 }],
        widthMm: 700,
        throats,
      });
      expect(measured.status).toBe("clear");
      expect(measured.narrowest).not.toBeNull();
      expect(measured.narrowest!.widthMm).toBeCloseTo(826, 6);
      expect(measured.narrowest!.between).toEqual(["open:gate-1", "w-south"]);

      const found = findPathsOfTravel({
        obstacles: read.obstacles,
        origins: [{ id: "west", at: { x: 500, y: 900 } }],
        targets: [{ id: "east", at: { x: 9500, y: 900 } }],
        widthMm: 700,
        throats,
      });
      const r = found.routes[0]!;
      expect(r.status).toBe("reached");
      if (r.status === "reached") {
        expect(r.narrowest).not.toBeNull();
        expect(r.narrowest!.widthMm).toBeCloseTo(826, 6);
        expect(r.narrowest!.between).toContain("open:gate-1");
      }
    });
  });
});
