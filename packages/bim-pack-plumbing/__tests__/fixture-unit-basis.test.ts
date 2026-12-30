/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #259: where each fixture unit value comes from, through edits, in a schedule's cells and in the read. */
import { evaluateScheduleV2, fieldProviderRegistry } from "@permitzip/bim-kernel";
import { buildRowSet, validateScheduleDefinition } from "@permitzip/bim-kernel/schedules";
import {
  FIXTURE_UNIT_SOURCE_SCHEDULE, PLUMBING_FIXTURE_SCHEDULE, PLUMBING_PACK_READS, PLUMBING_STARTER_CONNECTION_TYPES, fixtureUnitBasisOf, fixtureUnitBasisText, parseFixtureUnitBasis,
  type FixtureUnitBasis, type FixtureUnitKey, type FixtureUnitSourcesReport,
} from "../src";
import { FT, starter, toiletRoom, type K15Model } from "./p15-fixtures";

const SOURCE = { document: "Example fixture list", edition: "Rev A", method: "public use" };
const DRAIN: FixtureUnitBasis = { ...SOURCE, table: "Sheet 2, row LAV", values: { dfu: 1 } };
const WATER: FixtureUnitBasis = { ...SOURCE, table: "Sheet 1, row LAV", values: { wsfu_cold: 1.5, wsfu_hot: 1.5, wsfu_total: 2 } };
const lavType = () => {
  const entry = PLUMBING_STARTER_CONNECTION_TYPES.find((t) => t.designator === "LAV");
  if (!entry) throw new Error("no starter LAV");
  const { type: _type, ...rest } = entry;
  return rest;
};
/** Two lavatories on one stated type; L-2 has its own drainage value. Four closets with the starter values. */
function room(): K15Model {
  const m = toiletRoom();
  m.ok({ type: "save_connection_type", entry: { ...lavType(), supplyUnitBasis: fixtureUnitBasisText(WATER), drainageUnitBasis: fixtureUnitBasisText(DRAIN) } });
  m.place("lav-1", starter("lavatory"), 2 * FT, 10 * FT, 0, "L-1");
  m.place("lav-2", starter("lavatory"), 6 * FT, 10 * FT, 0, "L-2");
  m.ok({ type: "create_load", loads: [{ id: "lp-l2", anchor: { kind: "part", partId: "lav-2" }, connectionType: "LAV", values: { dfu: 2 }, source: { kind: "engineer", ref: "Hair wash" } }] });
  return m;
}
const reading = (m: K15Model, id: string, q: FixtureUnitKey) => {
  const el = m.head.elements[id];
  if (!el) throw new Error(`missing ${id}`);
  return fixtureUnitBasisOf(m.head.elements, el, q);
};
const read = (m: K15Model, input: unknown = {}, holds?: readonly string[]) => {
  const def = PLUMBING_PACK_READS.find((r) => r.id === "plumbing.fixture_unit_sources");
  if (!def) throw new Error("no read");
  return def.run(m.head, input, holds ? ({ holdsAll: (k: string) => holds.includes(k) } as never) : undefined) as FixtureUnitSourcesReport & { refused?: string };
};

