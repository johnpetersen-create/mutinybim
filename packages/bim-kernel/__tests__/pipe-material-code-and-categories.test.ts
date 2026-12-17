/** @jest-environment node */
import {
  BUILTIN_PIPE_MATERIAL_CODES,
  DEFAULT_SETTINGS,
  PIPE_FIELD_PATHS,
  VIEW_CATEGORIES,
  VIEW_CATEGORY_LABELS,
  buildViewScene,
  commandSchema,
  exampleRooftopUnit,
  executeCommand,
  fieldText,
  resolveField,
  tagLines,
  pipeMaterialShortCode,
  planCommit,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type RunSize,
} from "../src";

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-12-09T12:00:00.000Z";

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  seq += 1;
  const res = withUpgradePolicy(
    () => true,
    () =>
      planCommit(
        model,
        [],
        {
          idempotencyKey: `pmcc-${seq}`,
          baseRevision: model.revision,
          actor: { id: "tester", name: "Tester", kind: "human" },
          command,
          clientSessionId: "test",
        },
        NOW,
        [],
      ),
  );
  if (!res.ok) throw new Error(`${command.type} refused: ${res.error.message}`);
  return res.model;
}

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!res.ok) throw new Error(`${command.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (model.revision + 1) as ModelState["revision"] };
}

const pipeSize = (inches: number, material: Extract<RunSize, { shape: "pipe" }>["material"], materialId?: string): RunSize => ({
  shape: "pipe",
  nominalMm: inches * IN,
  material,
  ...(materialId ? { materialId } : {}),
});

const CW = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "Cold Water" };

function buildTestModel(): ModelState {
  let m: ModelState = {
    modelId: "pipe-code-cat-test",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = commit(m, {
    type: "route_run",
    idPrefix: "cw",
    levelId: "L1",
    domain: "pipe",
    size: pipeSize(2, "copper"),
    elevationMm: 8 * FT,
    system: CW,
    points: [
      { x: 2 * FT, y: 12 * FT },
      { x: 26 * FT, y: 12 * FT },
    ],
  });
  m = commit(m, {
    type: "route_run",
    idPrefix: "ci",
    levelId: "L1",
    domain: "pipe",
    size: pipeSize(4, "cast_iron"),
    elevationMm: -2 * FT,
    system: { id: "sys-san", kind: "sanitary", name: "Sanitary" },
    points: [
      { x: 2 * FT, y: 4 * FT },
      { x: 26 * FT, y: 4 * FT },
    ],
  });
  m = commit(m, {
    type: "place_part",
    partId: "eq-1",
    typeId: "test.rtu",
    partType: exampleRooftopUnit(),
    levelId: "L1",
    discipline: "mechanical",
    mark: "RTU-1",
    position: { x: 20 * FT, y: 8 * FT },
  });
  m = commit(m, {
    type: "create_space",
    spaces: [
      {
        spaceId: "sp-101",
        levelId: "L1",
        number: "101",
        name: "Mech Room",
        outline: [
          { x: 0, y: 0 },
          { x: 30 * FT, y: 0 },
          { x: 30 * FT, y: 18 * FT },
          { x: 0, y: 18 * FT },
        ],
      },
    ],
  });
  m = commit(m, {
    type: "create_view",
    viewId: "v-plan",
    name: "Level 1 Plan",
    viewType: "floor_plan",
    props: { level: "Level 1", scale: 48 },
    crop: { min: { x: -4 * FT, y: -4 * FT }, max: { x: 34 * FT, y: 22 * FT } },
  });
  // Explicit placed tag on the cast-iron pipe so we can verify explicit tags stay visible when run_labels is hidden.
  const ciSegId = Object.keys(m.elements).find((id) => id.startsWith("ci") && m.elements[id]?.kind === "run_segment");
  if (!ciSegId) throw new Error("missing cast-iron segment");
  m = commit(m, {
    type: "add_drawing_item",
    itemId: "tag-explicit-ci",
    ownerId: "v-plan",
    shape: "tag",
    points: [{ x: 14 * FT, y: 2 * FT }],
    tag: { elementId: ciSegId, template: "fields", fields: ["pipe.size", "pipe.material_code"], leader: true },
  });
  return m;
}

const texts = (m: ModelState, viewId = "v-plan") =>
  buildViewScene(m, viewId).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));

describe("pipe.material_code, default pipe TagStyle on auto run labels, and granular view categories", () => {
  it("resolves pipe.material_code for built-in and custom pipe materials", () => {
    expect(PIPE_FIELD_PATHS.some((p) => p.path === "pipe.material_code")).toBe(true);
    expect(BUILTIN_PIPE_MATERIAL_CODES.copper).toBe("C");
    expect(BUILTIN_PIPE_MATERIAL_CODES.cast_iron).toBe("CI");
    expect(BUILTIN_PIPE_MATERIAL_CODES.black_steel).toBe("CS");
    expect(BUILTIN_PIPE_MATERIAL_CODES.pvc).toBe("PVC");
    expect(BUILTIN_PIPE_MATERIAL_CODES.pex).toBe("PEX");
    expect(BUILTIN_PIPE_MATERIAL_CODES.cpvc).toBe("CPVC");
    expect(BUILTIN_PIPE_MATERIAL_CODES.pp_r).toBe("PP");
    expect(BUILTIN_PIPE_MATERIAL_CODES.pe).toBe("HDPE");

    expect(pipeMaterialShortCode({ shape: "pipe", nominalMm: 50.8, material: "copper" })).toBe("C");
    expect(pipeMaterialShortCode({ shape: "pipe", nominalMm: 101.6, material: "steel", materialId: "civil.dip" })).toBe("DIP");
    expect(pipeMaterialShortCode({ shape: "pipe", nominalMm: 50.8, material: "steel", materialId: "custom.stainless" })).toBe("STAI");

    const m = buildTestModel();
    const cwSegId = Object.keys(m.elements).find((id) => id.startsWith("cw") && m.elements[id]?.kind === "run_segment")!;
    const ciSegId = Object.keys(m.elements).find((id) => id.startsWith("ci") && m.elements[id]?.kind === "run_segment")!;
    expect(fieldText(m.elements, cwSegId, "pipe.material_code")).toBe("C");
    expect(fieldText(m.elements, ciSegId, "pipe.material_code")).toBe("CI");
  });

  it("uses the product designation for metric pipe tags while retaining the nominal size", () => {
    const m = buildTestModel();
    const id = Object.keys(m.elements).find((key) => key.startsWith("ci") && m.elements[key]?.kind === "run_segment")!;
    const seg = m.elements[id];
    if (seg?.kind !== "run_segment") throw new Error("missing segment");
    const spec = { elementId: seg.id, template: "fields" as const, fields: ["pipe.size"], leader: true };
    for (const material of ["pvc", "steel"] as const) {
      const pipe = { ...seg, size: pipeSize(3, material) };
      const imperial = { ...m, elements: { ...m.elements, [id]: pipe } };
      const metric = run(imperial, { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
      expect(tagLines(imperial, spec)).toEqual(['3"']);
      expect(tagLines(metric, spec)).toEqual(["DN80"]);
      expect(resolveField(metric.elements, id, "pipe.size", { unitSystem: "metric" })).toMatchObject({ value: 3, text: "DN80" });
    }
    const metricSize = (size: RunSize) => fieldText({ ...m.elements, [id]: { ...seg, size } }, id, "pipe.size", { unitSystem: "metric" });
    expect(metricSize(pipeSize(1.5, "pvc"))).toBe("DN40");
    expect(metricSize(pipeSize(13, "pvc"))).toBe('13"');
    const pvc = pipeSize(3, "pvc");
    if (pvc.shape !== "pipe") throw new Error("missing pipe");
    expect(metricSize({ ...pvc, spec: "missing_product" })).toBe('3"');
    expect(metricSize(pipeSize(3, "copper"))).toBe("DN80");
    expect(metricSize(pipeSize(3, "pvc", "custom.absent"))).toBe('3"');
    expect(metricSize(pipeSize(3, "pp_r"))).toBe("90 mm");
    expect(metricSize(pipeSize(0.5, "csst"))).toBe('½"');
  });

  it("formats automatic pipe run labels with the model's default pipe TagStyle when defined", () => {
    const base = buildTestModel();
    // Without a default pipe TagStyle, auto label uses legacy full material name ("2\" copper").
    expect(texts(base)).toContain('2" copper');

    // Add a default pipe TagStyle using {pipe.size} {pipe.material_code}.
    const styled = run(base, {
      type: "create_tag_style",
      styleId: "tst-pipe-short",
      name: "Pipe Short Code",
      lines: ["{pipe.size} {pipe.material_code}"],
      appliesTo: ["pipe"],
      defaultFor: ["pipe"],
    });

    const styledTexts = texts(styled);
    expect(styledTexts).toContain('2" C');
    expect(styledTexts).not.toContain('2" copper');
  });

  it("registers run_labels, part_marks, and space_labels and hides run_labels without hiding space labels or explicit tags", () => {
    expect(VIEW_CATEGORIES).toEqual(expect.arrayContaining(["run_labels", "part_marks", "space_labels"]));
    expect(VIEW_CATEGORY_LABELS.run_labels).toBeTruthy();
    expect(VIEW_CATEGORY_LABELS.part_marks).toBeTruthy();
    expect(VIEW_CATEGORY_LABELS.space_labels).toBeTruthy();

    const base = buildTestModel();
    const baseline = texts(base);
    expect(baseline).toContain('2" copper');
    expect(baseline).toContain("RTU-1");
    expect(baseline).toContain("MECH ROOM");
    expect(baseline).toContain("101");
    expect(baseline).toContain("CI"); // from explicit placed tag on cast-iron pipe

    // Hiding run_labels removes automatic pipe run labels while keeping part marks, room/space labels, and explicit tags.
    const noRunLabels = commit(base, {
      type: "set_view_properties",
      viewId: "v-plan",
      props: { hiddenCategories: ["run_labels"] },
    });
    const afterHideRuns = texts(noRunLabels);
    expect(afterHideRuns).not.toContain('2" copper');
    expect(afterHideRuns).toContain("RTU-1");
    expect(afterHideRuns).toContain("MECH ROOM");
    expect(afterHideRuns).toContain("101");
    expect(afterHideRuns).toContain("CI");

    // Hiding part_marks removes automatic part marks while keeping run labels and space labels.
    const noPartMarks = commit(base, {
      type: "set_view_properties",
      viewId: "v-plan",
      props: { hiddenCategories: ["part_marks"] },
    });
    const afterHideParts = texts(noPartMarks);
    expect(afterHideParts).not.toContain("RTU-1");
    expect(afterHideParts).toContain('2" copper');
    expect(afterHideParts).toContain("MECH ROOM");

    // Hiding space_labels removes room/space labels while keeping run labels and part marks.
    const noSpaceLabels = commit(base, {
      type: "set_view_properties",
      viewId: "v-plan",
      props: { hiddenCategories: ["space_labels"] },
    });
    const afterHideSpaces = texts(noSpaceLabels);
    expect(afterHideSpaces).not.toContain("MECH ROOM");
    expect(afterHideSpaces).not.toContain("101");
    expect(afterHideSpaces).toContain('2" copper');
    expect(afterHideSpaces).toContain("RTU-1");
  });
});
