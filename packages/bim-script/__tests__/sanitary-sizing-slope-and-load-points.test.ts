/**
 * @jest-environment node
 *
 * Sanitary sizing through the script kit, on pipe the kit itself routed (#1113, #1114).
 *
 * #1113: run points are stored to 0.001 mm, so a drain laid at exactly 1/8 or
 * 1/4 in/ft reads back a hair under it. The sizer then read the next flatter
 * column of Table 710.1(1), where 2 in. to 6 in. have no entry, and reported
 * "beyond Table 710.1(1)" or "needs 3 in." on correctly sloped pipe.
 *
 * #1114: a typical load point (a bath group from a load template) carried its
 * fixture units but not its water closet or its 3 in. waste connection, so the
 * stack under it was proposed at 2 in.
 */
import bathGroupExample from "../examples/typical-bath-group-stack";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { asElementId, DEFAULT_SETTINGS, elementsOfKind, executeCommand, frameForViewport, isVerticalLeg, sheetDrawingArea, slopeInPerFt, withUpgradePolicy, type ModelState, type Revision, type RunSegment } from "@permitzip/bim-kernel";
import { building, defineScript, equipment, kitDeclarations, plumbing, routes, runScript, sliceModel, units, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";

installFirstPartyAddOns();

it("advertises the edition fields accepted by ctx.calc in the generated script types", () => {
  const signature = kitDeclarations().split("\n").find((line) => line.trim().startsWith("calc(request:"));
  expect(signature).toContain('nec_edition?: "2020" | "2023"');
  expect(signature).toContain("plumbing_edition?: string");
  expect(signature).toContain("fuel_gas_edition?: string");
});

const ft = units.ft;
const inch = units.in;
type Sized = ReturnType<typeof plumbing.sizeSystem>;

function emptyModel(): ModelState {
  let model: ModelState = { modelId: "san-sizing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  withUpgradePolicy(
    () => true,
    () => {
      for (const [levelId, name, elevationMm] of [["L1", "Level 1", 0], ["L2", "Level 2", 3048], ["L3", "Level 3", 6096]] as const) {
        const res = executeCommand(model, { type: "create_level", levelId, name, elevationMm });
        if (!res.ok) throw new Error(res.error.message);
        model = res.model;
      }
    },
  );
  return model;
}

/** The model with a plumbing code on its Code Study, as the sanitary sizing sheet needs to name one. */
function withPlumbingCode(model: ModelState): ModelState {
  const res = withUpgradePolicy(
    () => true,
    () => executeCommand(model, { type: "record_determination", determinationId: "det-code-plumbing", subject: { kind: "model" }, key: "code_of_record.plumbing", value: "IPC 2021", edition: "2021", reasoning: "Test fixture", decidedBy: "Test", confidence: "high" } as never),
  );
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

async function exec(run: (ctx: ScriptContext) => void): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const script: ScriptDefinition = defineScript({ kind: "layout", parameters: {}, reads: { kinds: ["level", "mep_system", "run_segment", "run_fitting", "part", "part_type", "service_catalog", "load_point"] }, run });
  const start = emptyModel();
  const output = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:test" });
  return { output, model: applyOutput(start, output) };
}

function applyOutput(start: ModelState, output: ScriptOutput): ModelState {
  let current = start;
  if (output.kind === "edits") {
    withUpgradePolicy(
      () => true,
      () => {
        for (const batch of output.batches) {
          for (const cmd of batch.commands) {
            const res = executeCommand(current, cmd);
            if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
            current = res.model;
          }
        }
      },
    );
  }
  return current;
}

const reported = <T,>(output: ScriptOutput, label: string): T => output.report?.find((r) => r.label === label)?.value as T;
const report = (ctx: ScriptContext, label: string, sized: Sized) => {
  const { raw: _raw, ...summary } = sized;
  ctx.report(label, summary);
};
const SLOPES = [
  { maxNominalIn: 2.5, inPerFt: 0.25 },
  { maxNominalIn: 12, inPerFt: 0.125 },
];
const SAN = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
const seg = (model: ModelState, id: string): RunSegment => {
  const el = model.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} isn't a pipe`);
  return el;
};

