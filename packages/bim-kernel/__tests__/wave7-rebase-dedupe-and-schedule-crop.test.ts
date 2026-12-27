/**
 * @jest-environment node
 *
 * Wave 7 regression tests:
 * - #1069: Placed schedules never fail with `followCrop` / `keepViewportCenter`
 *   refusal when adding & removing columns on a 36" x 24" sheet.
 * - #1064: Branch merge (`threeWayMerge`), command rebase (`rebaseCommands`),
 *   and branch rebase (`computeBranchRebase`) detect and prevent duplicate or
 *   overlapping schedule views / viewports stacked on the same sheet.
 */
import {
  DEFAULT_SETTINGS,
  asBranchState,
  asElementId,
  asRevision,
  elementsOfKind,
  executeCommand,
  mergeDependencies,
  planBranchMergeInto,
  planCommit,
  rebaseCommands,
  resolveThreeWayMerge,
  threeWayMerge,
  withUpgradePolicy,
  type Actor,
  type BimElement,
  type BranchRef,
  type Changeset,
  type Command,
  type ElementId,
  type ModelState,
  type ScheduleDefinitionV2,
  type Viewport,
} from "../src/index";
import {
  InMemoryCommitStore,
  branchHistory,
  computeBranchRebase,
  computeMerge,
  storeHistory,
} from "@permitzip/bim-sync";

const ACTOR: Actor = { id: "user-1", name: "Engineer", kind: "human" };
const ARCH_D_WIDTH_MM = 36 * 25.4; // 914.4 mm
const ARCH_D_HEIGHT_MM = 24 * 25.4; // 609.6 mm

