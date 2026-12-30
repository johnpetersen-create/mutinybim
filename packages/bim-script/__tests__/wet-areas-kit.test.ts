// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetSceneFor, sceneToSvg, sheetProof, withUpgradePolicy } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/wet-areas";
import { building, defineScript, resolveValues, runScript, sliceModel, units, type ScriptDefinition, type WetAreasSpec } from "../src";

beforeAll(() => installFirstPartyAddOns());
const run = (script: ScriptDefinition) => {
  const slice = sliceModel(twoLevels("wet-areas-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: resolveValues(script.manifest, {}), scriptHash: "sha256:wet-areas-kit" }));
};
const reading = (spec: unknown, reads: ScriptDefinition["manifest"]["reads"] = { all: true }) => defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => { building.wetAreas(ctx, spec as WetAreasSpec); } });

describe("building.wetAreas", () => {
  it("runs its example: the tiled wall is uncovered until it has a membrane, and the sheet agrees", async () => {
    const result = await run(example);
    if (result.kind !== "edits") throw Error("Expected the shower and its sheet");
    const [before, look, after] = (result.report ?? []).map((r) => r.value as readonly Record<string, unknown>[]);
    expect(before).toEqual([{ surface: "wet-north-1", status: "uncovered", uncoveredM2: 3 }, { surface: "wet-west-1", status: "covered", uncoveredM2: 0 }, { surface: "floor", status: "covered", uncoveredM2: 0 }]);
    expect(look?.map((r) => r.what)).toEqual(expect.arrayContaining(["joint", "open_edge", "penetration", "no_document"]));
    expect(after?.map((r) => r.status)).toEqual(["covered", "covered", "covered"]);

    const log = twoLevels("wet-areas-kit");
    withUpgradePolicy(() => true, () => { for (const batch of result.batches) log.ok(batch); });
    const sheet = Object.values(log.head.elements).find((el) => el.kind === "sheet" && el.number === "A-1184");
    if (!sheet) throw Error("Missing the sheet");
    const svg = sceneToSvg(buildSheetSceneFor(log.head, sheet.id, { projectName: "Shower" }));
    expect(svg).toContain("SAMPLE SHOWER");
    expect(svg).toContain("WALL WET-NORTH-1");
    expect(svg.match(/>COVERED<\/text>/g)).toHaveLength(3);
    expect(svg).toContain("RESULT: WITH A MEASURED GAP = 0");
    expect(sheetProof(log.head, sheet.id).findings).toEqual([]);
  });

  it("refuses an unknown option, an unknown area and a partial read", async () => {
    const area = { id: "nothing", height: units.m(2), source: "Test" };
    await expect(run(reading({ areas: [{ ...area, tile: true }] }))).rejects.toThrow(/tile/);
    await expect(run(reading({ areas: [area] }))).rejects.toThrow(/building\.wetAreas: nothing isn't a zone, room or space/);
    await expect(run(reading({ areas: [{ ...area, source: undefined }] }))).rejects.toThrow(/Say where the height for nothing comes from/);
    await expect(run(reading({ areas: [area] }, { ids: ["not-here"] }))).rejects.toThrow(/all: true/);
  });
});