describe("a drain laid at the nominal slope is sized at that slope's column (#1113)", () => {
  /**
   * A 4 in. outfall and a 3 in. main at 1/8 in/ft, a 2 in. drain of its own at 1/4 in/ft, each a length whose
   * fall doesn't land on a whole thousandth of a millimetre. `edition` is how the script names the code.
   */
  const lay = (ctx: ScriptContext, edition: Record<string, string>) => {
    const lav = equipment.place(ctx, { level: "L1", type: "builtin:plumbing-lavatory@1", at: { x: ft(15.3), y: ft(11.7) }, mark: "L-1" });
    const outfall = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(4), "pvc"), system: SAN, height: ft(-3), slope: { rise: inch(0.125), per: ft(1) }, flow: "with_points", points: [{ x: ft(2.3), y: ft(5) }, { x: ft(-9), y: ft(5) }] });
    plumbing.setSystemDesign(ctx, SAN.id, { slopes: SLOPES });
    const main = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(3), "pvc"), system: SAN, slope: { rise: inch(0.125), per: ft(1) }, flow: "against_points", from: routes.atRunEnd(outfall.segment(1), "start"), points: [{ x: ft(23.6), y: ft(5) }] });
    const branch = routes.branch(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(2), "pvc"), system: SAN, trunk: main.segment(1), slope: { rise: inch(0.25), per: ft(1) }, points: [{ x: ft(12.9), y: ft(5) }, { x: ft(12.9), y: ft(17.25) }] });
    routes.connectInto(ctx, { from: [{ elementId: lav.id, port: "w" }], into: branch.segment(1) });

    // A drain of its own: 2 in. at 1/4 in/ft with a floor drain on it, so the 2 in. pipe is the building drain (Table 710.1(1)).
    const FD = { id: "san-2", kind: "sanitary", name: "Floor drain waste" } as const;
    const fd = equipment.place(ctx, { level: "L1", type: "builtin:plumbing-floor-drain@1", at: { x: ft(40), y: ft(9) }, mark: "FD-1" });
    const small = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(2), "pvc"), system: FD, height: ft(-2), slope: { rise: inch(0.25), per: ft(1) }, flow: "with_points", points: [{ x: inch(480 + 79), y: ft(5) }, { x: ft(40), y: ft(5) }, { x: inch(480 - 79), y: ft(5) }] });
    routes.connectInto(ctx, { from: [{ elementId: fd.id, port: "w" }], into: small.segment(1) });

    // A capped stub nothing drains through, and beside it the same stub with a floor drain on it. Each is laid at 1/8 in/ft,
    // then its system's rule is made 1/4 in/ft for every size, so no size in the tables is allowed at the drawn fall.
    const STEEP = [{ maxNominalIn: 15, inPerFt: 0.25 }];
    const DEAD = { id: "san-3", kind: "sanitary", name: "Future waste" } as const;
    const stub = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(4), "pvc"), system: DEAD, height: ft(-2), slope: { rise: inch(0.125), per: ft(1) }, flow: "with_points", capEnd: true, points: [{ x: ft(60), y: ft(5) }, { x: ft(48.7), y: ft(5) }] });
    plumbing.setSystemDesign(ctx, DEAD.id, { slopes: STEEP });
    const LIVE = { id: "san-4", kind: "sanitary", name: "Loaded waste" } as const;
    const fd2 = equipment.place(ctx, { level: "L1", type: "builtin:plumbing-floor-drain@1", at: { x: ft(85), y: ft(9) }, mark: "FD-2" });
    const loaded = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(4), "pvc"), system: LIVE, height: ft(-2), slope: { rise: inch(0.125), per: ft(1) }, flow: "with_points", points: [{ x: ft(90), y: ft(5) }, { x: ft(78.7), y: ft(5) }] });
    routes.connectInto(ctx, { from: [{ elementId: fd2.id, port: "w" }], into: loaded.segment(1) });
    plumbing.setSystemDesign(ctx, LIVE.id, { slopes: STEEP });
    report(ctx, "live", plumbing.sizeSystem(ctx, { system: LIVE.id, ...edition }));

    report(ctx, "san", plumbing.sizeSystem(ctx, { system: SAN.id, ...edition }));
    report(ctx, "fd", plumbing.sizeSystem(ctx, { system: FD.id, ...edition }));
    report(ctx, "dead", plumbing.sizeSystem(ctx, { system: DEAD.id, ...edition }));
    ctx.report("ids", { outfall: outfall.segment(1), main: main.segment(1), branch: branch.segment(1), small: small.segment(1), stub: stub.segment(1) });
  };

  it("the stored slope is a hair off nominal, and no pipe is told it is beyond the table or needs upsizing", async () => {
    const { output, model } = await exec((ctx) => lay(ctx, { plumbingEdition: "2021" }));
    const ids = reported<Record<string, string>>(output, "ids");

    // The premise: these pipes were asked for at 1/8 and 1/4 in/ft and read back just under.
    const outfallSlope = slopeInPerFt(seg(model, ids.outfall ?? ""));
    expect(outfallSlope).toBeLessThan(0.125);
    expect(outfallSlope).toBeGreaterThan(0.1249);
    const quarter = elementsOfKind(model.elements, "run_segment").filter((s) => s.systemId === "san-2" && !isVerticalLeg({ x: s.end.x - s.start.x, y: s.end.y - s.start.y, z: s.end.z - s.start.z }) && Math.abs(s.size.shape === "pipe" ? s.size.nominalMm - 50.8 : 1) < 0.01);
    expect(quarter.some((s) => slopeInPerFt(s) < 0.25 && slopeInPerFt(s) > 0.2499)).toBe(true);

    for (const label of ["san", "fd"]) {
      const sized = reported<Sized>(output, label);
      expect(sized.ok).toBe(true);
      expect(sized.issues.filter((i) => /beyond Table/.test(i.message))).toEqual([]);
    }
    // No error on any pipe routed here at a nominal slope (the lavatory's own 1-1/4 in. connector drop is another matter).
    const routed = new Set<string | undefined>([ids.outfall, ids.main, ids.branch, ...quarter.map((s) => s.id)]);
    for (const label of ["san", "fd"]) {
      expect(reported<Sized>(output, label).issues.filter((i) => i.severity === "error" && i.elementIds.some((id) => routed.has(id)))).toEqual([]);
    }
    // 1 DFU on the 3 in. main and the 4 in. outfall at 1/8 in/ft: Table 710.1(1) lists 36 and 180, so neither goes up.
    const san = reported<Sized>(output, "san");
    expect(san.proposals.find((p) => p.segmentId === ids.outfall)?.governs).toBe("Table 710.1(1)");
    expect(san.proposals.filter((p) => p.segmentId === ids.main || p.segmentId === ids.outfall).map((p) => p.change)).not.toContain("up");
    // 2 DFU on 2 in. at 1/4 in/ft: Table 710.1(1) lists 21 for 2 in. (and 3 for 1-1/2 in.), so the 2 in. building drain is never told it needs 3 in.
    const fd = reported<Sized>(output, "fd");
    const twoInch = fd.proposals.filter((p) => quarter.some((s) => s.id === p.segmentId));
    expect(twoInch.length).toBeGreaterThan(0);
    expect(twoInch.map((p) => [p.proposedIn <= 2, p.change !== "up", p.governs])).toEqual(twoInch.map(() => [true, true, "Table 710.1(1)"]));
  });

  it.each([11, 100])("a 200 DFU load needs a larger drain at 0.249 than at 0.250 in/ft over %i ft", async (length) => {
    const { output, model } = await exec((ctx) => {
      building.loadTemplate(ctx, { key: "LOAD-200", name: "Group", items: [{ label: "Waste", service: "sanitary", values: { dfu: 200, sizes: { w: '4"' } } }] });
      for (const [i, grade] of [0.249, 0.25].entries()) {
        const system = { ...SAN, id: `grade-${i}`, name: `Drain ${i}` };
        const drain = routes.along(ctx, {
          level: "L1", domain: "pipe", size: routes.pipe(inch(4), "pvc"), system, height: ft(-2), flow: "with_points",
          // Ten feet keeps both specified rises on the unit conversion grid.
          slope: { rise: inch(grade * 10), per: ft(10) }, points: [{ x: ft(0), y: ft(5 * i) }, { x: ft(length), y: ft(5 * i) }],
        });
        building.placeTemplateLoads(ctx, { template: "LOAD-200", instances: [{ id: `lp-${i}`, anchor: { kind: "run_end", hostId: drain.segment(1), port: "start" }, service: "sanitary", mark: `G-${i}` }] });
        report(ctx, system.id, plumbing.sizeSystem(ctx, { system: system.id, plumbingEdition: "2021" }));
      }
    });
    const flat = reported<Sized>(output, "grade-0");
    const nominal = reported<Sized>(output, "grade-1");
    expect(flat.proposals).toMatchObject([{ currentIn: 4, proposedIn: 5, change: "up" }]);
    expect(nominal.proposals).toMatchObject([{ currentIn: 4, proposedIn: 4, change: "same" }]);
    expect(slopeInPerFt(seg(model, flat.proposals[0]!.segmentId))).toBeCloseTo(0.249, 5);
  });

  it("a pipe nothing drains through is not a finding and gets no proposal", async () => {
    const { output } = await exec((ctx) => lay(ctx, { plumbingEdition: "2021" }));
    const dead = reported<Sized>(output, "dead");
    expect(dead.ok).toBe(true);
    expect(dead.issues.filter((i) => /0 DFU/.test(i.message))).toEqual([]);
    expect(dead.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(dead.proposals).toEqual([]);
    // Control: the same pipe with 2 DFU on it is still reported; a real load beyond the table is not hidden.
    const live = reported<Sized>(output, "live");
    expect(live.issues.filter((i) => i.severity === "error" && /^2 DFU at 0\.125 in\/ft .* is beyond Table 710\.1\(1\) at that slope$/.test(i.message))).toHaveLength(1);
  });

  it("the parameter the missing-edition message names is one that works", async () => {
    const none = await exec((ctx) => lay(ctx, {}));
    const refused = reported<Sized>(none.output, "san");
    expect(refused.ok).toBe(false);
    expect(refused.reason).toContain('plumbing_edition: "2021"');

    const named = await exec((ctx) => {
      lay(ctx, { plumbing_edition: "2021" });
      const drain = ctx.calc({ calc: "plumbing.size_drain", inputs: { role: "building_drain", dfu: 36, slope_in_per_ft: 0.125 }, plumbing_edition: "2021" });
      ctx.report("drain", drain.ok ? drain.run.values.find((v) => v.key === "size_nominal_in")?.value : drain.reason);
    });
    expect(reported<Sized>(named.output, "san").ok).toBe(true);
    expect(reported<unknown>(named.output, "drain")).toBe(3);
  });
});

