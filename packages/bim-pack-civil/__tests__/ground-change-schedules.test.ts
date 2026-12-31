/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, fieldProviderRegistry, type BimElement, type ModelState, type Revision, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { openSchedule } from "@permitzip/bim-kernel/schedules";
import { withPackSet } from "@permitzip/bim-pack";
import { qty } from "@permitzip/bim-units";
import { CIVIL_FIELD_PROVIDER } from "../src/fields";
import { SITE_UTILITY_PIPE_SCHEDULE, STORM_HGL_SCHEDULE } from "../src/schedules";
import { gradingSurfaceRecord } from "../src/surfaces";
import { UTILITY_MATERIAL, UTILITY_SERVICE } from "../src/utility-catalog";
import { CIVIL_SET, FT, syntheticSiteModel } from "./fixtures/synthetic-site";

const base = { version: 1, authoredRev: {} };

function ground(elevFt: number): BimElement {
  const point = (id: string, x: number, y: number) => ({ id, easting: qty("length", x, "ft"), northing: qty("length", y, "ft"), elevation: qty("length", elevFt, "ft") });
  return gradingSurfaceRecord(asElementId("gs"), {
    id: "gs", name: "Proposed", role: "proposed", linearUnit: "ft", sourceLinearUnit: "foot",
    points: [point("a", -1000, -1000), point("b", 1000, -1000), point("c", 1000, 1000), point("d", -1000, 1000)],
    faces: [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }],
  }, { levelId: "lvl-site", levelName: "Site" });
}

/** Six inch water main, crown at 95.5 ft. */
function waterMain(): ModelState {
  const records = [
    { ...base, id: "lvl-site", kind: "level", name: "Site", elevationMm: 0 },
    { ...base, id: "sys-w", kind: "mep_system", name: "Water", systemKind: UTILITY_SERVICE.water, domain: "pipe" },
    { ...base, id: "w-1", kind: "run_segment", domain: "pipe", systemId: "sys-w", levelId: "lvl-site", start: { x: 0, y: 0, z: 95.25 * FT }, end: { x: 100 * FT, y: 0, z: 95.25 * FT },
      size: { shape: "pipe", nominalMm: 152.4, material: "cast_iron", materialId: UTILITY_MATERIAL.dip }, links: {}, branches: [], flow: 0, classId: "civil.water_pipe" },
    { ...base, id: "wall", kind: "wall", levelId: "lvl-site", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 }, thickness: 100, height: 3000 },
  ];
  return { modelId: "cover", revision: 1 as Revision, elements: Object.fromEntries(records.map((r) => [r.id, r])) as unknown as ModelState["elements"], connections: [], settings: DEFAULT_SETTINGS };
}

const put = (model: ModelState, revision: number, ...els: BimElement[]): ModelState =>
  ({ ...model, revision: revision as Revision, elements: { ...model.elements, ...Object.fromEntries(els.map((e) => [e.id, e])) } });

const open = (model: ModelState, def: ScheduleDefinitionV2) => openSchedule(model, def, { viewId: "v", registry: fieldProviderRegistry(), revision: model.revision });
const cells = (session: ReturnType<typeof open>, def: ScheduleDefinitionV2, path: string) => {
  const rows = session.rows();
  const column = def.columns.find((c) => "path" in c && c.path === path);
  return column ? rows.values.get(column.id)?.values : undefined;
};

describe("an open schedule after the ground moves", () => {
  it("shows the new cover on a water main", () => withPackSet(CIVIL_SET, () => {
    const def = SITE_UTILITY_PIPE_SCHEDULE;
    const before = put(waterMain(), 1, ground(100));
    const live = open(before, def);
    expect(cells(live, def, "civil.utility_cover_status")).toEqual(["OK"]);
    const after = put(before, 2, ground(98));
    live.apply({ model: after, revision: after.revision, changedIds: ["gs"], removedIds: [] });
    expect(cells(live, def, "civil.utility_cover_status")).toEqual([expect.stringMatching(/^Shallow/)]);
    expect(cells(live, def, "civil.utility_min_cover")).toEqual(cells(open(after, def), def, "civil.utility_min_cover"));
  }));

  it("shows the new surface elevation on a storm run", () => withPackSet(CIVIL_SET, () => {
    const def = STORM_HGL_SCHEDULE;
    const before = put(syntheticSiteModel(), 100, ground(110));
    const live = open(before, def);
    const was = cells(live, def, "civil.hgl_surface_elev");
    const after = put(before, 101, ground(108));
    live.apply({ model: after, revision: after.revision, changedIds: ["gs"], removedIds: [] });
    expect(cells(live, def, "civil.hgl_surface_elev")).not.toEqual(was);
    expect(cells(live, def, "civil.hgl_surface_elev")).toEqual(cells(open(after, def), def, "civil.hgl_surface_elev"));
  }));

  it("changes no row when an unrelated wall moves", () => withPackSet(CIVIL_SET, () => {
    const def = SITE_UTILITY_PIPE_SCHEDULE;
    const before = put(waterMain(), 1, ground(100));
    const live = open(before, def);
    const wall = { ...before.elements["wall"], end: { x: 2000, y: 0 } } as BimElement;
    const after = put(before, 2, wall);
    expect(live.apply({ model: after, revision: after.revision, changedIds: ["wall"], removedIds: [] }).upserts).toEqual([]);
    for (const field of CIVIL_FIELD_PROVIDER.fields ?? []) {
      if (field.path.startsWith("civil.utility_")) expect(field.deps?.elementKinds ?? []).not.toContain("wall");
    }
  }));

  it("shows the new cover when the pipe's level moves", () => withPackSet(CIVIL_SET, () => {
    const def = SITE_UTILITY_PIPE_SCHEDULE;
    const before = put(waterMain(), 1, ground(100));
    const live = open(before, def);
    const after = put(before, 2, { ...before.elements["lvl-site"], elevationMm: 2 * FT } as BimElement);
    live.apply({ model: after, revision: after.revision, changedIds: ["lvl-site"], removedIds: [] });
    expect(cells(live, def, "civil.utility_cover_status")).toEqual([expect.stringMatching(/^Shallow/)]);
    expect(cells(live, def, "civil.utility_min_cover")).toEqual(cells(open(after, def), def, "civil.utility_min_cover"));
  }));

  it("names everything the storm and utility columns are worked out from", () => {
    const kindsOf = (path: string) => CIVIL_FIELD_PROVIDER.fields?.find((f) => f.path === path)?.deps?.elementKinds;
    expect(kindsOf("civil.hgl_surface_elev")).toEqual(expect.arrayContaining(["part", "run_segment", "run_fitting", "zone", "mep_system", "level", "civil.grading_surface", "organization"]));
    expect(kindsOf("civil.utility_min_cover")).toEqual(expect.arrayContaining(["part", "run_segment", "mep_system", "level", "civil.grading_surface", "organization"]));
  });
});