describe("fixture unit sources", () => {
  it("tells a stated source, a fixture's own value and an unstated value apart", () => {
    const m = room();
    expect(reading(m, "lav-1", "dfu")).toEqual({ status: "stated", text: "Example fixture list Rev A, Sheet 2, row LAV, public use", value: 1, source: { ...SOURCE, table: "Sheet 2, row LAV" }, statedFor: 1 });
    expect(reading(m, "lav-1", "wsfu_hot")).toMatchObject({ status: "stated", value: 1.5, source: { table: "Sheet 1, row LAV" } });
    expect(reading(m, "lav-2", "dfu")).toMatchObject({ status: "override", value: 2, text: "Set on this fixture (engineer: Hair wash)", source: null });
    // Only the drainage value is its own.
    expect(reading(m, "lav-2", "wsfu_total")).toMatchObject({ status: "stated", value: 2 });
    expect(reading(m, "wc-1", "dfu")).toMatchObject({ status: "not_stated", text: "Not stated", source: null });
    expect(reading(m, "wc-1", "wsfu_hot")).toMatchObject({ status: "no_value", text: "" });
    expect(reading(m, "lvl-1", "dfu")).toBeNull();
  });

  it("marks a source stale when its value changes, and only that value", () => {
    const m = room();
    const { quantities, ...rest } = lavType();
    m.ok({ type: "save_connection_type", entry: { ...rest, quantities: { ...quantities, dfu: 3, wsfu_hot: undefined }, supplyUnitBasis: fixtureUnitBasisText(WATER), drainageUnitBasis: fixtureUnitBasisText(DRAIN) } });
    expect(reading(m, "lav-1", "dfu")).toMatchObject({ status: "stale", value: 3, statedFor: 1, text: expect.stringMatching(/^Check: .* was given for 1$/) });
    expect(reading(m, "lav-1", "wsfu_hot")).toMatchObject({ status: "stale", value: null, text: expect.stringMatching(/there is no value now/) });
    expect(reading(m, "lav-1", "wsfu_cold")?.status).toBe("stated");
    // Its own value drops away, so the type's applies again.
    m.ok({ type: "edit_load_point", loadId: "lp-l2", reset: ["dfu"] });
    expect(reading(m, "lav-2", "dfu")).toMatchObject({ status: "stale", value: 3 });
  });

  it("refuses a source it couldn't read back, and leaves the type as it was", () => {
    const m = room(), before = m.head;
    const save = (basis: Record<string, unknown>) => m.refused({ type: "save_connection_type", entry: { ...lavType(), ...basis } });
    expect(save({ drainageUnitBasis: "IPC 2021" })).toMatch(/Drainage fixture unit source: must read "document/);
    expect(save({ drainageUnitBasis: "List | | public | Sheet 2 | dfu=1" })).toMatch(/give its edition/);
    expect(save({ drainageUnitBasis: "List | A | public | Sheet 2 | dfu=-1" })).toMatch(/list each value once/);
    expect(save({ drainageUnitBasis: "List | A | public | Sheet 2 | dfu=" })).toMatch(/list each value once/);
    expect(save({ drainageUnitBasis: fixtureUnitBasisText(WATER) })).toMatch(/only state drainage/);
    expect(save({ supplyUnitBasis: fixtureUnitBasisText(DRAIN) })).toMatch(/only state water supply/);
    expect(m.head).toBe(before);
    expect(parseFixtureUnitBasis(fixtureUnitBasisText(WATER))).toEqual(WATER);
  });

  it("prints beside each value in its own schedule, and the fixture schedule is as it was", () => {
    const m = room();
    const ctx = { viewId: "b", revision: m.head.revision, registry: fieldProviderRegistry() };
    expect(validateScheduleDefinition(m.head, FIXTURE_UNIT_SOURCE_SCHEDULE, ctx)).toEqual([]);
    const { headings, rows } = evaluateScheduleV2(buildRowSet(m.head, FIXTURE_UNIT_SOURCE_SCHEDULE, ctx), FIXTURE_UNIT_SOURCE_SCHEDULE);
    const cell = (mark: string, heading: string) => rows.find((r) => r[headings.indexOf("MARK")] === mark)?.[headings.indexOf(heading)];
    expect([cell("L-1", "DFU"), cell("L-1", "DFU SOURCE")]).toEqual(["1.0 DFU", "Example fixture list Rev A, Sheet 2, row LAV, public use"]);
    expect([cell("L-2", "DFU"), cell("L-2", "DFU SOURCE")]).toEqual(["2.0 DFU", "Set on this fixture (engineer: Hair wash)"]);
    expect(cell("WC-1", "DFU SOURCE")).toBe("Not stated");
    expect(PLUMBING_FIXTURE_SCHEDULE.columns.some((c) => c.id.startsWith("load.basis"))).toBe(false);
  });

  it("lists every fixture for a script, and won't answer from half the model", () => {
    const m = room();
    const all = read(m);
    expect(all.rows.map((r) => r.mark)).toEqual(["L-1", "L-2", "WC-1", "WC-2", "WC-3", "WC-4"]);
    // L-1's four, and L-2's three water values; L-2's own drainage value; three on each closet.
    expect(all.counts).toEqual({ stated: 7, override: 1, stale: 0, not_stated: 12 });
    expect(all.rows[0]).toMatchObject({ id: "lav-1", connectionType: "LAV" });
    expect(read(m, { fixture_ids: ["wc-2"] }).rows).toHaveLength(1);
    expect(read(m, { fixture_ids: ["nope"] }).refused).toBe("Not a fixture or a load point: nope.");
    expect(read(m, { extra: 1 }).refused).toMatch(/don't fit/);
    expect(read(m, {}, ["part", "part_type"]).refused).toBe("To read fixture-unit sources, include load_point, service_catalog in reads.kinds.");
  });
});