describe("a stack below typical bath groups is held at 3 in. (#1114)", () => {
  /** A 3 in. stack from Level 3 down to a 3 in. then 4 in. building drain, with one typical load point on a 3 in. branch at Level 2 and one at Level 3. */
  const riser = (ctx: ScriptContext, template: Parameters<typeof building.loadTemplate>[1], apply = false) => {
    building.loadTemplate(ctx, template);
    const drain = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(4), "pvc"), system: SAN, height: ft(-3), slope: { rise: inch(0.125), per: ft(1) }, flow: "with_points", points: [{ x: ft(0), y: ft(10) }, { x: ft(-10), y: ft(10) }] });
    plumbing.setSystemDesign(ctx, SAN.id, { slopes: SLOPES });
    const base = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(3), "pvc"), system: SAN, slope: { rise: inch(0.125), per: ft(1) }, flow: "against_points", from: routes.atRunEnd(drain.segment(1), "start"), points: [{ x: ft(10), y: ft(10) }] });
    // Up to the Level 3 floor. The kernel cuts a stack at each level it passes: piece 2 is Level 1 to Level 2, piece 3 is Level 2 to Level 3.
    const stack = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(3), "pvc"), system: SAN, from: routes.atRunEnd(base.segment(1), "end"), turnAtStart: true, points: [{ x: ft(10), y: ft(10), height: ft(20) }] });
    const branches = [
      [2, ft(9)] as const,
      [3, ft(19)] as const,
    ].map(([piece, height]) => routes.branch(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(3), "pvc"), system: SAN, trunk: stack.segment(piece), height, slope: { rise: inch(0.25), per: ft(1) }, points: [{ x: ft(10), y: ft(10) }, { x: ft(16), y: ft(10) }] }));
    building.placeTemplateLoads(ctx, { template: template.key, instances: branches.map((b, i) => ({ id: `lp-bath-${i + 2}`, anchor: { kind: "run_end", hostId: b.segment(1), port: "end" }, service: "sanitary", mark: `UNIT-${i + 2}01` })) });
    report(ctx, "san", plumbing.sizeSystem(ctx, { system: SAN.id, plumbingEdition: "2021", apply }));
  };
  const drainsOf = (model: ModelState) => elementsOfKind(model.elements, "run_segment").filter((s) => s.systemId === SAN.id);
  const sizesOf = (sized: Sized, model: ModelState) => {
    const vertical = new Set<string>(drainsOf(model).filter((s) => isVerticalLeg({ x: s.end.x - s.start.x, y: s.end.y - s.start.y, z: s.end.z - s.start.z })).map((s) => s.id));
    return { stack: sized.proposals.filter((p) => vertical.has(p.segmentId)), rest: sized.proposals.filter((p) => !vertical.has(p.segmentId)) };
  };

  it("a template that writes a 3 in. waste connection (5 DFU: water closet, lavatory, tub)", async () => {
    const { output, model } = await exec((ctx) => riser(ctx, { key: "SAN-BATH-GROUP", name: "Typical bath group", items: [{ label: "Bath group", service: "sanitary", values: { dfu: 5, sizes: { w: '3"' } } }] }));
    const sized = reported<Sized>(output, "san");
    expect(sized.ok).toBe(true);
    const { stack, rest } = sizesOf(sized, model);
    expect(stack.length).toBeGreaterThan(0);
    expect(sized.proposals.filter((p) => p.proposedIn < 3)).toEqual([]);
    expect(sized.proposals.filter((p) => p.change === "down" && p.proposedIn < 3)).toEqual([]);
    expect(stack.every((p) => p.proposedIn === 3 && p.change === "same")).toBe(true);
    expect([...stack, ...rest].some((p) => p.governs === "a 3 in. waste connection drains into it (704.2)")).toBe(true);
  });

  it("a template made of connection types with a water closet among them", async () => {
    const { output, model } = await exec((ctx) => riser(ctx, { key: "BATH-BY-TYPE", name: "Typical bath group", items: [{ connectionType: "WC-FT", service: "sanitary" }, { connectionType: "LAV", service: "sanitary" }] }));
    const sized = reported<Sized>(output, "san");
    const { stack } = sizesOf(sized, model);
    expect(sized.proposals.filter((p) => p.proposedIn < 3)).toEqual([]);
    expect(stack.every((p) => p.proposedIn === 3)).toBe(true);
    expect(sized.proposals.some((p) => /3 in\. with a water closet/.test(p.governs ?? ""))).toBe(true);
    // Table 710.1(2) has no water-closet rule: a stack or branch is held to 3 in. by 704.2, and says so.
    expect(stack.some((p) => p.governs === "Table 710.1(2), stack; 3 in. below a water closet (704.2)")).toBe(true);
    expect(sized.proposals.filter((p) => /Table 710\.1\(2\).*water closet/.test(p.governs ?? "") && !/\(704\.2\)$/.test(p.governs ?? ""))).toEqual([]);
  });

  it("a template that only names its water closet", async () => {
    const { output, model } = await exec((ctx) => riser(ctx, { key: "UNIT-1BR", name: "1-Bedroom Typical Unit", items: [{ label: "Water closet waste", service: "sanitary", values: { dfu: 3 } }, { label: "Lavatory waste", service: "sanitary", values: { dfu: 1 } }] }));
    const sized = reported<Sized>(output, "san");
    expect(sized.proposals.filter((p) => p.proposedIn < 3)).toEqual([]);
    expect(sizesOf(sized, model).stack.every((p) => p.proposedIn === 3)).toBe(true);
  });

  it("the sheet counts drains below a closet even when its larger connection governs", async () => {
    const { output, model } = await exec((ctx) => riser(ctx, { key: "WC-4", name: "Typical group", items: [{ label: "Water closet waste", service: "sanitary", values: { dfu: 3, sizes: { w: '4"' } } }] }));
    const sized = reported<Sized>(output, "san");
    expect(sized.proposals.some((p) => p.proposedIn === 4 && p.governs?.includes("waste connection"))).toBe(true);
    const sheet = placeCalcSheet(withPlumbingCode(model), "sanitary_sizing", { subjectId: asElementId(SAN.id) }, { tables: { table: () => null }, limits: {} });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.evaluation.values).toMatchObject({ dfu: 6, typical_units: 2, min_below_wc: 4, not_checked: 0, passes: 0 });
  });

  it("a typical load that doesn't say whether it holds a water closet is warned about, and the sheet doesn't pass it", async () => {
    // 5 DFU labelled "Closet", waste size in millimetres: neither the name nor the size can be read.
    const { output, model } = await exec((ctx) => riser(ctx, { key: "BAD-GROUP", name: "Typical group", items: [{ label: "Closet", service: "sanitary", values: { dfu: 5, sizes: { w: "DN80" } } }] }, true));
    const sized = reported<Sized>(output, "san");
    expect(sized.proposals.filter((p) => p.change === "down").map((p) => [p.segmentId, p.proposedIn])).toEqual([]);
    expect(sized.appliedCount).toBe(0);
    expect(sized.proposals).toEqual([]);
    const asked = sized.issues.filter((i) => /carries 5 DFU but doesn't say whether it includes a water closet/.test(i.message));
    expect(asked.map((i) => [i.severity, i.elementIds]).sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
      ["warning", ["lp-bath-2"]],
      ["warning", ["lp-bath-3"]],
    ]);
    const sheet = placeCalcSheet(withPlumbingCode(model), "sanitary_sizing", { subjectId: asElementId(SAN.id) }, { tables: { table: () => null }, limits: {} });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.evaluation.values).toMatchObject({ dfu: 10, typical_units: 2, drains: 0, not_checked: 2 + drainsOf(model).length + 1, passes: 0 });
    // Control: the same load that writes its 3 in. connection raises no such warning (the first case above).
    const good = await exec((ctx) => riser(ctx, { key: "SAN-BATH-GROUP", name: "Typical bath group", items: [{ label: "Bath group", service: "sanitary", values: { dfu: 5, sizes: { w: '3"' } } }] }));
    expect(reported<Sized>(good.output, "san").issues.filter((i) => /doesn't say whether it includes a water closet/.test(i.message))).toEqual([]);
  });

  it("a lavatory size cannot establish a separate 5 DFU group's missing minimum", async () => {
    const lav = { label: "Lavatory", service: "sanitary", values: { dfu: 1, sizes: { w: '1-1/4"' } } } as const;
    const { output, model } = await exec((ctx) => riser(ctx, {
      key: "MIXED", name: "Typical group",
      items: [{ label: "Bath group", service: "sanitary", values: { dfu: 5 } }, lav],
    }, true));
    const sized = reported<Sized>(output, "san");
    expect(sized.proposals).toEqual([]);
    expect(sized.appliedCount).toBe(0);
    expect(sized.issues.filter((i) => i.message.includes("doesn't say whether it includes a water closet"))).toHaveLength(2);
    const sheet = placeCalcSheet(withPlumbingCode(model), "sanitary_sizing", { subjectId: asElementId(SAN.id) }, { tables: { table: () => null }, limits: {} });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.evaluation.values).toMatchObject({ dfu: 12, typical_units: 2, drains: 0, passes: 0 });

    const known = await exec((ctx) => riser(ctx, {
      key: "KNOWN", name: "Typical group",
      items: [{ label: "Bath group", service: "sanitary", values: { dfu: 5, sizes: { w: '3"' } } }, lav],
    }));
    const proposals = reported<Sized>(known.output, "san").proposals;
    expect(proposals.length).toBeGreaterThan(0);
    expect(proposals.every((p) => p.proposedIn >= 3)).toBe(true);
  });

  it("a readable lavatory connection cannot hide an unreadable waste size in the same group", async () => {
    const { output, model } = await exec((ctx) => riser(ctx, {
      key: "BAD-GROUP", name: "Typical group",
      items: [
        { label: "Closet", service: "sanitary", values: { dfu: 5, sizes: { w: "DN80" } } },
        { label: "Lavatory", service: "sanitary", values: { dfu: 1, sizes: { w: '1-1/4"' } } },
      ],
    }, true));
    const sized = reported<Sized>(output, "san");
    expect(sized.proposals).toEqual([]);
    expect(sized.appliedCount).toBe(0);
    expect(sized.issues.filter((i) => i.severity === "warning" && i.message.includes("DN80")).flatMap((i) => i.elementIds).sort()).toEqual(["lp-bath-2", "lp-bath-3"]);
    const sheet = placeCalcSheet(withPlumbingCode(model), "sanitary_sizing", { subjectId: asElementId(SAN.id) }, { tables: { table: () => null }, limits: {} });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.evaluation.values).toMatchObject({ dfu: 12, typical_units: 2, drains: 0, not_checked: 2 + drainsOf(model).length + 1, passes: 0 });
  });

  it("control: a lavatory-only template is still sized by its fixture units, under 3 in.", async () => {
    const { output, model } = await exec((ctx) => riser(ctx, { key: "LAV-PAIR", name: "Typical lavatory pair", items: [{ connectionType: "LAV", count: 2, service: "sanitary" }] }));
    const sized = reported<Sized>(output, "san");
    expect(sized.ok).toBe(true);
    const { stack } = sizesOf(sized, model);
    expect(stack.length).toBeGreaterThan(0);
    expect(stack.every((p) => p.proposedIn < 3 && p.change === "down" && p.governs === "Table 710.1(2), stack")).toBe(true);
  });
});

