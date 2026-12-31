/** @jest-environment node */
import {
  contribute,
  definePack,
  installedFirstPartyPacks,
  PackSet,
  PROVISION_SET_POINT,
  runPackCalc,
  runPackLint,
  withPackSet,
  type ProvisionSetInput,
} from "@permitzip/bim-pack";
import {
  asElementId,
  asRevision,
  codeOfRecordDecision,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type CodeOfRecord,
  type Command,
  type Level,
  type ModelState,
  type Opening,
  type Room,
  type Wall,
} from "@permitzip/bim-kernel";
import {
  ARCH_SHARED_PARAM,
  IRC_2021_PROVISION_SET_ID,
  RESIDENTIAL_CALC,
  RESIDENTIAL_CODE_VOCABULARY_ID,
  RESIDENTIAL_LINT,
  RESIDENTIAL_PACK,
  RESIDENTIAL_PARAM,
  resolveResidentialThresholds,
  type DeckLedgerDetail,
} from "../src";

const FT = 304.8;
const IN = 25.4;

const basePackSet = PackSet.create([...installedFirstPartyPacks(), RESIDENTIAL_PACK]);

const LEVEL: Level = {
  id: asElementId("lv1"),
  kind: "level",
  version: 1,
  authoredRev: {},
  name: "Level 1",
  elevationMm: 0,
};

