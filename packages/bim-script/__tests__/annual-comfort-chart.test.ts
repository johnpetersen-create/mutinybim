// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, gatedRecordFeatures } from "@permitzip/bim-kernel";
import { ANNUAL_COMFORT_SOURCE, comfortCommands, comfortRequests } from "@permitzip/bim-pack-thermal";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, charts, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();
const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

it("expands a saved annual chart through charts.update, prints only typed rows, then saves both rooms", async () => {
  const log = twoLevels("expand-comfort");
  async function run(action: (ctx: ScriptContext) => void) {
    const script = defineScript({ kind: "layout", reads: { all: true }, run: action });
    const slice = sliceModel(log.head, script.manifest.reads, [], features);
    const result = await runScript(script, { slice, values: {}, scriptHash: "sha256:comfort" });
    if (result.kind !== "edits") throw Error("Expected chart edits");
    for (const batch of result.batches) log.ok(batch);
  }
  const rooms: { id: string; label: string; initialPercent: number }[] = [];
  let viewId = "";
  function spec(count: number) {
    return {
      data: { source: "thermal.annual_comfort", params: { rooms: rooms.slice(0, count), limitF: 76 } },
      layers: [{ mark: "bar" as const, fields: { x: "room", y: "time" } }],
    };
  }
  await run(ctx => {
    for (const [i, label] of ["Studio", "Office"].entries()) {
      const id = building.space(ctx, {
        level: "L1", number: String(i + 1), name: label,
        outline: [[0, 0], [20, 0], [20, 20], [0, 20]].map(([x = 0, y = 0]) => ({ x: units.ft(i * 22 + x), y: units.ft(y) })),
      });
      rooms.push({ id, label, initialPercent: i ? 7 : 12 });
    }
    viewId = charts.create(ctx, { name: "Comfort", ...spec(1) });
  });
  const zones = new Map(rooms.map(r => [r.label, asElementId(r.id)]));
  function save(count: number) {
    const requests = comfortRequests(log.head, zones, []);
    expect(requests).toHaveLength(count);
    const annualComfort = requests.map(r => ({ ...r, aboveHours: 2190, totalHours: 8760 }));
    const solved = { annualComfort, status: "succeeded", engineVersion: "26.1", watchedElementIds: [...zones.values()] } as const;
    for (const command of comfortCommands(log.head, solved, { ranAt: "2026-01-0" + count + "T00:00:00.000Z" })) log.ok(command);
  }
  function check(kind: string, values: number[]) {
    const view = log.head.elements[viewId];
    if (view?.kind !== "view") throw Error("No chart");
    const result = ANNUAL_COMFORT_SOURCE.read(log.head, view.props?.chart?.sources[0]?.params);
    if ("refused" in result) throw Error(result.refused);
    expect(result.status.kind).toBe(kind);
    expect(result.columns[1]?.values.values).toEqual(Float64Array.from(values));
  }
  save(1);
  check("saved", [0.25]);
  await run(ctx => charts.update(ctx, viewId, spec(2)));
  check("typed", [0.12, 0.07]);
  save(2);
  check("saved", [0.25, 0.25]);
});
