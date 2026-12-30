// SPDX-License-Identifier: Apache-2.0
import { planSensorCoverage, type PlanSensorCoverageSpec } from "../src/airflow/sensor-coverage";
const spec: PlanSensorCoverageSpec = {
  maxPpmError: 50, maxRhPointError: 3, runIds: ["am","pm"],
  targets: [{ id: "a", samples: [[700,45],[900,50]] }, { id: "b", samples: [[800,45],[900,55]] }],
  sites: [
    { id: "one", xyzMm: [0,0,1200], blockers: [], samples: [[700,45],[900,50]] },
    { id: "two", xyzMm: [1,0,1200], blockers: [], samples: [[800,45],[900,55]] },
    { id: "both", xyzMm: [2,0,1200], blockers: [], samples: [[750,45],[900,52]] },
  ],
};
it("covers all times and both quantities with the fewest sensors", () => {
  expect(planSensorCoverage(spec).proposal).toEqual(["both"]);
  expect(planSensorCoverage({ ...spec, maxPpmError: 20 }).proposal).toEqual(["one","two"]);
  const gap = planSensorCoverage({ ...spec, sites: spec.sites.slice(0,1) });
  expect(gap.uncovered).toEqual(["b"]);
  expect(gap.proposal).toBeNull();
});

it("does not certify coverage from a sparse series of occupied samples", () => {
  const targets = [{ id: "desk", samples: new Array<[number, number]>(2) }];
  expect(() => planSensorCoverage({ ...spec, targets })).toThrow(/valid sample per run/);
});

it("breaks equal-size covers by sorted site IDs instead of bit mask order", () => {
  const point = (id: string, ppm: number, rh: number) => ({ id, samples: [[ppm,rh]] as const });
  const mount = (id: string, ppm: number, rh: number) => ({ ...point(id, ppm, rh), blockers: [], xyzMm: [0,0,1] as const });
  const targets = [point("1",600,40), point("2",600,60), point("3",800,40), point("4",800,60)];
  const sites = [mount("D",800,50), mount("B",700,40), mount("A",600,50), mount("C",700,60)];
  const problem = { maxPpmError: 100, maxRhPointError: 10, runIds: ["r"], targets, sites };
  expect(planSensorCoverage(problem).proposal).toEqual(["A","D"]);
  expect(planSensorCoverage({ ...problem, sites: sites.slice().reverse() }).proposal).toEqual(["A","D"]);
});

it("requires a fixed representative through every run", () => {
  const mount = (id: string, a: number, b: number) => ({
    id, blockers: [], xyzMm: [0,0,1] as const, samples: [[a,45],[b,50]] as const,
  });
  const sites = [mount("A",700,600), mount("B",900,900)];
  const result = planSensorCoverage({ ...spec, sites });
  expect(result.proposal).toBeNull();
  expect(result.uncovered).toContain("a");
});
