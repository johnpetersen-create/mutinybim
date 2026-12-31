/**
 * @jest-environment node
 *
 * The kit promises that a misspelt option stops the script. Each helper has to
 * keep that promise itself, and it is easy to forget, so this calls every
 * namespace function that takes an options object with one option nobody reads.
 * A helper that says nothing about it fails here, unless it is on the list of
 * those that didn't when this was written. That list only gets shorter.
 */
import * as kit from "../src";
import { UNCHECKED_OPTIONS } from "./support/unchecked-options";

/** The parameter names the kit uses for an options object. */
const OPTIONS_PARAM = /^(?:spec|input|opts|options|filter|changes?|patch|settings)$/;
const UNREAD = "optionNobodyReads";

/** Enough of a context to get past the ctx guard. A helper that checks its options first needs no more. */
const ctx = { edit: () => undefined, id: () => "x", report: () => undefined };

async function refusesUnreadOption(call: kit.CtxFirstKitCall, at: number): Promise<boolean> {
  const namespace = (kit as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[call.namespace];
  const before = call.params.slice(0, at).map((_, i) => (i === 0 ? ctx : "x"));
  try {
    await namespace?.[call.member]?.(...before, { [UNREAD]: 1 });
  } catch (err) {
    return err instanceof Error && err.message.includes(UNREAD);
  }
  return false;
}

/** Helpers that take an options object → whether every one of those objects is checked. */
async function probe(): Promise<ReadonlyMap<string, boolean>> {
  const out = new Map<string, boolean>();
  for (const [name, call] of kit.ctxFirstKitCalls())
    for (const [at, param] of call.params.entries())
      if (OPTIONS_PARAM.test(param)) out.set(name, (await refusesUnreadOption(call, at)) && out.get(name) !== false);
  return out;
}

describe("every kit helper refuses an option it doesn't read", () => {
  let checked: ReadonlyMap<string, boolean>;
  const listed = new Set(Object.entries(UNCHECKED_OPTIONS).flatMap(([ns, members]) => members.trim().split(/\s+/).map((m) => `${ns}.${m}`)));
  beforeAll(async () => { checked = await probe(); });

  it("looks at the helpers it means to", () => {
    expect(checked.size).toBeGreaterThan(400);
    expect(checked.get("building.wall")).toBe(true);
    expect(checked.get("equipment.place")).toBe(true);
  });

  /** To fix a name here, make `assertKnownOptions(spec, KEYS, "name")` the helper's first line (see kit-building.ts). */
  it("no helper outside the list drops an option without a word", () => {
    expect([...checked].filter(([name, ok]) => !ok && !listed.has(name)).map(([name]) => name)).toEqual([]);
  });

  it("a helper that checks its options now, or is gone, comes off the list", () => {
    expect([...listed].filter((name) => checked.get(name) !== false)).toEqual([]);
  });
});

it("checks nested Civil inputs and sheet options before reading or writing the model", () => {
  const script = ctx as unknown as kit.ScriptContext;
  const at = { x: kit.units.mm(15), y: kit.units.mm(25) };
  const block = { title: "Site yield", textSzie: kit.units.mm(4) };
  const controls = { maxFar: { fromParcel: true as const }, maxCovergePct: { value: 50, source: "test" } };
  const rain = { durationMin: 60, depth: 2, depht: 1 };
  expect(() => kit.civil.placeYieldStudy(script, "sheet", at, "parcel", { display: "metric" }, block)).toThrow(/"textSzie".*"textSize"/);
  expect(() => kit.civil.yieldStudy(script, "parcel", { display: "metric", controls })).toThrow(/"maxCovergePct".*"maxCoveragePct"/);
  expect(() => kit.civil.yieldStudy(script, "parcel", { display: "metric", unitMix: [{ name: "1BR", area: kit.units.of("area", 70, "m2"), shrae: 1 } as never] })).toThrow(/"shrae".*"share"/);
  expect(() => kit.civil.yieldStudy(script, "parcel", { display: "metric", stepBacks: [{ fromStorey: 4, insed: kit.units.m(3) } as never] })).toThrow(/"insed".*"inset"/);
  expect(() => kit.civil.yieldStudy(script, "parcel", { display: "metric", envelope: { edgs: ["front"] } as never })).toThrow(/"edgs".*"edges"/);
  expect(() => kit.civil.designStorm(script, { durationMin: 60, stepMin: 5, depths: [rain] })).toThrow(/"depht".*"depth"/);
});

it("checks casework options before reading the whole model", () => {
  const options = { elementIds: ["base"], gapUpTo: kit.units.mm(50) };
  expect(() => kit.cost.caseworkRuns(ctx as unknown as kit.ScriptContext, options)).toThrow(/"gapUpTo".*"gapsUpTo"/);
  for (const invalid of ["", "base", null, [" "], [42]]) {
    const elementIds = invalid as unknown as string[];
    expect(() => kit.cost.caseworkRuns(ctx as unknown as kit.ScriptContext, { elementIds })).toThrow(/elementIds must be a list/);
  }
});

it("names raceway pricing and inventory typos before reading the model", () => {
  const read = jest.fn();
  const script = { ...ctx, read } as unknown as kit.ScriptContext;
  const group = { segmentIds: ["run"], metric: 16, circuits: [{ id: "A", size: "12" }] };
  const alternative = { id: "east", hardwareMinor: 100, laborMinor: 200, groups: [group] };
  const spec = {
    currency: "USD", rateSource: "Test", wastePct: 5, ambientC: 30, terminalC: 60 as const, maxDropPct: 3,
    circuits: [{ id: "A", loadA: 12, breakerA: 20, volts: 120, powerFactor: 1 }],
    wire: [{ size: "12", materialMinorPerM: 20, laborMinorPerM: 5 }],
    emt: [{ metric: 16, materialMinorPerM: 30, laborMinorPerM: 10 }],
    alternatives: [alternative, { ...alternative, id: "west" }],
  };
  const compare = (change: object) => () => kit.electrical.compareRacewayCosts(script, { ...spec, ...change });
  expect(compare({ watsePct: 10 })).toThrow(/"watsePct".*"wastePct"/);
  expect(compare({ wire: [{ ...spec.wire[0], laborMinorPerFt: 15 }] })).toThrow(/wire\[0\].*"laborMinorPerFt".*"laborMinorPerM"/);
  const nested = { ...group, circuits: [{ id: "A", size: "12", sze: "14" }] };
  expect(compare({ alternatives: [alternative, { ...alternative, groups: [nested] }] })).toThrow(
    /alternatives\[1\]\.groups\[0\]\.circuits\[0\].*"sze".*"size"/,
  );
  expect(read).not.toHaveBeenCalled();
  kit.electrical.compareRacewayCosts(script, spec);
  expect(read).toHaveBeenCalledWith("electrical.raceway_cost", spec);
});

it("refuses misspelled submittal page pin options before reading the model", () => {
  const script = ctx as unknown as kit.ScriptContext;
  const badPage = { page: 1, digset: "sha384:" + "1".repeat(96) } as unknown as kit.SubmittalPagePin;
  expect(() => kit.documents.submittalLineReview(script, { submittalId: "SUB-1", lines: [{ id: "1", typeId: "T-1" }], pages: [badPage] })).toThrow(/"digset".*"digest"/);
  expect(() => kit.documents.compareSubmittalRevisions(script, {
    reviewDate: "2027-02-01",
    previous: { submittalId: "SUB-1", revision: "0", lines: [{ id: "1", typeId: "T-1" }] },
    current: { submittalId: "SUB-1", revision: "1", lines: [{ id: "1", typeId: "T-1" }], pages: [badPage] },
  })).toThrow(/"digset".*"digest"/);
});

it("refuses misspelled fallHazards options on civil.safetyZones and civil.safetyZoneSeries before reading the model", () => {
  const script = ctx as unknown as kit.ScriptContext;
  const bad = { guardHieght: kit.units.in(42), minDrop: kit.units.in(30) } as unknown as kit.SafetyZoneFallHazardsSpec;
  expect(() => kit.civil.safetyZones(script, { fallHazards: bad })).toThrow(/"guardHieght".*"guardHeight"/);
  expect(() => kit.civil.safetyZoneSeries(script, { fallHazards: bad })).toThrow(/"guardHieght".*"guardHeight"/);
});
