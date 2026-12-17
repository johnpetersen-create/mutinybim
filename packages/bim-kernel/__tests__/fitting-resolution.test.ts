/** @jest-environment node */
import { FITTING_FAMILY_POINT, fittingFamily, resolveFitting, resolveParams, type FittingFamily } from "../src";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "../src/packs";
import { recordPackSetReads } from "../src/packs/set";

const familyId = "zzfit.tee";
function fixture(max: number) {
  const tee = fittingFamily("pipe.water.tee");
  if (!tee) throw new Error("Missing the water tee used by this fixture");
  const family: FittingFamily = {
    ...tee,
    id: familyId,
    params: [
      { key: "offset", label: "Offset", kind: "number", unit: "mm", min: 0, max, default: 1, integer: true },
      { key: "joint", label: "Joint", kind: "choice", options: ["press", "sweat"], default: "press" },
    ],
  };
  const pack = definePack({ id: "zzfit", name: "Test fittings", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
    contribute(FITTING_FAMILY_POINT, [{ family }]),
  ]);
  return { family, set: PackSet.create([pack]) };
}

const wide = fixture(20);
const narrow = fixture(5);
const branch = {
  domain: "pipe",
  fittingType: "tee",
  ports: [{ id: "branch", position: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 }, size: { shape: "pipe", nominalMm: 25.4, material: "copper" } }],
} as const;

it("resolves the active family's limits after a pack switch and records even a warm lookup", () => {
  const run = { ...branch, family: familyId, params: { offset: 12, joint: "press" } };
  expect(resolveFitting(null, run)).toBeNull();
  withPackSet(wide.set, () => {
    const first = resolveFitting(null, run);
    expect(first?.family).toBe(wide.family);
    expect(first?.params.offset).toBe(12);
    const reads: string[] = [];
    const warm = recordPackSetReads({ note: (_, target) => reads.push(typeof target === "string" ? target : target.id) }, () => resolveFitting(null, run));
    expect(warm).toBe(first);
    expect(reads).toContain(FITTING_FAMILY_POINT.id);
    withPackSet(narrow.set, () => {
      const other = resolveFitting(null, run);
      expect(other?.family).toBe(narrow.family);
      expect(other?.params.offset).toBe(5);
    });
    expect(resolveFitting(null, run)).toEqual(first);
  });
  expect(resolveFitting(null, run)).toBeNull();
});

it("rechecks changed numbers, choices and add-on joints without letting a caller poison other reads", () => {
  withPackSet(wide.set, () => {
    const params: Record<string, number | string> = { offset: 12, joint: "press", end_type: "zzfit.custom" };
    const run = { ...branch, family: familyId, params };
    const first = resolveFitting(null, run);
    expect(first?.params).toEqual(params);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first?.params)).toBe(true);
    params.end_type = "zzfit.second";
    expect(resolveFitting(null, run)?.params.end_type).toBe("zzfit.second");
    delete params.end_type;
    expect(resolveFitting(null, run)?.params).not.toHaveProperty("end_type");
    params.joint = "sweat";
    expect(resolveFitting(null, run)?.params.joint).toBe("sweat");
    params.offset = 8.6;
    expect(resolveFitting(null, run)?.params.offset).toBe(9);
    params.offset = "100";
    params.joint = "missing";
    expect(resolveFitting(null, run)?.params).toEqual({ offset: 20, joint: "press" });
    expect(first?.params).toEqual({ offset: 12, joint: "press", end_type: "zzfit.custom" });
    expect(resolveFitting(null, { ...run, params: {} })?.params).toEqual(resolveParams(wide.family, undefined));
  });
});

it("leaves legacy fittings under the system's current default", () => {
  withPackSet(wide.set, () => {
    const choice = { family: familyId, params: { offset: 2 } };
    const system = { domain: "pipe", systemKind: "domestic_cold_water", fittingDefaults: { pipe_tee: choice } } as const;
    expect(resolveFitting(system, branch)).toMatchObject({ defaulted: true, params: { offset: 2 } });
    choice.params.offset = 4;
    expect(resolveFitting(system, branch)?.params.offset).toBe(4);
  });
});