function wall(id: string, x0: number, y0: number, x1: number, y1: number, heightMm = 9 * FT): Wall {
  return {
    id: asElementId(id),
    kind: "wall",
    classId: "arch.wall",
    version: 1,
    authoredRev: {},
    start: { x: x0, y: y0 },
    end: { x: x1, y: y1 },
    thickness: 150,
    height: heightMm,
    wallType: "Exterior 2x6",
    placement: { kind: "line", levelId: LEVEL.id, start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" },
    values: { [ARCH_SHARED_PARAM.isExternal]: true },
  };
}

function room(
  id: string,
  name: string,
  widthFt: number,
  depthFt: number,
  originXFt = 0,
  values: Readonly<Record<string, string | number | boolean>> = {},
): Room {
  const x0 = originXFt * FT;
  const x1 = (originXFt + widthFt) * FT;
  const y1 = depthFt * FT;
  const outline = [
    { x: x0, y: 0 },
    { x: x1, y: 0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  return {
    id: asElementId(id),
    kind: "room",
    classId: "arch.room",
    version: 1,
    authoredRev: {},
    number: id,
    name,
    outline,
    areaSqM: widthFt * depthFt * 0.09290304,
    placement: { kind: "area", levelId: LEVEL.id, outline, offsetMm: 0, vertical: "bottom" },
    values,
  };
}

function opening(
  id: string,
  host: Wall,
  openingType: "window" | "door",
  offsetMm: number,
  widthMm: number,
  heightMm: number,
  sillMm: number,
  values: Readonly<Record<string, string | number | boolean>> = {},
): Opening {
  const len = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y);
  const tx = (host.end.x - host.start.x) / len;
  const ty = (host.end.y - host.start.y) / len;
  return {
    id: asElementId(id),
    kind: "opening",
    classId: openingType === "door" ? "arch.door" : "arch.window",
    version: 1,
    authoredRev: {},
    openingType,
    mark: id.toUpperCase(),
    hostId: host.id,
    offset: offsetMm,
    width: widthMm,
    height: heightMm,
    position: { x: host.start.x + tx * offsetMm, y: host.start.y + ty * offsetMm },
    values: { "opening.sill_mm": sillMm, ...values },
  };
}

function modelOf(elements: readonly BimElement[]): ModelState {
  return {
    modelId: "res-irc",
    revision: asRevision(1),
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

const LEVEL_2: Level = { ...LEVEL, id: asElementId("lv2"), name: "Level 2", elevationMm: 10 * FT };

/** Runs the kernel's own commands. An opening it creates keeps only its wall's partition, which names the level. */
function draw(model: ModelState, commands: readonly Command[]): ModelState {
  return withPackSet(basePackSet, () =>
    withUpgradePolicy(
      () => true,
      () =>
        commands.reduce((at, command) => {
          const done = executeCommand(at, command);
          if (!done.ok) throw new Error(done.error.message);
          return done.model;
        }, model),
    ),
  );
}

const drawWall = (id: string, levelId: string, baseOffsetFt = 0): Command => ({
  type: "create_element",
  elementId: id,
  kind: "wall",
  levelId,
  placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 12 * FT, y: 0 } },
  size: { thicknessMm: 150, heightMm: 9 * FT },
  baseOffsetMm: baseOffsetFt * FT,
  values: { [ARCH_SHARED_PARAM.isExternal]: true },
});

const drawWindow = (id: string, hostId: string, sillIn: number, values: Readonly<Record<string, string | number | boolean>> = {}): Command => ({
  type: "create_hosted",
  elementId: id,
  kind: "opening",
  openingType: "window",
  mark: id.toUpperCase(),
  hostId,
  s: 6 * FT,
  side: 1,
  size: { widthMm: 36 * IN, heightMm: 48 * IN },
  values: { "opening.sill_mm": sillIn * IN, ...values },
});

const EGRESS_OK = {
  [RESIDENTIAL_PARAM.netClearAreaFt2]: 6,
  [RESIDENTIAL_PARAM.netClearWidthMm]: 24 * IN,
  [RESIDENTIAL_PARAM.netClearHeightMm]: 36 * IN,
};

const onLevel = (r: Room, levelId: string): Room =>
  r.placement?.kind === "area" ? { ...r, placement: { ...r.placement, levelId: asElementId(levelId) } } : r;

const lintOf = (m: ModelState, rule: string) => runPackLint(m, basePackSet).filter((f) => f.rule === rule);

let recorded = 0;
const decide = (fields: { readonly key: string; readonly value: string; readonly edition?: string; readonly inputs?: readonly { readonly key: string; readonly value: string }[] }): Command => ({
  type: "record_determination",
  determinationId: `det_${(recorded += 1)}`,
  subject: { kind: "model" },
  title: fields.key,
  reasoning: "Test fixture.",
  decidedBy: "Test",
  decidedAt: "2026-01-01T00:00:00Z",
  confidence: "high",
  ...fields,
  inputs: [...(fields.inputs ?? [])],
});
const inPlace = (place: string): Command => decide({ key: "jurisdiction", value: place });
const underCode = (code: Omit<CodeOfRecord, "discipline">): Command => decide(codeOfRecordDecision({ discipline: "building", ...code }));

const amendment = (id: string, areaFt2: number, more: Partial<Pick<ProvisionSetInput, "jurisdiction" | "instrument" | "edition">> & { readonly base?: string } = {}): ProvisionSetInput => ({
  schema: 1,
  id,
  base: IRC_2021_PROVISION_SET_ID,
  label: id,
  changes: [{ change: "parameter", name: "egress_min_area_ft2", value: areaFt2, unit: "ft2", reason: "Test amendment" }],
  ...more,
});

const withAmendments = (...sets: readonly ProvisionSetInput[]): PackSet =>
  PackSet.create([
    ...installedFirstPartyPacks(),
    RESIDENTIAL_PACK,
    definePack({ id: "test_code", name: "Test code", version: "0.1.0", kernel: "^1.45.0" }, [
      contribute(PROVISION_SET_POINT, sets.map((set) => ({ vocabulary: RESIDENTIAL_CODE_VOCABULARY_ID, set: set as never }))),
    ]),
  ]);

const thresholdsFor = (set: PackSet, ...decisions: readonly Command[]) => {
  const model = draw(modelOf([LEVEL]), decisions);
  return withPackSet(set, () => resolveResidentialThresholds(model));
};

describe("IRC 2021 residential code checks (screening)", () => {
  it("R310.2 egress_window passes only stated compliant net clear openings and warns when net clear dimensions are unstated", () => {
    const wPass = wall("w_pass", 0, 0, 12 * FT, 0);
    const rPass = room("r_pass", "Bedroom 1", 12, 10, 0, { [RESIDENTIAL_PARAM.isSleepingRoom]: true });
    const winPass = opening("win_pass", wPass, "window", 6 * FT, 32 * IN, 42 * IN, 36 * IN, {
      [RESIDENTIAL_PARAM.netClearAreaFt2]: 6.0,
      [RESIDENTIAL_PARAM.netClearWidthMm]: 24 * IN,
      [RESIDENTIAL_PARAM.netClearHeightMm]: 36 * IN,
    });

    const wUnstated = wall("w_unstated", 20 * FT, 0, 32 * FT, 0);
    const rUnstated = room("r_unstated", "Bedroom Unstated", 12, 10, 20, { [RESIDENTIAL_PARAM.isSleepingRoom]: true });
    const winUnstated = opening("win_unstated", wUnstated, "window", 6 * FT, 48 * IN, 60 * IN, 30 * IN);

    const rNone = room("r_none", "Bedroom None", 10, 10, 40, { [RESIDENTIAL_PARAM.isSleepingRoom]: true });

    const wFail = wall("w_fail", 60 * FT, 0, 72 * FT, 0);
    const rFail = room("r_fail", "Bedroom Fail", 12, 10, 60, { [RESIDENTIAL_PARAM.isSleepingRoom]: true });
    const winFail = opening("win_fail", wFail, "window", 6 * FT, 18 * IN, 22 * IN, 48 * IN, {
      [RESIDENTIAL_PARAM.netClearAreaFt2]: 4.8,
      [RESIDENTIAL_PARAM.netClearWidthMm]: 18 * IN,
      [RESIDENTIAL_PARAM.netClearHeightMm]: 22 * IN,
    });

    const findings = withPackSet(basePackSet, () =>
      runPackLint(modelOf([LEVEL, wPass, rPass, winPass, wUnstated, rUnstated, winUnstated, rNone, wFail, rFail, winFail]), basePackSet),
    ).filter((f) => f.rule === RESIDENTIAL_LINT.egressWindow);

    expect(findings.some((f) => f.elementIds.includes("r_pass"))).toBe(false);

    const impossible = { ...winPass, values: {
      [RESIDENTIAL_PARAM.netClearAreaFt2]: 6,
      [RESIDENTIAL_PARAM.netClearWidthMm]: 20 * IN,
      [RESIDENTIAL_PARAM.netClearHeightMm]: 24 * IN,
    } };
    const contradiction = withPackSet(basePackSet, () =>
      runPackLint(modelOf([LEVEL, wPass, rPass, impossible]), basePackSet),
    ).find((f) => f.rule === RESIDENTIAL_LINT.egressWindow);
    expect(contradiction?.message).toContain("3.33 ft² maximum");

    // Must NOT silently pass when net clear dimensions are unstated.
    const unstatedFinding = findings.find((f) => f.elementIds.includes("r_unstated"));
    expect(unstatedFinding?.severity).toBe("warning");
    expect(unstatedFinding?.message).toContain(RESIDENTIAL_PARAM.netClearAreaFt2);

    const noneFinding = findings.find((f) => f.elementIds.includes("r_none"));
    expect(noneFinding?.message).toContain("no emergency escape and rescue opening");

    const failFinding = findings.find((f) => f.elementIds.includes("r_fail"));
    expect(failFinding?.severity).toBe("error");
    expect(failFinding?.message).toContain("clear area 4.80 ft² < 5.7 ft²");
    expect(failFinding?.message).toContain("clear width");
    expect(failFinding?.message).toContain("clear height");
    expect(failFinding?.message).toContain("sill height 48.0 in. > 44 in.");
  });

  it("R308.4 safety_glazing catches doors, same-wall & cross-wall <24 in. panes, skips exact 24.0 in., large low panes, and wet zones", () => {
    const w = wall("w_glz", 0, 0, 30 * FT, 0);
    const wPerp = wall("w_perp", 1.5 * FT, 0, 1.5 * FT, 8 * FT);
    const bath = room("r_bath", "Primary Bath", 10, 8, 20, { [RESIDENTIAL_PARAM.isWetArea]: true });

    const doorUntempered = opening("d_bad", w, "door", 3 * FT, 36 * IN, 80 * IN, 0, {
      [ARCH_SHARED_PARAM.glazedLeaf]: true,
    });
    // Exact 24.0 in. from right door jamb (1.5 ft + 3 ft = 4.5 ft -> 24 in. gap starts at 6.5 ft; 20 in. window center at 6.5 ft + 10 in.).
    const exact24Ok = opening("w_exact24", w, "window", 6.5 * FT + 10 * IN, 20 * IN, 48 * IN, 24 * IN);
    // Window on perpendicular wall starts at y=6 in. -> within 24 in. of left jamb of d_bad (x=1.5 ft, y=0).
    const crossWallBad = opening("w_cross", wPerp, "window", 16 * IN, 20 * IN, 48 * IN, 24 * IN);
    const largeLowBad = opening("w_big", w, "window", 14 * FT, 48 * IN, 48 * IN, 12 * IN);
    const wetBad = opening("w_wet", w, "window", 25 * FT, 30 * IN, 36 * IN, 40 * IN);
    const wetTemperedOk = opening("w_wet_ok", w, "window", 28 * FT, 24 * IN, 30 * IN, 40 * IN, {
      [ARCH_SHARED_PARAM.glazingTempered]: true,
    });

    const findings = withPackSet(basePackSet, () =>
      runPackLint(modelOf([LEVEL, w, wPerp, bath, doorUntempered, exact24Ok, crossWallBad, largeLowBad, wetBad, wetTemperedOk]), basePackSet),
    ).filter((f) => f.rule === RESIDENTIAL_LINT.safetyGlazing);

    expect(findings.find((f) => f.elementIds.includes("d_bad"))?.message).toContain("R308.4.1");
    expect(findings.some((f) => f.elementIds.includes("w_exact24"))).toBe(false);
    expect(findings.find((f) => f.elementIds.includes("w_cross"))?.message).toContain("R308.4.2");
    expect(findings.find((f) => f.elementIds.includes("w_big"))?.message).toContain("R308.4.3");
    expect(findings.find((f) => f.elementIds.includes("w_wet"))?.message).toContain("R308.4.5");
    expect(findings.some((f) => f.elementIds.includes("w_wet_ok"))).toBe(false);
  });

  it("R303.1 habitable_glazing checks stated fractions, warns when operable/glazing fraction is unstated, and honors mechanical exception", () => {
    const wPass = wall("w_hpass", 0, 0, 12 * FT, 0);
    const rPass = room("r_hpass", "Living Room", 12, 10, 0, { [RESIDENTIAL_PARAM.isHabitable]: true });
    const winPass = opening("win_hpass", wPass, "window", 6 * FT, 48 * IN, 42 * IN, 30 * IN, {
      [ARCH_SHARED_PARAM.glazingAreaFraction]: 0.85,
      [RESIDENTIAL_PARAM.operableVentFraction]: 0.5,
    });

    const wUnstated = wall("w_hunst", 20 * FT, 0, 32 * FT, 0);
    const rUnstated = room("r_hunst", "Den", 12, 10, 20, { [RESIDENTIAL_PARAM.isHabitable]: true });
    const winUnstated = opening("win_hunst", wUnstated, "window", 6 * FT, 48 * IN, 48 * IN, 30 * IN);

    const wMech = wall("w_hmech", 40 * FT, 0, 52 * FT, 0);
    const rMech = room("r_hmech", "Office", 12, 10, 40, {
      [RESIDENTIAL_PARAM.isHabitable]: true,
      [RESIDENTIAL_PARAM.hasMechanicalVentilation]: true,
    });
    const winMech = opening("win_hmech", wMech, "window", 6 * FT, 48 * IN, 36 * IN, 36 * IN, {
      [ARCH_SHARED_PARAM.glazingAreaFraction]: 0.9,
      [RESIDENTIAL_PARAM.operableVentFraction]: 0,
    });

    const wLow = wall("w_hlow", 60 * FT, 0, 72 * FT, 0);
    const rLow = room("r_hlow", "Study", 12, 10, 60, { [RESIDENTIAL_PARAM.isHabitable]: true });
    const winLow = opening("win_hlow", wLow, "window", 6 * FT, 24 * IN, 36 * IN, 36 * IN, {
      [ARCH_SHARED_PARAM.glazingAreaFraction]: 0.9,
      [RESIDENTIAL_PARAM.operableVentFraction]: 0.2,
    });

    const findings = withPackSet(basePackSet, () =>
      runPackLint(modelOf([LEVEL, wPass, rPass, winPass, wUnstated, rUnstated, winUnstated, wMech, rMech, winMech, wLow, rLow, winLow]), basePackSet),
    ).filter((f) => f.rule === RESIDENTIAL_LINT.habitableGlazing);

    expect(findings.some((f) => f.elementIds.includes("r_hpass"))).toBe(false);
    expect(findings.some((f) => f.elementIds.includes("r_hmech"))).toBe(false);

    const unstated = findings.find((f) => f.elementIds.includes("r_hunst"));
    expect(unstated?.message).toContain(ARCH_SHARED_PARAM.glazingAreaFraction);
    expect(unstated?.message).toContain(RESIDENTIAL_PARAM.operableVentFraction);

    const lowFinding = findings.find((f) => f.elementIds.includes("r_hlow"));
    expect(lowFinding?.message).toContain("natural light");
    expect(lowFinding?.message).toContain("natural ventilation");
  });

  it("deck_ledger_prescriptive computes tributary load and spacing from stated fastener capacity (no embedded tables)", () => {
    const pass = runPackCalc(basePackSet, {
      calc: RESIDENTIAL_CALC.deckLedgerPrescriptive,
      inputs: {
        deck_joist_span_ft: 10,
        fastener_capacity_lbf: 625,
        max_joist_span_ft: 14,
        max_fastener_spacing_in: 36,
        ledger_band_depth_in: 9.25,
        ledger_length_ft: 16,
      },
    });
    expect(pass.ok).toBe(true);
    if (pass.ok) {
      expect(pass.run.values.find((v) => v.key === "status")?.value).toBe("pass");
      expect(pass.run.values.find((v) => v.key === "ledger_line_load")?.value).toBe(250);
      expect(pass.run.values.find((v) => v.key === "required_spacing")?.value).toBe(30);
    }

    const deck = (inputs: Readonly<Record<string, number>>) => {
      const res = runPackCalc(basePackSet, { calc: RESIDENTIAL_CALC.deckLedgerPrescriptive, inputs: { fastener_label: "1/2 in. bolt", ...inputs } });
      if (!res.ok) throw new Error("the deck ledger calc did not run");
      return { detail: res.run.detail as DeckLedgerDetail, messages: res.run.issues.map((i) => i.message) };
    };
    // 70 psf over 6 ft is 420 plf, so 100 lbf each works at 2.86 in. No code or product limit was stated against that.
    const longEnds = { deck_joist_span_ft: 10, fastener_capacity_lbf: 250, ledger_length_ft: 10, end_edge_distance_in: 14 };
    expect(deck(longEnds).detail).toMatchObject({ status: "fail", capacityOk: false, minFastenerCount: 9 });
    // Group capacity exactly balances 2500 lbf, but the end tributary width is 10 + (100/9)/2 in.
    expect(deck({ ...longEnds, end_edge_distance_in: 10 }).detail).toMatchObject({
      status: "fail", minFastenerCount: 10, demandPerFastenerLbf: 324.07,
    });
    expect(deck({ ...longEnds, end_edge_distance_in: 6 }).detail).toMatchObject({
      status: "pass", minFastenerCount: 10, demandPerFastenerLbf: 250,
    });
    expect(deck({ ...longEnds, ledger_length_ft: 1, end_edge_distance_in: 2, min_fastener_spacing_in: 12 }).detail)
      .toMatchObject({ status: "fail", minSpacingOk: false });

    const close = { deck_joist_span_ft: 12, fastener_capacity_lbf: 100, live_load_psf: 60 };
    expect(deck(close).detail).toMatchObject({ status: "pass", ledgerLineLoadPlf: 420, requiredSpacingIn: 2.86, designSpacingIn: 2, demandPerFastenerLbf: 70 });

    const tooClose = deck({ ...close, min_fastener_spacing_in: 4 });
    expect(tooClose.detail).toMatchObject({ status: "fail", capacityOk: true, minSpacingOk: false });
    expect(tooClose.messages).toHaveLength(1);
    expect(tooClose.messages[0]).toContain("needs a spacing of 2.86 in. o.c. or closer, and the design spacing of 2 in. is closer than the stated minimum of 4 in.");
    expect(tooClose.messages[0]).not.toContain("exceeds");

    const weak = deck({ ...close, fastener_capacity_lbf: 20 });
    expect(weak.detail).toMatchObject({ status: "fail", capacityOk: false, designSpacingIn: 0 });
    expect(weak.messages[0]).toContain("less than 1 in.");

    const spanAndDepth = deck({ ...close, max_joist_span_ft: 10, ledger_band_depth_in: 5.5 });
    expect(spanAndDepth.detail).toMatchObject({ status: "fail", spanOk: false, bandDepthOk: false, capacityOk: true });
    expect(spanAndDepth.messages).toHaveLength(2);
  });

  it("matches kernel-drawn windows to the bedroom on their own storey only", () => {
    const bedroom = (id: string, levelId: string) => onLevel(room(id, "Bedroom", 12, 10), levelId);
    const base = modelOf([LEVEL, LEVEL_2, bedroom("r1", "lv1"), bedroom("r2", "lv2")]);
    const upperOnly = draw(base, [drawWall("w1", "lv1"), drawWall("w2", "lv2"), drawWindow("up", "w2", 36, EGRESS_OK)]);
    const win = upperOnly.elements["up"];
    if (win?.kind !== "opening") throw new Error("the window was not drawn");
    expect([win.placement, win.partition?.level]).toEqual([undefined, "Level 2"]);

    const found = lintOf(upperOnly, RESIDENTIAL_LINT.egressWindow);
    expect(found.map((f) => f.elementIds)).toEqual([["r1"]]);
    expect(found[0]?.message).toContain("no emergency escape and rescue opening");
    expect(lintOf(draw(upperOnly, [drawWindow("down", "w1", 36, EGRESS_OK)]), RESIDENTIAL_LINT.egressWindow)).toEqual([]);
  });

  it("matches nothing when an opening's wall says no level at all", () => {
    const { placement: _placement, ...loose } = wall("w", 0, 0, 12 * FT, 0);
    const found = lintOf(modelOf([LEVEL, LEVEL_2, room("r1", "Bedroom", 12, 10), onLevel(room("r2", "Bedroom", 12, 10), "lv2"), loose, opening("win", loose, "window", 6 * FT, 36 * IN, 48 * IN, 36 * IN, EGRESS_OK)]), RESIDENTIAL_LINT.egressWindow);
    expect(found.map((f) => f.elementIds)).toEqual([["r1"], ["r2"]]);
  });

  it("measures the escape sill from the floor, not from a wall base above or below it", () => {
    const sill = (baseFt: number, sillIn: number) =>
      lintOf(draw(modelOf([LEVEL, room("r", "Bedroom", 12, 10)]), [drawWall("w", "lv1", baseFt), drawWindow("win", "w", sillIn, EGRESS_OK)]), RESIDENTIAL_LINT.egressWindow).map((f) => f.message);
    expect(sill(-1, 54)).toEqual([]);
    expect(sill(1, 40)).toEqual([expect.stringContaining("sill height 52.0 in. > 44 in.")]);
  });

  it("reads a bathroom as wet, and a bedroom's closet as neither sleeping room nor wet", () => {
    const named = (name: string) => {
      const m = draw(modelOf([LEVEL, room("r", name, 12, 10)]), [drawWall("w", "lv1"), drawWindow("win", "w", 36)]);
      return { sleeping: lintOf(m, RESIDENTIAL_LINT.egressWindow).length, wet: lintOf(m, RESIDENTIAL_LINT.safetyGlazing).length };
    };
    for (const name of ["Bathroom", "Hall Bath"]) expect([name, named(name)]).toEqual([name, { sleeping: 0, wet: 1 }]);
    for (const name of ["Bedroom 1 Closet", "Bedroom 1 Walk-in", "Kitchen"]) expect([name, named(name)]).toEqual([name, { sleeping: 0, wet: 0 }]);
    expect(named("Bedroom 1")).toEqual({ sleeping: 1, wet: 0 });
  });

  it("applies an amendment to a model in its place, and to no other", () => {
    const set = withAmendments(amendment("orsc", 5, { jurisdiction: "US-OR" }));
    const w = wall("w_orsc", 0, 0, 12 * FT, 0);
    const r = room("r_orsc", "Bedroom Amend", 12, 10);
    const win = opening("win_orsc", w, "window", 6 * FT, 30 * IN, 36 * IN, 36 * IN, { ...EGRESS_OK, [RESIDENTIAL_PARAM.netClearAreaFt2]: 5.2 });
    const m = modelOf([LEVEL, w, r, win]);
    const egress = (at: ModelState) => runPackLint(at, set).filter((f) => f.rule === RESIDENTIAL_LINT.egressWindow);

    expect(egress(m).map((f) => f.message)).toEqual([expect.stringContaining("5.20 ft² < 5.7 ft²")]);
    expect(egress(m)[0]?.message).toContain("records no jurisdiction");
    expect(egress(draw(m, [inPlace("US-WA")]))).toHaveLength(1);
    expect(egress(draw(m, [inPlace("US-OR")]))).toEqual([]);
  });

  it("picks the amendment by recorded code and place, never by the order add-ons load", () => {
    const oregon = amendment("orsc", 5, { jurisdiction: "US-OR" });
    const washington = amendment("wa", 5.5, { jurisdiction: "US-WA" });
    const unrelated = amendment("other", 1, { jurisdiction: "US-OR", base: "some_other_code" });
    for (const set of [withAmendments(oregon, washington, unrelated), withAmendments(unrelated, washington, oregon)]) {
      expect(thresholdsFor(set).provisionSetId).toBe(IRC_2021_PROVISION_SET_ID);
      expect(thresholdsFor(set, inPlace("Oregon"))).toMatchObject({ provisionSetId: "orsc", egress: { minAreaFt2: 5, minWidthIn: 20 } });
      expect(thresholdsFor(set, inPlace("US-WA")).egress.minAreaFt2).toBe(5.5);
      expect(thresholdsFor(set, inPlace("US-ID"))).toMatchObject({ provisionSetId: IRC_2021_PROVISION_SET_ID, egress: { minAreaFt2: 5.7 } });
      expect(thresholdsFor(set, inPlace("US-OR"), underCode({ instrument: "IRC", edition: "2021" })).provisionSetId).toBe("orsc");

      // The recorded edition isn't one these limits are for, and the finding has to say so.
      const older = thresholdsFor(set, inPlace("US-OR"), underCode({ instrument: "IRC", edition: "2018" }));
      expect(older.provisionSetId).toBe(IRC_2021_PROVISION_SET_ID);
      expect(older.notice).toContain("The project records IRC 2018");
      // A building code for other occupancies says nothing about these sets.
      expect(thresholdsFor(set, inPlace("US-OR"), underCode({ instrument: "IBC", edition: "2021" })).provisionSetId).toBe("orsc");
      // The residential code of record comes before the building one, and another trade's says nothing.
      const chosen = (discipline: string, edition: string, buildingEdition: string) =>
        thresholdsFor(set, inPlace("US-OR"), decide(codeOfRecordDecision({ discipline, instrument: "IRC", edition })), underCode({ instrument: "IRC", edition: buildingEdition })).provisionSetId;
      expect(chosen("residential", "2018", "2021")).toBe(IRC_2021_PROVISION_SET_ID);
      expect(chosen("residential", "2021", "2018")).toBe("orsc");
      expect(chosen("energy", "2018", "2021")).toBe("orsc");
      expect(thresholdsFor(set, inPlace("US-OR"), inPlace("US-WA"))).toMatchObject({ provisionSetId: IRC_2021_PROVISION_SET_ID, notice: expect.stringContaining("more than one jurisdiction") });
    }
  });

  it("never borrows another trade’s amendment or substitutes for an incompatible pin", () => {
    const set = withAmendments(amendment("orsc", 5, { jurisdiction: "US-OR" }), amendment("wa", 5.5, { jurisdiction: "US-WA" }));
    const pin = { id: "orsc", version: "1" };
    const other = decide(codeOfRecordDecision({ discipline: "energy", instrument: "IECC", edition: "2021", amendment: pin }));
    expect(thresholdsFor(set, inPlace("US-WA"), other).provisionSetId).toBe("wa");
    const fallback = { provisionSetId: IRC_2021_PROVISION_SET_ID, notice: expect.stringContaining("Cannot apply") };
    const code = { instrument: "IRC", edition: "2021", amendment: pin };
    expect(thresholdsFor(set, inPlace("US-WA"), underCode(code))).toMatchObject(fallback);
    expect(thresholdsFor(set, inPlace("US-OR"), underCode({ ...code, edition: "2018" }))).toMatchObject(fallback);
    expect(thresholdsFor(set, inPlace("US-OR"), underCode({ ...code, amendment: { ...pin, version: "2" } }))).toMatchObject(fallback);
    const wrongUnits = withAmendments({ ...amendment("orsc", 5), base: IRC_2021_PROVISION_SET_ID,
      changes: [{ change: "parameter", name: "egress_min_area_ft2", value: 0.5, unit: "m2", reason: "Different units" }] });
    expect(thresholdsFor(wrongUnits, underCode(code))).toMatchObject(fallback);
  });

  it("prefers the closest place, follows a named amendment, and refuses a tie", () => {
    const state = amendment("orsc", 5, { jurisdiction: "US-OR" });
    const city = amendment("portland", 5.2, { jurisdiction: "US/US-OR/Portland", base: "orsc" });
    const revised = amendment("orsc_rev", 4.9, { jurisdiction: "US-OR", base: "orsc" });
    const rival = amendment("orsc_other", 4, { jurisdiction: "US-OR" });
    const placeless = amendment("house_rules", 6);
    const cities = withAmendments(state, city);
    expect(thresholdsFor(cities, inPlace("US/US-OR/Portland")).provisionSetId).toBe("portland");
    expect(thresholdsFor(cities, inPlace("US-OR")).provisionSetId).toBe("orsc");
    expect(thresholdsFor(withAmendments(state, revised), inPlace("US-OR")).provisionSetId).toBe("orsc_rev");

    const tied = withAmendments(state, rival);
    expect(thresholdsFor(tied, inPlace("US-OR"))).toMatchObject({ provisionSetId: IRC_2021_PROVISION_SET_ID, notice: expect.stringContaining("both fit this project") });
    expect(thresholdsFor(tied, inPlace("US-OR"), underCode({ instrument: "IRC", edition: "2021", amendment: { id: "orsc_other", version: "1" } })).provisionSetId).toBe("orsc_other");

    const loose = withAmendments(placeless, amendment("orsc_code", 5, { instrument: "ORSC", edition: "2023" }));
    expect(thresholdsFor(loose, inPlace("US-OR"), underCode({ instrument: "IRC", edition: "2021" })).provisionSetId).toBe(IRC_2021_PROVISION_SET_ID);
    expect(thresholdsFor(loose, underCode({ instrument: "ORSC", edition: "2023" })).provisionSetId).toBe("orsc_code");
    expect(thresholdsFor(loose, underCode({ instrument: "IRC", edition: "2021", amendment: { id: "house_rules", version: "1" } })).provisionSetId).toBe("house_rules");
  });
});

it("requires an exterior opening for escape, light and ventilation even with an explicit room assignment", () => {
  const bed = room("bed", "Bedroom", 10, 10, 0, { [RESIDENTIAL_PARAM.isHabitable]: true });
  const bath = room("bath", "Bathroom", 10, 10, 10);
  const check = (hostExterior: boolean, openingExterior: boolean) => {
    const host = { ...wall("partition", 10 * FT, 0, 10 * FT, 10 * FT), values: { [ARCH_SHARED_PARAM.isExternal]: hostExterior } };
    const win = opening("window", host, "window", 5 * FT, 4 * FT, 4 * FT, 30 * IN, {
      ...EGRESS_OK, [ARCH_SHARED_PARAM.isExternal]: openingExterior, [RESIDENTIAL_PARAM.roomId]: bed.id,
      [RESIDENTIAL_PARAM.isEgressOpening]: true, [ARCH_SHARED_PARAM.glazingAreaFraction]: 1,
      [RESIDENTIAL_PARAM.operableVentFraction]: 0.5,
    });
    return runPackLint(modelOf([LEVEL, host, bed, bath, win]), basePackSet)
      .filter((f) => f.elementIds.includes(bed.id) && (f.rule === RESIDENTIAL_LINT.egressWindow || f.rule === RESIDENTIAL_LINT.habitableGlazing))
      .map((f) => f.rule).sort();
  };
  const failures = [RESIDENTIAL_LINT.egressWindow, RESIDENTIAL_LINT.habitableGlazing];
  expect(check(false, false)).toEqual(failures);
  expect(check(false, true)).toEqual(failures);
  expect(check(true, false)).toEqual(failures);
  expect(check(true, true)).toEqual([]);
});

const DEMOLISHED = { phaseDemolished: "phase-new" };

it("finds no escape or glazing shortfall in a demolished bedroom", () => {
  const bed = room("bed", "Bedroom", 12, 10);
  const rules: readonly string[] = [RESIDENTIAL_LINT.egressWindow, RESIDENTIAL_LINT.habitableGlazing];
  const found = (r: Room) => runPackLint(modelOf([LEVEL, r]), basePackSet).map((f) => f.rule).filter((rule) => rules.includes(rule)).sort();
  expect(found(bed)).toEqual(rules);
  expect(found({ ...bed, ...DEMOLISHED })).toEqual([]);
});

it("asks no safety glazing of a demolished window, or of one in a demolished wall", () => {
  const front = wall("w_front", 0, 0, 12 * FT, 0);
  const side = wall("w_side", 1.5 * FT, 0, 1.5 * FT, 8 * FT);
  const door = opening("door", front, "door", 3 * FT, 36 * IN, 80 * IN, 0);
  // On the other wall, within 24 in. of the door's jamb.
  const win = opening("win", side, "window", 16 * IN, 20 * IN, 48 * IN, 24 * IN);
  const found = (host: Wall, glazed: Opening) => lintOf(modelOf([LEVEL, front, door, host, glazed]), RESIDENTIAL_LINT.safetyGlazing).map((f) => f.elementIds);
  expect(found(side, win)).toEqual([["w_side", "win"]]);
  expect(found(side, { ...win, ...DEMOLISHED })).toEqual([]);
  expect(found({ ...side, ...DEMOLISHED }, win)).toEqual([]);
});

it("uses ground snow when it governs ledger gravity and keeps the lateral check explicit", () => {
  const ledger = runPackCalc(basePackSet, { calc: RESIDENTIAL_CALC.deckLedgerPrescriptive,
    inputs: { deck_joist_span_ft: 10, fastener_capacity_lbf: 625, snow_load_psf: 70 } });
  if (!ledger.ok) throw new Error("no result");
  expect(ledger.run.detail).toMatchObject({ governingLiveOrSnowPsf: 70, ledgerLineLoadPlf: 400, designSpacingIn: 18 });
  expect(ledger.run.steps.some((s) => s.label.includes("R507.9.2"))).toBe(true);
});

it("checks the measured local walking plane and bottom nosing arc independently of the wall sill", () => {
  const host = wall("front", 0, 0, 12 * FT, 0);
  const check = (role: string, height: number, distance?: number) => {
    const w = opening("pane", host, "window", 5 * FT, 16 * IN, 24 * IN, 48 * IN, {
      [RESIDENTIAL_PARAM.glazingApproach]: role,
      [RESIDENTIAL_PARAM.glazingApproachHeightMm]: height * IN,
      ...(distance === undefined ? {} : { [RESIDENTIAL_PARAM.glazingApproachDistanceMm]: distance * IN }),
    });
    return lintOf(modelOf([LEVEL, host, w]), RESIDENTIAL_LINT.safetyGlazing);
  };
  for (const role of ["stair", "ramp", "intermediate_landing"]) {
    expect(check(role, 35, 35)[0]?.message).toContain("R308.4.6");
    expect(check(role, 36, 35)).toEqual([]);
    expect(check(role, 35, 36)).toEqual([]);
  }
  expect(check("bottom_landing_arc", 35, 60)[0]?.message).toContain("R308.4.7");
  expect(check("bottom_landing_arc", 35, 61)).toEqual([]);
  expect(check("bottom_landing_arc", 35)[0]?.message).toContain("not checked");
});
