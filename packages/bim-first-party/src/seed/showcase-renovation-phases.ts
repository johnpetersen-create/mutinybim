// SPDX-License-Identifier: Apache-2.0
import { elementValues, priceQuantityDeltas, priceTakeoff, quantityDeltasBetween, type Command, type CostRate, type CostSourceDef, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";

const GROUP = "group-a1103-renovation";

/** A study beside the campus: its walls and doors stay out of the building's schedules and takeoffs. */
export const EXCLUDE_RENOVATION_PHASES = { path: "group_id", op: "not_equals", value: GROUP } as const;

/**
 * A-1103: one renovated building in two phases. A partition and a door come out in New construction, and a partition,
 * a door and an addition go in. Each view joins and cuts the walls by what stands in its phase: in Existing the walls
 * the new work will meet are whole; in New construction they are whole past the demolished partition, drawn dashed.
 */
export function showcaseRenovationPhases(): readonly Command[] {
  const sheetId = "sheet-a1103-renovation-phases";
  const groupId = GROUP;
  // Away from the campus plans and schedules, beside the door hole witness (A-1098).
  const placed = (x: number, y: number) => ({ x: 250_000 + x, y: 285_000 + y });
  const wall = (id: string, a: readonly [number, number], b: readonly [number, number], thicknessMm = 250): Command => ({
    type: "create_element", elementId: `a1103-${id}`, kind: "wall", levelId: "L1",
    placement: { kind: "line", start: placed(...a), end: placed(...b) }, size: { heightMm: 2700, thicknessMm },
  });
  const door = (id: string, mark: string, hostId: string, s: number): Command => ({
    type: "create_hosted", elementId: `a1103-${id}`, kind: "opening", openingType: "door", hostId: `a1103-${hostId}`,
    s, side: 1, mark, size: { widthMm: 900, heightMm: 2100 },
  });
  const ids = (...names: string[]) => names.map((n) => `a1103-${n}`);
  const stays = ids("south", "east", "north", "west", "stub", "door-stays");
  const goes = ids("old-partition", "door-goes");
  const added = ids("new-partition", "add-south", "add-east", "add-north", "door-new");
  const plan = (viewId: string, name: string, phaseId: string, phaseFilterId: string): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: placed(-600, -600), max: placed(11_600, 6000) },
    props: { level: "Level 1", scale: 100, discipline: "architecture", groupDisplay: { [groupId]: "show" }, phaseId, phaseFilterId },
  });
  const elevation = (viewId: string, name: string, phaseId: string, phaseFilterId: string): Command => ({
    type: "create_view", viewId, name, viewType: "elevation", crop: { min: { x: 300, y: -200 }, max: { x: 15_100, y: 2900 } },
    props: {
      scale: 125, discipline: "architecture", groupDisplay: { [groupId]: "show" }, phaseId, phaseFilterId,
      section: { start: placed(-600, -1500), end: placed(11_600, -1500), depthMm: 2000, direction: 1 },
    },
  });
  const doors = (viewId: string, name: string, phaseId: string): Command => ({
    type: "create_view", viewType: "schedule", viewId, name,
    props: {
      discipline: "architecture", phaseId, phaseFilterId: "pf-complete",
      scheduleV2: {
        name, source: { kind: "classes", classes: ["arch.door"], includeSubclasses: true },
        columns: [{ id: "mark", kind: "field", path: "mark", heading: "MARK", widthMm: 60 }],
        filters: [{ path: "group_id", op: "equals", value: groupId }],
        sort: [{ path: "mark", direction: "asc" }], groups: [], grandTotals: false, itemize: true,
        presentation: { kind: "list" }, display: { textSizeMm: 2.4, emptyText: "NONE" },
      },
    },
  });
  return [
    { type: "create_group", groupId, name: "A-1103 Renovation Phases", defaultVisibility: "hide" },
    wall("south", [0, 0], [9000, 0]),
    wall("east", [9000, 0], [9000, 5000]),
    wall("north", [9000, 5000], [0, 5000]),
    wall("west", [0, 5000], [0, 0]),
    wall("old-partition", [6000, 0], [6000, 5000], 150),
    // It stops on the partition coming out, so its end closes there.
    wall("stub", [6000, 2500], [9000, 2500], 150),
    wall("new-partition", [3000, 0], [3000, 5000], 150),
    wall("add-south", [9000, 0], [11_000, 0]),
    wall("add-east", [11_000, 0], [11_000, 5000]),
    wall("add-north", [11_000, 5000], [9000, 5000]),
    door("door-stays", "D-RENO-A", "south", 4500),
    door("door-goes", "D-RENO-B", "north", 4500),
    door("door-new", "D-RENO-C", "south", 1500),
    { type: "set_element_phases", ids: stays, phaseCreated: "phase-existing" },
    { type: "set_element_phases", ids: goes, phaseCreated: "phase-existing", phaseDemolished: "phase-new" },
    { type: "set_element_phases", ids: added, phaseCreated: "phase-new" },
    { type: "assign_elements_to_group", groupId, ids: [...stays, ...goes, ...added] },
    plan("view-a1103-existing", "Existing", "phase-existing", "pf-all"),
    plan("view-a1103-demolition", "Demolition", "phase-new", "pf-existing-demo"),
    plan("view-a1103-new", "New construction", "phase-new", "pf-complete"),
    doors("view-a1103-doors-before", "Existing doors", "phase-existing"),
    doors("view-a1103-doors-after", "Doors after renovation", "phase-new"),
    elevation("view-a1103-existing-south", "Existing: south elevation", "phase-existing", "pf-all"),
    elevation("view-a1103-new-south", "New construction: south elevation", "phase-new", "pf-complete"),
    {
      type: "create_sheet", sheetId, number: "A-1103", name: "RENOVATION BY PHASE", discipline: "architecture",
      group: "Architectural", sortOrder: 1103, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1103-phases", ownerId: sheetId, at: { x: 22, y: 20 },
      width: 310, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "WALLS JOIN BY WHAT STANDS IN EACH VIEW'S PHASE", bold: true }] },
        { runs: [{ text: "Existing: no gaps, open corners or door holes where new work will go." }] },
        { runs: [{ text: "Demolition: the partition and door D-RENO-B coming out are dashed. The walls that stay run whole past them." }] },
        { runs: [{ text: "New construction: the new partition and addition join the existing walls, and D-RENO-C cuts the south wall." }] },
        { runs: [{ text: "Run the phasing example to set up a renovation like this one." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1103-existing", sheetId, viewId: "view-a1103-existing", center: { x: 95, y: 90 }, scale: 100 },
    { type: "place_viewport", viewportId: "vp-a1103-demolition", sheetId, viewId: "view-a1103-demolition", center: { x: 250, y: 90 }, scale: 100 },
    { type: "place_viewport", viewportId: "vp-a1103-new", sheetId, viewId: "view-a1103-new", center: { x: 95, y: 178 }, scale: 100 },
    { type: "place_viewport", viewportId: "vp-a1103-existing-south", sheetId, viewId: "view-a1103-existing-south", center: { x: 234, y: 166 }, scale: 125 },
    { type: "place_viewport", viewportId: "vp-a1103-new-south", sheetId, viewId: "view-a1103-new-south", center: { x: 234, y: 216 }, scale: 125 },
    { type: "place_viewport", viewportId: "vp-a1103-doors-before", sheetId, viewId: "view-a1103-doors-before", center: { x: 55, y: 244 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-a1103-doors-after", sheetId, viewId: "view-a1103-doors-after", center: { x: 125, y: 244 }, title: "none" },
  ];
}

/**
 * The same renovation priced by phase, beside its plans: new work at normal rates, what comes out at demolition rates,
 * and what stays only counted. The door coming out has no demolition rate, so it is named and left out of the total.
 * Below the plans, the change order that marks the partition and the door for demolition: nothing is added or removed, so only
 * its demolition lines show it. Made-up rates; they stay in this function and only the printed summary reaches the sheet.
 */
export function showcaseRenovationPrice(model: ModelState): readonly Command[] {
  const party = { kind: "gc" as const, id: "showcase-renovation-estimator", label: "Showcase estimator" };
  const provenance = { ownedBy: { party: party.id }, source: "showcase-renovation", date: "2026-12-01" };
  const rate = (classId: string, measure: string, per: string, dollars: number, extra: Partial<CostRate> = {}): CostRate => ({
    classId, measure, per, unitRate: { minor: dollars * 100, currency: "USD" }, provenance, ...extra,
  });
  const source: CostSourceDef = {
    id: "showcase-renovation", party, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" },
    rates: () => [
      rate("arch.wall", "qto.length", "ft", 180),
      rate("arch.wall", "qto.length", "ft", 35, { work: "demolition" }),
      rate("arch.door", "qto.count", "ea", 2400),
    ],
  };
  // This building only: the campus around it is priced on G-901.
  const elements = Object.fromEntries(elementValues(model.elements)
    .filter((el) => el.kind === "level" || el.kind === "organization" || el.kind === "element_type" || ("groupId" in el && el.groupId === GROUP))
    .map((el) => [el.id, el]));
  const priced = priceTakeoff({ ...model, elements }, source.id, party.id, { sources: [source] });
  const goes = elementValues(elements).filter((el) => el.phaseDemolished !== undefined);
  const beforeChange = { ...elements, ...Object.fromEntries(goes.map(({ phaseDemolished: _taken, ...el }) => [el.id, el])) } as typeof elements;
  const rows = quantityDeltasBetween(beforeChange, elements, goes.map((el) => el.id), { byWork: true });
  const change = priceQuantityDeltas(rows, activePackSet(), source.id, party.id, [source]);
  const usd = (minor: number) => `$${(minor / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  const name = (code: string) => (code === "arch.wall" ? "Walls" : code === "arch.door" ? "Doors" : code);
  return [{
    type: "add_field_block", itemId: "note-a1103-price", sheetId: "sheet-a1103-renovation-phases", at: { x: 256, y: 16 }, textSize: 1.9,
    block: {
      title: "PRICED BY PHASE (MADE-UP RATES)", graphics: { maxWidthMm: 90 },
      template: [
        "Work | Item | Quantity | Cost",
        ...priced.lines.map((l) => `${l.work ? "Demolition" : "New"} | ${name(l.code)} | ${l.quantity.toLocaleString("en-US", { maximumFractionDigits: 1 })} ${l.per} | ${usd(l.amount.minor)}`),
        ...priced.noRate.map((l) => `${l.work ? "Demolition" : "New"} | ${name(l.code)} | ${l.elementCount} ea | No rate`),
        ...(priced.existing ?? []).map((l) => `Existing, stays | ${name(l.code)} | ${l.elementCount} ea | Not work`),
        `Total of priced lines | | | ${usd(priced.total.minor)}`,
      ].join("\n"),
    },
  }, {
    type: "add_field_block", itemId: "note-a1103-change-order", sheetId: "sheet-a1103-renovation-phases", at: { x: 34, y: 232 }, textSize: 1.9,
    block: {
      title: "CHANGE ORDER: TAKE OUT THE PARTITION AND DOOR (MADE-UP RATES)", graphics: { maxWidthMm: 120 },
      template: [
        "Change in quantities | Cost",
        ...change.lines.map((l) => `${l.label} | ${usd(l.amount.minor)}`),
        ...change.noRate.map((l) => `${l.label} | No rate`),
        `Total of priced lines | ${usd(change.total.minor)}`,
      ].join("\n"),
    },
  }];
}
