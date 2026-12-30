/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { checks, defineScript, equipment, kitExample, runScript, routes, searchReference, sliceModel, units, type ScriptContext } from "../src";

const emptyModel = (): ModelState => ({
  modelId: "script-feas-886",
  revision: 0 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
});

describe("checks.feasibility script kit (#886)", () => {
  test("rejects unknown options on spec and nested policy before reading the model", () => {
    const fakeCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    expect(() =>
      checks.feasibility(fakeCtx, {
        policy: { scopeId: "s" },
        // @ts-expect-error testing unknown option guard
        unknownOption: true,
      }),
    ).toThrow(/unknownOption/);
    expect(() =>
      checks.feasibility(fakeCtx, {
        policy: {
          scopeId: "s",
          // @ts-expect-error testing nested unknown policy option guard
          badPolicyFlag: 1,
        },
      }),
    ).toThrow(/badPolicyFlag/);
  });

  test("is discoverable in script reference and ships a registered example", () => {
    expect(kitExample("cross-trade-feasibility")).toBeDefined();
    expect(searchReference("inherited edit locks checkpoint feasibility").some((r) => r.name === "checks.feasibility")).toBe(true);
  });

  test("fails on working-space intrusion citing both IDs, passes when clear, and returns unknown on missing links", async () => {
    const script = defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {
        enterWorkingSpace: { type: "boolean", label: "Enter working space", default: true },
        simulateMissingLink: { type: "boolean", label: "Simulate missing link", default: false },
      },
      run(ctx, p) {
        const level = "L1";
        ctx.edit({ type: "create_level", levelId: level, name: "Level 1", elevationMm: 0 });
        const at = (xFt: number, yFt: number) => ({ x: units.ft(xFt), y: units.ft(yFt) });
        const panel = equipment.place(ctx, {
          id: "lp-feas",
          type: "builtin:panelboard-225-mcb@3",
          level,
          at: at(20, 20),
          height: units.in(48),
          mark: "LP-FEAS",
        });
        const run = routes.along(ctx, {
          level,
          domain: "duct",
          size: routes.rect(units.in(12), units.in(8)),
          system: { id: "sys-feas", name: "Feasibility Supply", kind: "supply_air" },
          height: units.ft(p.enterWorkingSpace ? 5 : 9),
          points: [at(16, p.enterWorkingSpace ? 21.5 : 26), at(24, p.enterWorkingSpace ? 21.5 : 26)],
          capEnd: true,
        });
        const report = checks.feasibility(ctx, {
          policy: {
            scopeId: "child",
            parent: {
              scopeId: "parent",
              editLocks: {
                scopeId: "parent",
                locks: [{ id: "lock-struct", selector: { categories: ["structure"] }, reason: "Fixed structure" }],
              },
              requiredChecks: ["clearance-intrusion", "clash-hard"],
            },
          },
          includeConnectivity: false,
          ...(p.simulateMissingLink ? { missingLinks: ["Arch_Linked.ifc"] } : {}),
        });
        ctx.report("feas", {
          verdict: report.verdict,
          panelId: panel.id,
          ductId: run.segment(1),
          introduced: report.findings.introduced.map((f) => ({ rule: f.rule, elementIds: f.elementIds })),
          unknowns: report.unknowns,
          inheritedFrom: report.inheritedFrom,
        });
      },
    });

    const features = Object.values(PROTOCOL_FEATURES);
    const runWith = (values: { enterWorkingSpace: boolean; simulateMissingLink: boolean }) =>
      runScript(script, {
        slice: sliceModel(emptyModel(), script.manifest.reads, [], features),
        values,
        scriptHash: "feas-886",
      });

    const failRun = await runWith({ enterWorkingSpace: true, simulateMissingLink: false });
    const failData = failRun.report?.[0]?.value as {
      verdict: string;
      panelId: string;
      ductId: string;
      introduced: { rule: string; elementIds: string[] }[];
      inheritedFrom: string[];
    };
    expect(failData.verdict).toBe("fail");
    expect(failData.inheritedFrom).toEqual(["parent"]);
    expect(failData.introduced).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "clearance-intrusion",
          elementIds: expect.arrayContaining([failData.panelId, failData.ductId]),
        }),
      ]),
    );

    const passRun = await runWith({ enterWorkingSpace: false, simulateMissingLink: false });
    expect((passRun.report?.[0]?.value as { verdict: string }).verdict).toBe("pass");

    const unknownRun = await runWith({ enterWorkingSpace: false, simulateMissingLink: true });
    const unknownData = unknownRun.report?.[0]?.value as { verdict: string; unknowns: { kind: string; subject: string }[] };
    expect(unknownData.verdict).toBe("unknown");
    expect(unknownData.unknowns).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "missing_link", subject: "Arch_Linked.ifc" })]),
    );
  });

  test("partial slice yields explicit unknown evidence instead of silently passing", async () => {
    const partialScript = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part"] },
      parameters: {},
      run(ctx) {
        const report = checks.feasibility(ctx, {
          policy: { scopeId: "partial-check", requiredChecks: ["clearance-intrusion"] },
          includeConnectivity: false,
        });
        ctx.report("partial", { verdict: report.verdict, unknowns: report.unknowns });
      },
    });
    // Include a wall omitted from reads.kinds: ["part"] so the slice is genuinely incomplete.
    const modelWithWall: ModelState = {
      ...emptyModel(),
      elements: {
        "w-hidden": {
          id: "w-hidden",
          kind: "wall",
          version: 1,
          authoredRev: {},
          start: { x: 0, y: 0 },
          end: { x: 3000, y: 0 },
          thickness: 150,
          height: 3000,
          wallType: "interior",
        } as unknown as ModelState["elements"][string],
      },
    };
    const out = await runScript(partialScript, {
      slice: sliceModel(modelWithWall, partialScript.manifest.reads, [], Object.values(PROTOCOL_FEATURES)),
      values: {},
      scriptHash: "feas-partial",
    });
    const data = out.report?.[0]?.value as { verdict: string; unknowns: { kind: string }[] };
    expect(data.verdict).toBe("unknown");
    expect(data.unknowns).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "incomplete_slice" })]));
  });
});
