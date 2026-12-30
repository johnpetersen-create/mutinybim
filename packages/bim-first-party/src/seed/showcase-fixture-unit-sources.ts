// SPDX-License-Identifier: Apache-2.0
import { connectionTypeOf, type Command, type ConnectionTypeEntry, type ModelState } from "@permitzip/bim-kernel";
import { DRAINAGE_UNIT_BASIS_KEY, FIXTURE_UNIT_SOURCE_SCHEDULE, SUPPLY_UNIT_BASIS_KEY, fixtureUnitBasisText } from "@permitzip/bim-pack-plumbing";

/**
 * P-148: where each fixture unit value comes from (#259), live on the building's own fixtures. The source is a made-up
 * project list, stated for the lavatories and the sinks. The sink's drainage source was given for another value, so it
 * prints "Check:". Everything else is still the starter library's value and prints "Not stated". No value changes.
 */
export const FIXTURE_UNIT_SOURCES_SHEET = "sheet-p148-fixture-unit-sources";
export const FIXTURE_UNIT_SOURCES_SCHEDULE = "sched-p148-fixture-units";
const SOURCE = { document: "Example fixture list", edition: "Rev A", method: "public use" };

function stated(model: ModelState, designator: string, drainageFor?: number): Command {
  const entry: ConnectionTypeEntry | null = connectionTypeOf(model.elements, designator);
  if (!entry) throw new Error(`P-148 needs connection type ${designator}`);
  const { wsfu_cold, wsfu_hot, wsfu_total, dfu = 0 } = entry.quantities ?? {};
  const { type: _type, ...rest } = entry;
  return {
    type: "save_connection_type",
    entry: {
      ...rest,
      [SUPPLY_UNIT_BASIS_KEY]: fixtureUnitBasisText({ ...SOURCE, table: `Sheet 1, row ${designator}`, values: { wsfu_cold, wsfu_hot, wsfu_total } }),
      [DRAINAGE_UNIT_BASIS_KEY]: fixtureUnitBasisText({ ...SOURCE, table: `Sheet 2, row ${designator}`, values: { dfu: drainageFor ?? dfu } }),
    },
  } as Command;
}

export function showcaseFixtureUnitSources(model: ModelState): readonly Command[] {
  const definition = { ...FIXTURE_UNIT_SOURCE_SCHEDULE, filters: [{ path: "room", op: "present" as const }], display: { textSizeMm: 2.4, emptyText: "" } };
  return [
    stated(model, "LAV"),
    stated(model, "SK1", 3),
    { type: "create_view", viewId: FIXTURE_UNIT_SOURCES_SCHEDULE, name: definition.name, viewType: "schedule", props: { discipline: "plumbing", scheduleV2: definition } },
    { type: "create_sheet", sheetId: FIXTURE_UNIT_SOURCES_SHEET, number: "P-148", name: "FIXTURE UNIT SOURCES", discipline: "plumbing", group: "Plumbing", sortOrder: 748 },
    { type: "place_viewport", viewportId: "vp-p148-fixture-units", sheetId: FIXTURE_UNIT_SOURCES_SHEET, viewId: FIXTURE_UNIT_SOURCES_SCHEDULE, center: { x: 385, y: 140 }, title: "none" },
    {
      type: "create_text_note", itemId: "note-p148", ownerId: FIXTURE_UNIT_SOURCES_SHEET, at: { x: 45, y: 270 }, width: 500, textSize: 3,
      paragraphs: [
        { runs: [{ text: "WHERE EACH FIXTURE UNIT VALUE COMES FROM", bold: true }] },
        { runs: [{ text: "The lavatories and sinks quote a made-up project list. The sink's drainage source was given for another value, so it says Check. The rest still use the starter library's values, which nobody has given a source for." }] },
        { runs: [{ text: "A stated source is what someone entered. Nothing here compares it with a code table." }] },
        { runs: [{ text: "Run the example fixture-unit-sources, or call plumbing.setFixtureUnits and plumbing.fixtureUnitSources." }] },
      ],
    },
  ] as Command[];
}
