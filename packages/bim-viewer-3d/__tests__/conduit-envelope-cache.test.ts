/**
 * @jest-environment node
 *
 * Start with no fitting families (@mutinybim-bare-kernel). A model can gain
 * an outside diameter without changing the segment or adding any classes.
 */
import { DEFAULT_SETTINGS, FITTING_FAMILY_POINT, asElementId, asRevision, type FittingFamilyRow, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks, contribute, definePack, unbindModelPacks } from "@permitzip/bim-kernel/packs";
import { elementSolids, modelSolids } from "../src/native-geometry";

const bend: FittingFamilyRow = {
  family: {
    id: "zzod.bend", name: "Test bend", smacnaType: "", domain: "conduit", fittingTypes: ["elbow"],
    shapes: ["conduit"], params: [], geometry: "radius_elbow", loss: "not_calculated", description: "Test bend",
  },
  defaults: [{ scope: "conduit", slot: "elbow_round", choice: { family: "zzod.bend" } }],
  runEnvelope: () => ({ diameterMm: 23.419, basis: "standard" }),
};

const independent: FittingFamilyRow = { family: bend.family, runEnvelope: bend.runEnvelope };
const other: FittingFamilyRow = {
  family: { ...bend.family, id: "zzod.second" },
  runEnvelope: () => ({ diameterMm: 26, basis: "upper_bound" }),
};
const nominal = 0.01905;

it.each<[string, FittingFamilyRow[], number]>([
  ["default bend", [bend], 0.023419],
  ["catalog without a bend default", [independent], 0.023419],
  ["disjoint catalogs", [independent, { ...other, runEnvelope: () => null }], 0.023419],
  ["conflicting catalogs", [bend, other], nominal],
  ["conflicting catalogs in reverse order", [other, bend], nominal],
  ["non-finite answer", [{ ...bend, runEnvelope: () => ({ diameterMm: Infinity, basis: "standard" }) }], nominal],
])("refreshes the same straight after a pack change with %s", (_label, rows, expected) => {
  const seg: RunSegment = {
    id: asElementId("way"), kind: "run_segment", version: 1, authoredRev: {},
    domain: "conduit", levelId: asElementId("L1"), systemId: asElementId("power"),
    size: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" },
    start: { x: 0, y: 0, z: 1000 }, end: { x: 3000, y: 0, z: 1000 }, flow: 0, links: {}, branches: [],
  };
  const model: ModelState = {
    modelId: "conduit-cache", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: { [seg.id]: seg }, connections: [],
  };
  const pack = definePack({ id: "zzod", name: "Test diameters", version: "1.0.0", kernel: "^1.14.0" }, [contribute(FITTING_FAMILY_POINT, rows)]);
  const width = () => modelSolids(model)[0]?.size[1];
  expect(width()).toBeCloseTo(0.01905, 6);
  bindModelPacks(model.modelId, PackSet.create([pack]));
  try {
    const fresh = elementSolids(seg, undefined, model)[0];
    expect(fresh?.size[1]).toBeCloseTo(expected, 6);
    expect(width()).toBe(fresh?.size[1]);
  } finally {
    unbindModelPacks(model.modelId);
  }
  expect(width()).toBeCloseTo(0.01905, 6);
});
