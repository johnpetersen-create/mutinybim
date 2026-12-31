/** @jest-environment node */
import { DEFAULT_SETTINGS, ZONE_BOUNDS_FEATURE, asRevision, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { checks, civil, defineScript, dryRunScript, sliceModel, units } from "../src";
import example from "../examples/site-safety-zone-moves";

const FEATURES = [...Object.values(PROTOCOL_FEATURES), ZONE_BOUNDS_FEATURE];
const READS = { levels: true, kinds: ["zone", "space", "part", "part_type", "construction_stage"] };

function emptyModel(): ModelState {
  return { modelId: "sz-script-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

describe("site-safety-zone-moves script helpers (#1541)", () => {
  it("does not report clearance when the script might be missing a zone", async () => {
    const level = executeCommand(emptyModel(), { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    if (!level.ok) throw new Error(level.error.message);
    const zone = withUpgradePolicy(() => true, () => executeCommand(level.model, {
      type: "create_zone", zoneId: "hazard", name: "Work area", purpose: "firm:site_safety",
      outline: { levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 0, y: 2000 }] },
    }));
    if (!zone.ok) throw new Error(zone.error.message);
    const partial = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      async run(ctx) {
        await checks.safetyZones(ctx, {
          subject: { category: "people" },
          motion: { kind: "standing", level: "L1", at: { x: units.m(0), y: units.m(0) } },
        });
      },
    });
    await expect(dryRunScript(partial, {
      slice: sliceModel(zone.model, { levels: true }, [], FEATURES),
      values: {},
      scriptHash: "missing-zones",
    })).rejects.toThrow(/reads: \{ all: true \}/);
  });

  it("runs the site-safety-zone-moves example end to end and reports expected breaches, permits, and clearances", async () => {
    const model = emptyModel();
    const dry = await dryRunScript(example, {
      slice: sliceModel(model, { all: true }, [], FEATURES),
      values: {},
      scriptHash: "site-safety-zone-moves",
    });

    const reportChecks = dry.output.report?.find((r) => r.label === "Safety zone checks")?.value as {
      case: string;
      state: string;
      witness?: string | null;
      permitted?: string[];
      breaches?: number;
      enterMm?: number | null;
    }[];
    expect(reportChecks).toHaveLength(4);
    expect(reportChecks[0]).toMatchObject({ state: "breached", witness: "zone-excavator-tail-swing" });
    expect(reportChecks[1]).toMatchObject({ state: "clear", permitted: ["zone-excavator-tail-swing"] });
    expect(reportChecks[2]).toMatchObject({ state: "clear", breaches: 0 });
    expect(reportChecks[3]).toMatchObject({ state: "breached", witness: "zone-yard-walkway" });
    expect(reportChecks[3]!.enterMm).toBeCloseTo(2800, 0);
  }, 60_000);

  it("rejects unknown options on civil.createSafetyZone and checks.safetyZones before reading or editing", async () => {
    const model = emptyModel();
    const badCreate = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["zone"] },
      parameters: {},
      run(ctx) {
        civil.createSafetyZone(ctx, {
          name: "X",
          kind: "exclusion",
          circle: { center: { x: units.m(0), y: units.m(0) }, radius: units.m(2) },
          rules: [{ subject: "people", policy: "exclude" }],
          badOption: true,
        } as never);
      },
    });
    await expect(dryRunScript(badCreate, {
      slice: sliceModel(model, READS, [], FEATURES),
      values: {},
      scriptHash: "bad-create",
    })).rejects.toThrow(/badOption/);

    const badCheck = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["zone"] },
      parameters: {},
      async run(ctx) {
        await checks.safetyZones(ctx, {
          subject: { category: "people" },
          motion: { kind: "standing", level: "L1", at: { x: units.m(0), y: units.m(0) } },
          typoOpt: 1,
        } as never);
      },
    });
    await expect(dryRunScript(badCheck, {
      slice: sliceModel(model, READS, [], FEATURES),
      values: {},
      scriptHash: "bad-check",
    })).rejects.toThrow(/typoOpt/);
  }, 60_000);
});

it("keeps a vehicle's actual segment records instead of a changing iterator", async () => {
  const level = executeCommand(emptyModel(), { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!level.ok) throw new Error(level.error.message);
  const m = units.m;
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, async run(ctx) {
    civil.createSafetyZone(ctx, { id: "walkway", name: "Walkway", level: "L1", kind: "pedestrian_route", outline: [{x:m(20),y:m(6)},{x:m(23),y:m(6)},{x:m(23),y:m(16)},{x:m(20),y:m(16)}], top:m(2.5), rules:[{subject:"machines",policy:"exclude"}], trigger:"always" });
    const long = [{ kind: "straight" as const, length:m(-8) }], short = [{kind:"straight" as const,length:m(-0.5)}];
    const drive = { kind:"vehicle" as const, levelId:"L1", vehicle:{wheelbase:m(3.8),maxSteerDeg:35,pieces:[{id:"body",x:[m(-1.2),m(4.6)] as const,y:[m(-1.25),m(1.25)] as const,z:[m(0.3),m(3)] as const}]}, start:{x:m(27),y:m(11),headingDeg:0}, segments:long };
    let looks = 0;
    const proxy = new Proxy(long,{ get(target,key,receiver){ if(key===Symbol.iterator) return () => (++looks <= 2 ? target : short)[Symbol.iterator](); return Reflect.get(target,key,receiver); } });
    const ask = (segments: typeof long) => checks.safetyZones(ctx,{subject:{category:"machines"},motion:{...drive,segments}});
    const actual = await ask(proxy), expected = await ask(long), shortAnswer = await ask(short);
    ctx.report("iterator control",[actual.state,expected.state,shortAnswer.state,looks]);
  } });
  const dry = await dryRunScript(script,{slice:sliceModel(level.model,{all:true},[],FEATURES),values:{},scriptHash:"safety-vehicle-iterator"});
  expect(dry.output.report?.find(r=>r.label==="iterator control")?.value).toEqual(["breached","breached","clear",0]);
});
