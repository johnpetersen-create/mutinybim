/**
 * @jest-environment node
 *
 * Verifies the native `mep.riser` field provider: registered in
 * `fieldProviderRegistry()`, exposes riser_id, service, size, levels,
 * level_range, and piece_count, and evaluates accurately through
 * `buildRowSet` / `evaluateScheduleV2`.
 */
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  evaluateScheduleV2,
  fieldProviderRegistry,
  type BimElement,
  type Level,
  type ModelState,
  type RiserSegment,
  type ScheduleDefinitionV2,
} from "../src";
import { buildRowSet } from "../src/schedules/engine";

const IN = 25.4;
const FT = 304.8;

function level(id: string, name: string, elevationMm: number): Level {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "level",
    name,
    elevationMm,
  };
}

function riserSeg(
  id: string,
  riserId: string,
  levelName: string,
  service: RiserSegment["service"],
  profile: RiserSegment["profile"],
): RiserSegment {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "riser_segment",
    partition: { level: levelName, zone: "main", discipline: "mechanical" },
    riserId,
    service,
    position: { x: 1000, y: 2000 },
    profile,
  };
}

describe("mep.riser native schedule field provider", () => {
  it("registers riser_id, service, size, levels, level_range, and piece_count on mep.riser", () => {
    const registry = fieldProviderRegistry();
    const paths = registry.fieldsFor("mep.riser").map((f) => f.path);
    expect(paths).toEqual(
      expect.arrayContaining(["riser_id", "service", "size", "levels", "level_range", "piece_count"]),
    );
  });

  it("evaluates riser schedule columns on a multi-level model with round and rectangular risers", () => {
    const elements: Record<string, BimElement> = {
      "lvl-1": level("lvl-1", "Level 1", 0),
      "lvl-2": level("lvl-2", "Level 2", 12 * FT),
      "lvl-3": level("lvl-3", "Level 3", 24 * FT),
      "r-air-1": riserSeg("r-air-1", "SA-R1", "Level 1", "air", { shape: "rect", width: 24 * IN, height: 14 * IN }),
      "r-air-2": riserSeg("r-air-2", "SA-R1", "Level 2", "air", { shape: "rect", width: 24 * IN, height: 14 * IN }),
      "r-air-3": riserSeg("r-air-3", "SA-R1", "Level 3", "air", { shape: "rect", width: 24 * IN, height: 14 * IN }),
      "r-spr-1": riserSeg("r-spr-1", "FP-R1", "Level 1", "sprinkler", { shape: "round", diameter: 4 * IN }),
    };
    const model: ModelState = {
      modelId: "riser-schedule-test",
      revision: asRevision(1),
      elements,
      connections: [],
      settings: DEFAULT_SETTINGS,
    };

    const def: ScheduleDefinitionV2 = {
      name: "MEP Riser Schedule",
      source: { kind: "classes", classes: ["mep.riser"], includeSubclasses: true },
      columns: [
        { id: "riser_id", kind: "field", path: "riser_id" },
        { id: "service", kind: "field", path: "service" },
        { id: "size", kind: "field", path: "size" },
        { id: "levels", kind: "field", path: "levels" },
        { id: "level_range", kind: "field", path: "level_range" },
        { id: "piece_count", kind: "field", path: "piece_count" },
      ],
      filters: [],
      sort: [{ path: "riser_id", direction: "asc" }],
      groups: [],
      grandTotals: false,
      itemize: true,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.5, emptyText: "NONE" },
    };

    const rows = buildRowSet(model, def, {
      viewId: "sched-risers",
      revision: 1,
      registry: fieldProviderRegistry(),
    });
    const evaluated = evaluateScheduleV2(rows, def);

    expect(evaluated.rows).toHaveLength(4);
    const fpRow = evaluated.rows.find((r) => r[0] === "FP-R1");
    expect(fpRow).toEqual(["FP-R1", "sprinkler", '4"Ø', "Level 1", "Level 1", "1 ea"]);

    const saRow = evaluated.rows.find((r) => r[0] === "SA-R1");
    expect(saRow).toEqual([
      "SA-R1",
      "air",
      '24"x14"',
      "Level 1, Level 2, Level 3",
      "Level 1 – Level 3",
      "3 ea",
    ]);
  });
});
