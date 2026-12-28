// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/countertop";
import { building, defineScript, runScript, sliceModel, units, type CountertopSpec, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const start: ModelState = twoLevels("countertop-kit").head;
  const slice = sliceModel(start, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1144" }, scriptHash: "sha256:countertop-kit" }));
}
const drawing = (spec: Omit<CountertopSpec, "casework" | "thickness"> & Partial<CountertopSpec>, turned = 0, second = 600) => defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    const a = (turned * Math.PI) / 180;
    const ids = [0, second].map((d, i) => building.furniture(ctx, { id: `c${i}`, category: "casework", level: "L1", at: at(Math.cos(a) * d, Math.sin(a) * d), width: mm(600), depth: mm(600), height: mm(900), rotationDeg: turned }));
    const id = building.countertop(ctx, { ...(spec.points ? {} : { casework: ids }), thickness: mm(20), ...spec });
    ctx.report("top", building.countertopReport(ctx, { ids: [id] }));
  },
});

describe("building.countertop", () => {
  it.each(["countertop", "sink cutout", "vanity top"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("building.countertop");
  });

  it("runs its example: the cutout is empty, then the sink is in it", async () => {
    const out = JSON.stringify((await run(example)).report);
    expect(out).toContain("Nothing stands in cutout 1.");
    expect(out).toContain("counter-sink");
    expect(out).toContain("0.978");
  });

  it("takes its line and height from turned cabinets, with left and right as they face along the run", async () => {
    const out = JSON.stringify((await run(drawing({ overhang: { left: mm(30), end: mm(10) } }, 90))).report);
    // 1,210 along and 630 across.
    expect(out).toContain('"grossM2":0.7623');
    expect(out).toContain('"heightMm":920');
    expect(out).toContain('"onIds":["c0","c1"]');
  });

  it("measures the strips spanning the gap between two cabinets", async () => {
    const out = await run(drawing({
      level: "L1", underside: mm(900),
      points: [at(-300, -300), at(1500, -300), at(1500, 300), at(-300, 300)],
      cutouts: [{ at: at(600, 0), width: mm(600), depth: mm(592) }],
    }, 0, 1200));
    expect(out.report?.[0]?.value).toMatchObject([{ onIds: ["c0", "c1"], furthestMm: 300 }]);
  });

  it("refuses in plain words", async () => {
    await expect(run(drawing({}, 0, 700))).rejects.toThrow(/make 2 runs, not one/);
    await expect(run(drawing({ level: "L1" }))).rejects.toThrow(/Leave out level/);
    await expect(run(drawing({ cutouts: [{ at: at(0, 0) }] }))).rejects.toThrow(/width and depth, or points/);
    await expect(run(drawing({ cutouts: [{ at: at(0, 0), width: mm(-100), depth: mm(200) }] }))).rejects.toThrow(/width and depth above 0/);
    await expect(run(drawing({ cutouts: [{ points: [at(0, 0), at(0, 100), at(100, 100)], rotationDeg: 0 }] }))).rejects.toThrow(/leave out at/);
    await expect(run(drawing({ points: [at(0, 0), at(1, 0), at(1, 1)] }))).rejects.toThrow(/give casework, or level, points and underside/);
  });
});
