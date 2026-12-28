/**
 * @jest-environment node
 *
 * An open cut or a stockpile saved as proposed ground, then demolished in a later phase, is temporary. Plans of its
 * phase draw it. Checks of the finished design must answer as if it had never been there, whichever was added first.
 */
import { asElementId, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import { END_INVERT_KEY, START_INVERT_KEY } from "@permitzip/bim-pack/runtime";
import { CREATE_FEATURE_LINE, type FeatureLineRole } from "../src/feature-lines";
import { solveStormHydraulics } from "../src/hec22";
import { CIVIL_SITE_DIAGNOSTICS_READ, CIVIL_SITE_UTILITIES_READ } from "../src/pack-reads";
import { UTILITY_SERVICE } from "../src/utility-catalog";
import { CIVIL_SET, FT, commit, segmentOf, syntheticSiteModel } from "./fixtures/synthetic-site";

type Pt = readonly [xFt: number, yFt: number, zFt: number];

/** Finished grade: the plane through the site's three storm rims. */
const grade = (x: number, y: number): number => 99.8 + (0.2 / 150) * (x - 200) + 0.007 * y;

const ground = (id: string, [x0, x1]: readonly [number, number], [y0, y1]: readonly [number, number], z: (x: number, y: number) => number) => ({
  type: "civil.build_grading_surface", id, name: id, role: "proposed", levelId: "lvl-site", featureLineIds: [],
  spotPoints: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x = 0, y = 0]) => ({ xMm: x * FT, yMm: y * FT, elevationMm: z(x, y) * FT })),
});
// Keep the finished grade level at the pad. The storm plane itself falls back
// toward its uphill wall, which would be a real warning even without the stockpile.
const FINISH = [
  ground("gs-pad-grade", [-120, 130], [-100, 340], () => 99.8),
  ground("gs-finish", [130, 470], [-100, 340], grade),
];
/** Falls 40 % across the manhole, its pipes and the accessible stall. */
const CUT = ground("gs-cut", [150, 210], [-40, 40], (x) => 99 - 0.4 * (x - 150));
/** Flat top over the shallow water main and one side of the building pad. */
const STOCKPILE = ground("gs-stockpile", [20, 92], [-40, 60], () => 104);

const line = (id: string, role: FeatureLineRole, closed: boolean, points: readonly Pt[]) => ({
  type: CREATE_FEATURE_LINE, id, name: id, role, closed, levelId: "lvl-site",
  vertices: points.map(([x, y, z]) => ({ xMm: x * FT, yMm: y * FT, elevationMm: z * FT })),
});

/** The synthetic storm site with a stall, a pad, a water main 2.3 ft deep (3.5 ft needed) and `surfaces` in that order. */
function site(surfaces: readonly unknown[], temporary: readonly string[] = []): ModelState {
  return withPackSet(CIVIL_SET, () => {
    let m = syntheticSiteModel("c5v-temporary-ground");
    const go = (command: unknown): void => { m = commit(m, command); };
    for (const [pipe, startFt, endFt] of [["P101", 96, 95], ["P102", 95, 96.5], ["P103", 95, 94.9]] as const) {
      go({ type: "set_element_values", elementIds: [segmentOf(m, pipe)], values: { [START_INVERT_KEY]: startFt * FT, [END_INVERT_KEY]: endFt * FT } });
    }
    go(line("fl-stall", "ada_stall", false, [[152, -20, grade(152, -20)], [156, -20, grade(156, -20)]]));
    go(line("fl-pad", "building_pad", true, [[95, 0, 100.4], [120, 0, 100.4], [120, 30, 100.4], [95, 30, 100.4]]));
    go({ type: "create_phase", phaseId: "ph-dig", name: "Dig", after: "phase-existing" });
    for (const surface of surfaces) go(surface);
    if (temporary.length > 0) go({ type: "set_element_phases", ids: temporary, phaseCreated: "ph-dig", phaseDemolished: "phase-new" });
    const record = { version: 1, authoredRev: {} } as const;
    const z = (97.5 - 4 / 12) * FT;
    const water: BimElement[] = [
      { ...record, id: asElementId("sys-w"), kind: "mep_system", name: "Site Water", systemKind: UTILITY_SERVICE.water, domain: "pipe" },
      {
        ...record, id: asElementId("w-main"), kind: "run_segment", domain: "pipe", systemId: asElementId("sys-w"), levelId: asElementId("lvl-site"),
        start: { x: 30 * FT, y: 30 * FT, z }, end: { x: 80 * FT, y: 30 * FT, z }, size: { shape: "pipe", nominalMm: 8 * 25.4, material: "pvc" }, links: {}, branches: [], flow: 0,
      },
    ];
    return { ...m, elements: { ...m.elements, ...Object.fromEntries(water.map((el) => [el.id, el])) } };
  });
}

/** What the finished-design checks and reads say about the ground. */
const answers = (m: ModelState) => withPackSet(CIVIL_SET, () => ({
  findings: runPackLint(m, CIVIL_SET).filter((f) => f.rule.startsWith("civil.")).map((f) => [f.rule, f.elementIds, f.message]),
  utilities: CIVIL_SITE_UTILITIES_READ.run(m, {}),
  storm: (CIVIL_SITE_DIAGNOSTICS_READ.run(m, {}) as { cover_checks: unknown }).cover_checks,
  surfaceFt: solveStormHydraulics(m.elements).structures.map((s) => [s.id, s.surfaceElevFt]),
}));

const GROUND_RULES = ["civil.ada_slope_violation", "civil.pad_drainage_toward_building", "civil.rim_grade_mismatch", "civil.slope_too_steep"];

describe("temporary ground and the finished design", () => {
  const finished = answers(site(FINISH));

  it("starts from a site whose only ground finding is the shallow water main", () => {
    const rules = finished.findings.map(([rule]) => rule);
    expect(rules).toContain("civil.pipe_insufficient_cover");
    for (const rule of GROUND_RULES) expect(rules).not.toContain(rule);
  });

  it.each([
    ["before", [CUT, STOCKPILE, ...FINISH]],
    ["after", [...FINISH, CUT, STOCKPILE]],
  ])("a cut and a stockpile demolished in a later phase change no answer when added %s the finished grade", (_when, surfaces) => {
    expect(answers(site(surfaces, ["gs-cut", "gs-stockpile"]))).toEqual(finished);
  });

  it("control: the same two kept as lasting ground still count", () => {
    const rules = answers(site([CUT, STOCKPILE, ...FINISH])).findings.map(([rule]) => rule);
    for (const rule of GROUND_RULES) expect(rules).toContain(rule);
  });
});