function emptyModel(modelId: string): ModelState {
  return {
    modelId,
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function runCmd(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!res.ok) throw new Error(`Command ${command.type} refused: ${res.error.message}`);
  return { ...res.model, revision: asRevision(model.revision + 1) };
}

function commitStep(
  model: ModelState,
  history: Changeset[],
  command: Command,
  key: string,
): { readonly model: ModelState; readonly history: Changeset[] } {
  const decision = withUpgradePolicy(() => true, () =>
    planCommit(model, [], {
      idempotencyKey: key,
      baseRevision: model.revision,
      actor: ACTOR,
      command,
    }),
  );
  if (!decision.ok) throw new Error(`Commit ${command.type} refused: ${decision.error.message}`);
  return {
    model: decision.model,
    history: [...history, decision.changeset],
  };
}

function lightingScheduleV2(name: string, columns: ScheduleDefinitionV2["columns"]): ScheduleDefinitionV2 {
  return {
    name,
    source: { kind: "classes", classes: ["mep.lighting_fixture"], includeSubclasses: true },
    columns,
    filters: [],
    sort: [],
    groups: [],
    grandTotals: false,
    itemize: true,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NONE" },
  };
}

describe("#1069: placed schedule editing never fails with followCrop / keepViewportCenter refusal", () => {
  const initialColumns: ScheduleDefinitionV2["columns"] = [
    { id: "mark", kind: "field", path: "mark", heading: "TYPE", widthMm: 20 },
    { id: "family", kind: "field", path: "family", heading: "MANUFACTURER", widthMm: 28 },
    { id: "type", kind: "field", path: "type", heading: "MODEL", widthMm: 28 },
    { id: "level", kind: "field", path: "level", heading: "LEVEL", widthMm: 20 },
  ];

  function modelWithEdgeSchedule(): ModelState {
    let m = emptyModel("sched-crop-test");
    m = runCmd(m, {
      type: "create_sheet",
      sheetId: "s-e201",
      number: "E-201",
      name: "Lighting Schedules",
      titleBlock: "arch_d_mutinybim",
    });
    m = runCmd(m, {
      type: "create_view",
      viewId: "v-lighting",
      name: "Lighting Fixture Schedule",
      viewType: "schedule",
      props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", initialColumns) },
    });
    // Place near the right/bottom edge of the 36" x 24" (914.4 x 609.6 mm) sheet.
    m = runCmd(m, {
      type: "place_viewport",
      viewportId: "vp-lighting",
      sheetId: "s-e201",
      viewId: "v-lighting",
      center: { x: 860, y: 540 },
    });
    return m;
  }

  test("adding 6 wide columns and removing 2 columns in ONE set_view_properties without keepViewportCenter commits cleanly", () => {
    const before = modelWithEdgeSchedule();
    const vpBefore = before.elements["vp-lighting"] as Viewport;
    expect(vpBefore.center).toEqual({ x: 860, y: 540 });

    // Remove 2 columns ("family", "type") and add 6 wide columns in one atomic command, WITHOUT keepViewportCenter.
    const nextColumns: ScheduleDefinitionV2["columns"] = [
      { id: "mark", kind: "field", path: "mark", heading: "TYPE", widthMm: 20 },
      { id: "level", kind: "field", path: "level", heading: "LEVEL", widthMm: 20 },
      { id: "col_voltage", kind: "field", path: "type", heading: "VOLTAGE", widthMm: 45 },
      { id: "col_watts", kind: "field", path: "family", heading: "INPUT WATTS", widthMm: 45 },
      { id: "col_lumens", kind: "field", path: "mark", heading: "DELIVERED LUMENS", widthMm: 50 },
      { id: "col_cct", kind: "field", path: "level", heading: "COLOR TEMP (K)", widthMm: 45 },
      { id: "col_mounting", kind: "field", path: "family", heading: "MOUNTING", widthMm: 45 },
      { id: "col_notes", kind: "field", path: "type", heading: "REMARKS", widthMm: 55 },
    ];

    const res = withUpgradePolicy(() => true, () =>
      executeCommand(before, {
        type: "set_view_properties",
        viewId: "v-lighting",
        props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", nextColumns) },
      }),
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const vpAfter = res.model.elements["vp-lighting"] as Viewport;
    expect(vpAfter.center).toEqual({ x: 860, y: 540 });
    expect(vpAfter.center.x).toBeGreaterThanOrEqual(0);
    expect(vpAfter.center.x).toBeLessThanOrEqual(ARCH_D_WIDTH_MM);
    expect(vpAfter.center.y).toBeGreaterThanOrEqual(0);
    expect(vpAfter.center.y).toBeLessThanOrEqual(ARCH_D_HEIGHT_MM);
    expect(vpAfter.size.x).toBeGreaterThan(vpBefore.size.x);

    const viewAfter = res.model.elements["v-lighting"];
    expect(viewAfter?.kind).toBe("view");
    if (viewAfter?.kind === "view") {
      expect(viewAfter.props?.scheduleV2?.columns).toHaveLength(8);
    }
  });

  test("a v2 schedule also keeps its placed centre when wider columns fit on the sheet", () => {
    const center = { x: 300, y: 200 };
    const before = runCmd(modelWithEdgeSchedule(), { type: "move_viewport", viewportId: "vp-lighting", center });
    const columns = initialColumns.map((col) => ({ ...col, widthMm: 60 }));
    const after = runCmd(before, {
      type: "set_view_properties",
      viewId: "v-lighting",
      props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", columns) },
    });
    const prior = before.elements["vp-lighting"] as Viewport;
    const next = after.elements["vp-lighting"] as Viewport;
    expect(next.size.x).toBeGreaterThan(prior.size.x);
    expect(next.center).toEqual(center);
  });

  test("edit_schedule removing 2 columns and adding 6 wide columns on an edge-placed schedule commits cleanly", () => {
    const before = modelWithEdgeSchedule();
    const res = withUpgradePolicy(() => true, () =>
      executeCommand(before, {
        type: "edit_schedule",
        viewId: "v-lighting",
        steps: [
          { op: "remove_column", columnId: "family" },
          { op: "remove_column", columnId: "type" },
          { op: "add_column", column: { id: "c1", kind: "field", path: "family", heading: "VOLTAGE", widthMm: 45 } },
          { op: "add_column", column: { id: "c2", kind: "field", path: "type", heading: "WATTS", widthMm: 45 } },
          { op: "add_column", column: { id: "c3", kind: "field", path: "mark", heading: "LUMENS", widthMm: 50 } },
          { op: "add_column", column: { id: "c4", kind: "field", path: "level", heading: "CCT", widthMm: 45 } },
          { op: "add_column", column: { id: "c5", kind: "field", path: "family", heading: "MOUNTING", widthMm: 45 } },
          { op: "add_column", column: { id: "c6", kind: "field", path: "type", heading: "NOTES", widthMm: 55 } },
        ],
      }),
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const vpAfter = res.model.elements["vp-lighting"] as Viewport;
    expect(vpAfter.center).toEqual({ x: 860, y: 540 });
    expect(vpAfter.center.x).toBeLessThanOrEqual(ARCH_D_WIDTH_MM);
  });
});

describe("#1064: detect & prevent duplicate overlapping schedules/viewports during branch merge & rebase", () => {
  const cols: ScheduleDefinitionV2["columns"] = [
    { id: "mark", kind: "field", path: "mark", heading: "TYPE", widthMm: 30 },
    { id: "type", kind: "field", path: "type", heading: "DESCRIPTION", widthMm: 80 },
    { id: "level", kind: "field", path: "level", heading: "LEVEL", widthMm: 40 },
  ];

  function baseWithSheetE201(): ModelState {
    let m = emptyModel("dedupe-test");
    m = runCmd(m, {
      type: "create_sheet",
      sheetId: "s-e201",
      number: "E-201",
      name: "Electrical Schedules",
      titleBlock: "arch_d_mutinybim",
    });
    return m;
  }

  test("threeWayMerge detects duplicate schedule views & overlapping viewports independently placed on E-201", () => {
    const base = baseWithSheetE201();

    let main = runCmd(base, {
      type: "create_view",
      viewId: "v-sched-main",
      name: "Lighting Fixture Schedule",
      viewType: "schedule",
      props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", cols) },
    });
    main = runCmd(main, {
      type: "place_viewport",
      viewportId: "vp-sched-main",
      sheetId: "s-e201",
      viewId: "v-sched-main",
      center: { x: 240, y: 200 },
    });

    let branch = runCmd(base, {
      type: "create_view",
      viewId: "v-sched-branch",
      name: "Lighting Fixture Schedule",
      viewType: "schedule",
      props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", cols) },
    });
    branch = runCmd(branch, {
      type: "place_viewport",
      viewportId: "vp-sched-branch",
      sheetId: "s-e201",
      viewId: "v-sched-branch",
      center: { x: 245, y: 205 },
    });

    const at = (m: ModelState) => (id: ElementId): BimElement | null => m.elements[id] ?? null;
    const changedOnMain = [asElementId("v-sched-main"), asElementId("vp-sched-main"), asElementId("s-e201")];
    const changedOnBranch = [asElementId("v-sched-branch"), asElementId("vp-sched-branch"), asElementId("s-e201")];

    const out = threeWayMerge(at(base), at(main), at(branch), changedOnBranch, changedOnMain);

    const viewConflict = out.conflicts.find((c) => c.elementId === asElementId("v-sched-branch"));
    const vpConflict = out.conflicts.find((c) => c.elementId === asElementId("vp-sched-branch"));
    expect(viewConflict).toBeDefined();
    expect(viewConflict?.kind).toBe("duplicate_document");
    expect(viewConflict?.duplicateOfElementId).toBe(asElementId("v-sched-main"));

    expect(vpConflict).toBeDefined();
    expect(vpConflict?.kind).toBe("duplicate_document");
    expect(vpConflict?.duplicateOfElementId).toBe(asElementId("vp-sched-main"));

    // Neither the duplicate schedule view nor the duplicate viewport may be silently written.
    expect(out.writes.map((w) => w.elementId)).not.toContain(asElementId("v-sched-branch"));
    expect(out.writes.map((w) => w.elementId)).not.toContain(asElementId("vp-sched-branch"));

    // Keeping every branch record never deletes the two differently named Main ids.
    const keepBoth = resolveThreeWayMerge(at(base), at(main), at(branch), changedOnBranch, changedOnMain,
      changedOnBranch.map((elementId) => ({ elementId, choose: "theirs" as const })));
    expect(keepBoth.conflicts.filter((c) => c.kind === "duplicate_document")).toHaveLength(2);
    expect(keepBoth.writes.map((w) => w.elementId)).not.toContain(asElementId("vp-sched-branch"));
    expect(keepBoth.writes.map((w) => w.elementId)).not.toContain(asElementId("v-sched-branch"));

    const vp = asElementId("vp-sched-branch");
    const mixed = resolveThreeWayMerge(at(base), at(main), at(branch), changedOnBranch, changedOnMain, [
      { elementId: asElementId("v-sched-branch"), choose: "ours" },
      { elementId: vp, choose: "theirs" },
      { elementId: asElementId("s-e201"), choose: "ours" },
    ]);
    expect(mixed.conflicts.some((c) => c.elementId === vp)).toBe(true);
    expect(mixed.writes.map((w) => w.elementId)).not.toContain(vp);

    // Choosing "ours" resolves the duplicate cleanly without writing a second viewport.
    const resolved = resolveThreeWayMerge(at(base), at(main), at(branch), changedOnBranch, changedOnMain, [
      { elementId: asElementId("v-sched-branch"), choose: "ours" },
      { elementId: asElementId("vp-sched-branch"), choose: "ours" },
      { elementId: asElementId("s-e201"), choose: "ours" },
    ]);
    expect(resolved.conflicts).toHaveLength(0);
    expect(resolved.writes).toHaveLength(0);
  });

  describe("a view the branch took off its sheet and placed again under a new id", () => {
    const ids = (...names: string[]) => names.map((n) => asElementId(n));
    const at = (m: ModelState) => (id: ElementId): BimElement | null => m.elements[id] ?? null;
    const schedule = (m: ModelState, id: string, name: string): ModelState =>
      runCmd(m, { type: "create_view", viewId: id, name, viewType: "schedule", props: { scheduleV2: lightingScheduleV2(name, cols) } });
    const place = (m: ModelState, id: string, viewId: string, x = 240): ModelState =>
      runCmd(m, { type: "place_viewport", viewportId: id, sheetId: "s-e201", viewId, center: { x, y: 200 } });
    const remove = (m: ModelState, ...elementIds: string[]): ModelState => runCmd(m, { type: "delete_elements", ids: elementIds, policy: "cascade" });

    const base = place(schedule(baseWithSheetE201(), "v-light", "Lighting Schedule"), "vp-old", "v-light");
    const replaced = place(remove(base, "vp-old"), "vp-new", "v-light", 250);
    const changed = ids("vp-old", "vp-new", "s-e201");
    const merge = (main: ModelState, branch: ModelState, onBranch: readonly ElementId[], onMain: readonly ElementId[]) =>
      threeWayMerge(at(base), at(main), at(branch), onBranch, onMain, undefined, Object.values(main.elements));

    test("lands as one placement when Main hasn't touched the old one", () => {
      const out = merge(base, replaced, changed, []);
      expect(out.conflicts).toEqual([]);
      expect(out.writes.find((w) => w.elementId === "vp-old")?.record ?? null).toBeNull();
      expect(out.writes.find((w) => w.elementId === "vp-new")?.record).toMatchObject({ viewId: "v-light" });
    });

    test("still conflicts when Main moved the old one since, or the branch left it in place", () => {
      const moved = runCmd(base, { type: "move_viewport", viewportId: "vp-old", center: { x: 400, y: 300 } });
      const out = merge(moved, replaced, changed, ids("vp-old"));
      expect(out.conflicts.find((c) => c.elementId === "vp-new")).toMatchObject({ kind: "duplicate_document", duplicateOfElementId: "vp-old" });
      const without = merge(base, replaced, ids("vp-new"), []);
      expect(without.conflicts.find((c) => c.elementId === "vp-new")).toMatchObject({ kind: "duplicate_document", duplicateOfElementId: "vp-old" });
    });

    test("another schedule may take the spot it left", () => {
      const other = place(schedule(remove(base, "vp-old"), "v-power", "Power Schedule"), "vp-power", "v-power");
      expect(merge(base, other, ids("vp-old", "v-power", "vp-power"), []).conflicts).toEqual([]);
      expect(merge(base, other, ids("v-power", "vp-power"), []).conflicts.map((c) => c.elementId)).toEqual(["vp-power"]);
    });

    test("keeping the target's old placement in a branch merge conflicts instead of placing the view twice", () => {
      const plan = planBranchMergeInto({
        base: at(base), target: at(base), source: at(replaced), changedOnSource: ids("vp-old", "vp-new"), changedOnTarget: [],
        targetDocuments: Object.values(base.elements), resolutions: [{ elementId: asElementId("vp-old"), choose: "ours" }],
      });
      expect(plan.conflicts.find((c) => c.elementId === "vp-new")).toMatchObject({ kind: "duplicate_document", duplicateOfElementId: "vp-old" });
      expect(plan.writes.map((w) => w.elementId)).not.toContain("vp-new");
    });

    test("the new placement and the removal land together when parts are approved apart", () => {
      const out = merge(base, replaced, ids("vp-old", "vp-new"), []);
      const deps = mergeDependencies(new Map(out.writes.map((w) => [w.elementId, w.record])), { connectionsOf: () => [], targetOf: at(base) });
      expect(deps.get(asElementId("vp-new"))).toContain("vp-old");
      expect(deps.get(asElementId("vp-old"))).toContain("vp-new");
    });
  });

  test("threeWayMerge detects overlapping same-category schedule viewports even when named slightly differently", () => {
    const base = baseWithSheetE201();

    let main = runCmd(base, {
      type: "create_view",
      viewId: "v-light-main",
      name: "Lighting Schedule",
      viewType: "schedule",
      props: { scheduleV2: lightingScheduleV2("Lighting Schedule", cols) },
    });
    main = runCmd(main, {
      type: "place_viewport",
      viewportId: "vp-light-main",
      sheetId: "s-e201",
      viewId: "v-light-main",
      center: { x: 240, y: 200 },
    });

    let branch = runCmd(base, {
      type: "create_view",
      viewId: "v-light-branch",
      name: "Lighting Fixture Schedule",
      viewType: "schedule",
      props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", cols) },
    });
    branch = runCmd(branch, {
      type: "place_viewport",
      viewportId: "vp-light-branch",
      sheetId: "s-e201",
      viewId: "v-light-branch",
      center: { x: 250, y: 205 },
    });

    const at = (m: ModelState) => (id: ElementId): BimElement | null => m.elements[id] ?? null;
    const out = threeWayMerge(
      at(base),
      at(main),
      at(branch),
      [asElementId("v-light-branch"), asElementId("vp-light-branch")],
      [asElementId("v-light-main"), asElementId("vp-light-main")],
    );

    const vpConflict = out.conflicts.find((c) => c.elementId === asElementId("vp-light-branch"));
    expect(vpConflict?.kind).toBe("duplicate_document");
    expect(vpConflict?.duplicateOfElementId).toBe(asElementId("vp-light-main"));
    expect(out.writes.map((w) => w.elementId)).not.toContain(asElementId("vp-light-branch"));

    const viewportId = asElementId("vp-light-branch");
    const relocate = (x: number) => resolveThreeWayMerge(
      at(base), at(main), at(branch), [asElementId("v-light-branch"), viewportId], [],
      [{ elementId: viewportId, choose: "custom", value: { ...branch.elements[viewportId], center: { x, y: 205 } } }],
      undefined, Object.values(main.elements).values(),
    );
    expect(relocate(251).conflicts.some((c) => c.kind === "duplicate_document")).toBe(true);
    expect(relocate(650).conflicts).toHaveLength(0);
    expect(relocate(650).writes.find((w) => w.elementId === viewportId)?.record).toMatchObject({ center: { x: 650 } });
    const wrongId = resolveThreeWayMerge(
      at(base), at(main), at(branch), [asElementId("v-light-branch"), viewportId], [],
      [{ elementId: viewportId, choose: "custom", value: main.elements["vp-light-main"] }],
      undefined, Object.values(main.elements).values(),
    );
    expect(wrongId.conflicts.some((c) => c.elementId === viewportId)).toBe(true);
    expect(wrongId.writes.map((w) => w.elementId)).not.toContain(viewportId);
  });

  test("threeWayMerge allows distinct non-overlapping schedules on the same sheet without false duplicate conflicts", () => {
    const base = baseWithSheetE201();

    let main = runCmd(base, {
      type: "create_view",
      viewId: "v-light-main",
      name: "Lighting Schedule",
      viewType: "schedule",
      props: { scheduleV2: lightingScheduleV2("Lighting Schedule", cols) },
    });
    main = runCmd(main, {
      type: "place_viewport",
      viewportId: "vp-light-main",
      sheetId: "s-e201",
      viewId: "v-light-main",
      center: { x: 180, y: 200 },
    });

    const equipSchedule: ScheduleDefinitionV2 = {
      ...lightingScheduleV2("Equipment Schedule", cols),
      source: { kind: "classes", classes: ["mep.mechanical_equipment"], includeSubclasses: true },
    };
    let branch = runCmd(base, {
      type: "create_view",
      viewId: "v-equip-branch",
      name: "Equipment Schedule",
      viewType: "schedule",
      props: { scheduleV2: equipSchedule },
    });
    branch = runCmd(branch, {
      type: "place_viewport",
      viewportId: "vp-equip-branch",
      sheetId: "s-e201",
      viewId: "v-equip-branch",
      center: { x: 640, y: 200 },
    });

    const at = (m: ModelState) => (id: ElementId): BimElement | null => m.elements[id] ?? null;
    const out = threeWayMerge(
      at(base),
      at(main),
      at(branch),
      [asElementId("v-equip-branch"), asElementId("vp-equip-branch")],
      [asElementId("v-light-main"), asElementId("vp-light-main")],
    );

    expect(out.conflicts).toHaveLength(0);
    expect(out.writes.map((w) => w.elementId)).toEqual([asElementId("v-equip-branch"), asElementId("vp-equip-branch")]);
  });

  test("rebaseCommands refuses replaying create_view + place_viewport when head already placed an overlapping schedule on E-201", () => {
    const base = baseWithSheetE201();

    let head = runCmd(base, {
      type: "create_view",
      viewId: "v-main-sched",
      name: "Lighting Schedule",
      viewType: "schedule",
      props: { scheduleV2: lightingScheduleV2("Lighting Schedule", cols) },
    });
    head = runCmd(head, {
      type: "place_viewport",
      viewportId: "vp-main-sched",
      sheetId: "s-e201",
      viewId: "v-main-sched",
      center: { x: 240, y: 200 },
    });

    // Even when the branch named its schedule slightly differently, replaying place_viewport
    // on E-201 at an overlapping position must conflict instead of stacking two viewports.
    const branchCommands: Command[] = [
      {
        type: "create_view",
        viewId: "v-branch-sched",
        name: "Lighting Fixture Schedule",
        viewType: "schedule",
        props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", cols) },
      },
      {
        type: "place_viewport",
        viewportId: "vp-branch-sched",
        sheetId: "s-e201",
        viewId: "v-branch-sched",
        center: { x: 245, y: 205 },
      },
    ];

    const rebased = rebaseCommands(base, head, branchCommands, { upgradePolicy: () => true });
    expect(rebased.status).toBe("conflict");
    expect(rebased.rebasedAfter).toBeNull();
    expect(rebased.conflicts).toHaveLength(1);
    expect(rebased.conflicts[0]?.code).toBe("duplicate_document");
    expect(rebased.conflicts[0]?.commandType).toBe("place_viewport");
  });

  const makeNative: Command = {
    type: "create_view", viewId: "v-new", name: "Lighting list", viewType: "schedule",
    props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", cols) },
  };
  const placeNative: Command = {
    type: "place_viewport", viewportId: "vp-new", sheetId: "s-e201", viewId: "v-new", center: { x: 240, y: 200 },
  };
  const title = "LIGHTING   FIXTURE SCHEDULE";
  function legacy(lines = [title, "MARK | TYPE", "F1 | LED"], x = 190, ownerId = "s-e201"): Command {
    return {
      type: "create_text_note", itemId: "old-table", ownerId, at: { x, y: 194 }, width: 100,
      paragraphs: lines.map((text) => ({ runs: [{ text }] })),
    };
  }
  const removeOld: Command = { type: "delete_text_note", itemId: "old-table" };
  const otherSheet: Command = {
    type: "create_sheet", sheetId: "s-e202", number: "E-202", name: "Other", titleBlock: "arch_d_mutinybim",
  };

  test("keeping a conflicted Lighting move out of the merge still occupies its spot on the sheet", () => {
    const at = (m: ModelState) => (id: ElementId) => m.elements[id] ?? null;
    const base = runCmd(runCmd(baseWithSheetE201(), makeNative), placeNative);
    const source = runCmd(runCmd(runCmd(base,
      { type: "move_viewport", viewportId: "vp-new", center: { x: 600, y: 200 } }),
      { type: "create_view", viewId: "v-power", name: "Power", viewType: "schedule", props: { scheduleV2: lightingScheduleV2("Power", cols) } }),
      { type: "place_viewport", viewportId: "vp-power", sheetId: "s-e201", viewId: "v-power", center: { x: 240, y: 200 } });
    const target = runCmd(base, legacy(undefined, 550));
    const plan = (value?: BimElement) => planBranchMergeInto({
      base: at(base), target: at(target), source: at(source),
      changedOnSource: ["vp-new", "v-power", "vp-power"].map((id) => asElementId(id)), changedOnTarget: [asElementId("old-table")],
      targetDocuments: Object.values(target.elements),
      resolutions: [value ? { elementId: asElementId("vp-new"), choose: "custom", value } : { elementId: asElementId("vp-new"), choose: "ours" }],
    });
    const kept = plan();
    expect(kept.conflicts).toMatchObject([{ elementId: "vp-power", kind: "duplicate_document", duplicateOfElementId: "vp-new" }]);
    expect(kept.writes.map((w) => w.elementId)).not.toContain("vp-power");
    const relocated = runCmd(source, { type: "move_viewport", viewportId: "vp-new", center: { x: 600, y: 500 } });
    const moved = plan(relocated.elements["vp-new"]);
    expect(moved.conflicts).toEqual([]);
    expect(moved.writes.map((w) => w.elementId)).toEqual(expect.arrayContaining(["vp-power", "vp-new"]));
  });

  test("replay detects mixed schedule copies in both directions, but permits an explicit replacement in either order", () => {
    const base = baseWithSheetE201();
    const head = runCmd(base, legacy());
    const native = runCmd(runCmd(base, makeNative), placeNative);
    const opts = { upgradePolicy: () => true };
    const blocked = rebaseCommands(base, head, [makeNative, placeNative], opts);
    expect(blocked.rebasedAfter).toBeNull();
    expect(blocked.conflicts).toMatchObject([{
      code: "duplicate_document", commandType: "place_viewport", stepIndex: 1, elementIds: ["vp-new", "old-table"],
    }]);
    expect(rebaseCommands(base, native, [legacy()], opts).conflicts).toMatchObject([{
      code: "duplicate_document", commandType: "create_text_note", elementIds: ["old-table", "vp-new"],
    }]);
    const block: Command = {
      type: "add_field_block", itemId: "static", sheetId: "s-e201", at: { x: 200, y: 200 },
      block: { title, template: "MARK | TYPE\nF1 | LED" },
    };
    expect(rebaseCommands(base, native, [block], opts).conflicts[0]?.elementIds).toEqual(["static", "vp-new"]);
    for (const steps of [[removeOld, makeNative, placeNative], [makeNative, placeNative, removeOld]]) {
      const result = rebaseCommands(head, runCmd(head, otherSheet), steps, opts);
      expect(result.status).toBe("rebased");
      expect(result.rebasedAfter?.elements["vp-new"]).toBeDefined();
    }
  });

  test("matching requires a table, the same printed title, the same sheet and overlapping paper bounds", () => {
    const base = runCmd(baseWithSheetE201(), otherSheet);
    for (const note of [
      legacy([title, "General notes"]), legacy(["Other schedule", "A | B", "1 | 2"]),
      legacy(undefined, 550), legacy(undefined, 190, "s-e202"),
    ]) {
      const result = rebaseCommands(base, runCmd(base, note), [makeNative, placeNative], { upgradePolicy: () => true });
      expect(result.status).toBe("rebased");
    }
  });

  test("merge and rebase check unchanged pre-fork tables, honor deletions on either side and reject keeping both", async () => {
    const sheet = commitStep(emptyModel("mixed"), [], {
      type: "create_sheet", sheetId: "s-e201", number: "E-201", name: "Schedules", titleBlock: "arch_d_mutinybim",
    }, "mixed-sheet");
    const fork = commitStep(sheet.model, sheet.history, legacy(), "mixed-legacy");
    const branch: BranchRef = {
      branchId: "br", modelId: "mixed~br", baseModelId: "mixed", baseRevision: fork.model.revision,
      name: "Migration", createdBy: ACTOR.id, createdAt: "2026-12-14T12:00:00.000Z", state: "open",
    };
    const view = commitStep(asBranchState(fork.model, branch.modelId), [], makeNative, "mixed-create");
    const vp = commitStep(view.model, view.history, placeNative, "mixed-place");
    const main = commitStep(fork.model, fork.history, otherSheet, "mixed-other");
    function sides(m = main, b = vp) {
      const mainHistory = storeHistory(new InMemoryCommitStore(m.model, m.history));
      return {
        branch, mainHistory, branchHistory: branchHistory(branch, new InMemoryCommitStore(b.model, b.history), mainHistory),
        branchHead: b.model, branchHeadModel: b.model, mainHeadModel: m.model, actor: ACTOR, upgradePolicy: () => true,
      };
    }
    const snapshot = { responsibilities: [], approvals: [], leads: [], rules: {} };
    const collision = [{ elementId: "vp-new", kind: "duplicate_document", duplicateOfElementId: "old-table" }];
    const merged = await computeMerge(sides(), snapshot);
    expect(merged.preview.conflicts).toMatchObject(collision);
    expect(merged.writes.has(asElementId("vp-new"))).toBe(false);
    expect((await computeBranchRebase(sides())).conflicts).toMatchObject(collision);
    expect((await computeBranchRebase({
      ...sides(), resolutions: [{ elementId: asElementId("vp-new"), choose: "theirs" }],
    })).conflicts).toMatchObject(collision);
    for (const replacement of [
      sides(main, commitStep(vp.model, vp.history, removeOld, "remove-branch")),
      sides(commitStep(main.model, main.history, removeOld, "remove-main")),
    ]) {
      const out = await computeMerge(replacement, snapshot);
      expect(out.preview.conflicts).toHaveLength(0);
      expect(out.writes.has(asElementId("vp-new"))).toBe(true);
      expect((await computeBranchRebase(replacement)).conflicts).toHaveLength(0);
    }
  });

  test("computeBranchRebase does not stack duplicate overlapping schedule viewports on E-201 when Main already added & placed one", async () => {
    // Base Rev 1: sheet E-201 exists.
    let mainState = emptyModel("site-dedupe");
    let mainLog: Changeset[] = [];
    ({ model: mainState, history: mainLog } = commitStep(
      mainState,
      mainLog,
      {
        type: "create_sheet",
        sheetId: "s-e201",
        number: "E-201",
        name: "Electrical Schedules",
        titleBlock: "arch_d_mutinybim",
      },
      "base-sheet-e201",
    ));
    const baseRev = mainState.revision;

    // Fork branch at baseRev.
    const branchRef: BranchRef = {
      branchId: "br-lighting",
      modelId: "site-dedupe~br-lighting",
      baseModelId: "site-dedupe",
      baseRevision: baseRev,
      name: "Lighting branch",
      createdBy: ACTOR.id,
      createdAt: "2026-12-14T12:00:00.000Z",
      state: "open",
    };
    let branchState = asBranchState(mainState, branchRef.modelId);
    let branchLog: Changeset[] = [];

    // Main independently creates & places Lighting Fixture Schedule on E-201.
    ({ model: mainState, history: mainLog } = commitStep(
      mainState,
      mainLog,
      {
        type: "create_view",
        viewId: "v-main-lighting",
        name: "Lighting Fixture Schedule",
        viewType: "schedule",
        props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", cols) },
      },
      "main-create-lighting-sched",
    ));
    ({ model: mainState, history: mainLog } = commitStep(
      mainState,
      mainLog,
      {
        type: "place_viewport",
        viewportId: "vp-main-lighting",
        sheetId: "s-e201",
        viewId: "v-main-lighting",
        center: { x: 240, y: 200 },
      },
      "main-place-lighting-sched",
    ));

    // Branch independently creates & places the same Lighting Fixture Schedule on E-201.
    ({ model: branchState, history: branchLog } = commitStep(
      branchState,
      branchLog,
      {
        type: "create_view",
        viewId: "v-branch-lighting",
        name: "Lighting Fixture Schedule",
        viewType: "schedule",
        props: { scheduleV2: lightingScheduleV2("Lighting Fixture Schedule", cols) },
      },
      "branch-create-lighting-sched",
    ));
    ({ model: branchState, history: branchLog } = commitStep(
      branchState,
      branchLog,
      {
        type: "place_viewport",
        viewportId: "vp-branch-lighting",
        sheetId: "s-e201",
        viewId: "v-branch-lighting",
        center: { x: 242, y: 202 },
      },
      "branch-place-lighting-sched",
    ));

    const mainStore = new InMemoryCommitStore(mainState, mainLog);
    const branchStore = new InMemoryCommitStore(branchState, branchLog);
    const mainHist = storeHistory(mainStore);
    const branchHist = branchHistory(branchRef, branchStore, mainHist);

    // Without resolution: rebase refuses with structured duplicate_document conflicts instead of stacking two viewports.
    const blocked = await computeBranchRebase({
      branch: branchRef,
      mainHeadModel: mainState,
      branchHeadModel: branchState,
      mainHistory: mainHist,
      branchHistory: branchHist,
      actor: ACTOR,
      upgradePolicy: () => true,
    });

    expect(blocked.status).toBe("conflict");
    expect(blocked.conflicts.some((c) => c.elementId === asElementId("v-branch-lighting") && c.kind === "duplicate_document")).toBe(true);
    expect(blocked.conflicts.some((c) => c.elementId === asElementId("vp-branch-lighting") && c.kind === "duplicate_document")).toBe(true);

    // With explicit "ours" resolutions: rebase succeeds cleanly with ONLY ONE viewport on E-201.
    const resolved = await computeBranchRebase({
      branch: branchRef,
      mainHeadModel: mainState,
      branchHeadModel: branchState,
      mainHistory: mainHist,
      branchHistory: branchHist,
      actor: ACTOR,
      upgradePolicy: () => true,
      resolutions: [
        { elementId: asElementId("v-branch-lighting"), choose: "ours" },
        { elementId: asElementId("vp-branch-lighting"), choose: "ours" },
        { elementId: asElementId("s-e201"), choose: "ours" },
      ],
    });

    expect(resolved.status).toBe("rebased");
    if (resolved.status !== "rebased") return;
    const liveViewportsOnE201 = elementsOfKind(resolved.model.elements, "viewport").filter(
      (vp) => !vp.deleted && vp.sheetId === asElementId("s-e201"),
    );
    expect(liveViewportsOnE201).toHaveLength(1);
    expect(liveViewportsOnE201[0]?.id).toBe(asElementId("vp-main-lighting"));
  });
});