it("runs the published bath group example on Showcase without adding levels or mistaking the ceiling for a floor", async () => {
  const start = createShowcaseDemoModel("bath-group-showcase");
  const output = await runScript(bathGroupExample, { slice: sliceModel(start, bathGroupExample.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:bath-group" });
  if (output.kind !== "edits") throw new Error("Expected a new bath group stack");
  const commands = output.batches.flatMap((batch) => batch.commands);
  expect(commands.some((cmd) => cmd.type === "create_level")).toBe(false);
  const heights = commands.flatMap((cmd) => cmd.type === "route_run" && cmd.from?.kind === "run_branch" ? [cmd.elevationMm] : []);
  expect(heights).toEqual([3353.2, 6401.2]);
  expect(reported(output, "Typical bath-group stack")).toMatchObject({ errors: [], smallestProposedIn: 3 });

  // Live diagrams grow to the right of their original top-left corner after an edit.
  const riser = (model: ModelState) => {
    const vp = model.elements["vp-riser-dwv"];
    const sheet = model.elements["sheet-p102"];
    if (vp?.kind !== "viewport" || sheet?.kind !== "sheet" || vp.sheetId !== sheet.id) throw new Error("Missing P-102 riser viewport");
    const view = model.elements[vp.viewId];
    if (view?.kind !== "view") throw new Error("Missing DWV riser view");
    const frame = frameForViewport(model, vp, view);
    expect(frame.center.x + frame.size.x / 2).toBeLessThanOrEqual(sheetDrawingArea(sheet).max.x);
    return frame;
  };
  const before = riser(start);
  const after = riser(applyOutput(start, output));
  expect(after.size.x).toBeGreaterThan(before.size.x);
});
