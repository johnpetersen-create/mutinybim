// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { LintEngine } from "@permitzip/bim-lint";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/route-proposals";
import { defineScript, routes, runScript, sliceModel, units, type RouteCheckAnswer, type RouteProposalReview, type RouteReviewSpec, type ScriptContext } from "../src";

installFirstPartyAddOns();
const mm = units.mm, at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
function build(commands: readonly Command[], from?: ModelState): ModelState {
  const empty: ModelState = { modelId: "proposals", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => [...(from ? [] : [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command]), ...commands].reduce((model, command) => {
    const r = executeCommand(model, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, from ?? empty));
}
const column = (id: string, x: number, y: number): Command => ({ type: "create_element", elementId: id, kind: "column", levelId: "L1", placement: { kind: "point", position: { x, y } }, size: { widthMm: 600, depthMm: 600, heightMm: 3600 } }) as Command;
const MODEL = build([column("C1", 4000, 0)]);
type Out = Awaited<ReturnType<typeof runScript>>;
async function run<T>(model: ModelState, body: (ctx: ScriptContext) => T, linkedSources: readonly LinkedSurfaceSource[] = [], linkedIncomplete = false): Promise<{ value: T; out: Out }> {
  let value: T | undefined;
  const script = defineScript({ kind: "route", reads: { all: true, linked: true }, parameters: {}, run(ctx) { value = body(ctx); ctx.report("done", true); } });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [], {}, { linkedSources, ...(linkedIncomplete ? { linkedIncomplete: true as const } : {}) }), values: {}, scriptHash: "proposals" });
  return { value: value as T, out };
}
const edits = (out: Out) => (out.kind === "edits" ? out.batches.flatMap((b) => ("commands" in b ? (b.commands as Command[]) : [b as unknown as Command])).length : 0);
type Kind = "sanitary" | "domestic_cold_water" | "vent";
const pipe = (ctx: ScriptContext, pts: readonly (readonly [number, number])[], kind: Kind = "sanitary", id = "p") => () => {
  routes.along(ctx, { id: ctx.id(id), level: "L1", domain: "pipe", size: routes.pipe(units.in(3), kind === "domestic_cold_water" ? "copper" : "pvc"), system: { id: `s-${kind}`, kind }, height: mm(1000), ...(kind === "sanitary" ? { slope: { rise: units.in(0.25), per: units.ft(1) } } : {}), points: pts.map(([x, y]) => at(x, y)) });
};
const duct = (ctx: ScriptContext) => () => { routes.along(ctx, { level: "L1", domain: "duct", size: routes.rect(units.in(12), units.in(8)), system: { id: "s-sa", kind: "supply_air" }, height: mm(2600), points: [at(0, 3000), at(8000, 3000)] }); };
const STRAIGHT = [[0, 0], [8000, 0]] as const, ROUND = [[0, 0], [2000, 0], [2000, 1500], [8000, 1500]] as const, LONGER = [[0, 0], [2000, 0], [2000, 2500], [8000, 2500]] as const;
const two = (ctx: ScriptContext, more: Partial<RouteReviewSpec> = {}): RouteReviewSpec => ({ clearance: mm(50), proposals: [{ name: "straight", draw: pipe(ctx, STRAIGHT) }, { name: "longer", draw: pipe(ctx, LONGER) }, { name: "round", draw: pipe(ctx, ROUND) }], ...more });
const meets = (): RouteCheckAnswer => ({ outcome: "meets", detail: "Held to the test's figure." });
const of = (r: RouteProposalReview, name: string) => { const p = r.proposals.find((q) => q.name === name); if (!p) throw new Error(name); return p; };
const mmOf = (m: Parameters<typeof units.in_>[0]) => units.in_(m, "mm");

describe("routes.reviewProposals", () => {
  it("ranks the clear ways, says what stops the other, and leaves nothing drawn", async () => {
    const { value, out } = await run(MODEL, (ctx) => routes.reviewProposals(ctx, two(ctx)));
    expect(value.proposals.map((p) => [p.name, p.status, p.rank])).toEqual([["round", "open", 1], ["longer", "open", 2], ["straight", "fails", null]]);
    expect(of(value, "straight").findings.some((f) => f.with.includes("C1"))).toBe(true);
    expect(of(value, "round").bends).toBe(2);
    expect(mmOf(of(value, "round").length)).toBeGreaterThan(8000);
    expect(edits(out)).toBe(0);
  });

  it("never lets a clear way read as checked until every subject its service needs is answered", async () => {
    const { value } = await run(MODEL, (ctx) => ({
      none: routes.reviewProposals(ctx, two(ctx)), some: routes.reviewProposals(ctx, two(ctx, { checks: { fall: meets, vent: meets } })), all: routes.reviewProposals(ctx, two(ctx, { checks: { fall: meets, vent: meets, support: meets } })),
      unknown: routes.reviewProposals(ctx, two(ctx, { checks: { fall: meets, support: meets, vent: () => ({ outcome: "unknown", detail: "No vent is drawn yet." }) } })),
    }));
    expect(of(value.none, "round").subjects.map((s) => [s.subject, s.outcome])).toEqual([["fall", "not_checked"], ["vent", "not_checked"], ["support", "not_checked"]]);
    expect(of(value.some, "round").status).toBe("open");
    expect(of(value.all, "round").status).toBe("checked");
    expect(of(value.unknown, "round")).toMatchObject({ status: "open" });
    // What is in the way still fails, whatever the checks say.
    expect(of(value.all, "straight").status).toBe("fails");
  });

  it("asks each service for its own subjects", async () => {
    const { value } = await run(MODEL, (ctx) => routes.reviewProposals(ctx, { clearance: mm(50), proposals: [{ name: "water", draw: pipe(ctx, ROUND, "domestic_cold_water") }, { name: "vent", draw: pipe(ctx, ROUND, "vent") }, { name: "duct", draw: duct(ctx) }] }));
    expect(value.proposals.flatMap((p) => (p.status === "refused" ? p.reasons : []))).toEqual([]);
    expect(of(value, "water").subjects.map((s) => s.subject)).toEqual(["pressure", "support"]);
    expect(of(value, "vent").subjects.map((s) => s.subject)).toEqual(["vent", "support"]);
    expect(of(value, "duct").subjects.map((s) => s.subject)).toEqual(["airflow", "pressure", "support"]);
  });

  it("runs a check with that way drawn, and a failed check fails the way", async () => {
    const seen: string[][] = [];
    const { value } = await run(MODEL, (ctx) => routes.reviewProposals(ctx, two(ctx, { checks: { fall: ({ name, pieces }) => {
      seen.push([name, ...pieces.map((id) => ctx.model.get(id)?.kind ?? "gone")]);
      return name === "round" ? { outcome: "fails", detail: "Falls too little." } : meets();
    } } })));
    expect(seen.map((s) => s[0])).toEqual(["straight", "longer", "round"]);
    expect(seen.flat()).not.toContain("gone");
    expect(of(value, "round")).toMatchObject({ status: "fails", rank: null, reasons: ["Falls too little."] });
  });

  it("leaves out what the model already said without the route", async () => {
    const busy = build([column("C2", 3000, 2300), column("C3", 3300, 2300)], MODEL);
    const { value } = await run(busy, (ctx) => routes.reviewProposals(ctx, { clearance: mm(50), proposals: [{ name: "round", draw: pipe(ctx, ROUND) }] }));
    expect(of(value, "round").findings.filter((f) => f.with.includes("C2") && f.with.includes("C3"))).toEqual([]);
  });

  it("shares the standing comparison across equal trials, checking every proposed draw independently", async () => {
    const busy = build([column("C2", 3000, 2300), column("C3", 3300, 2300)], MODEL);
    const built = jest.spyOn(LintEngine.prototype, "buildSteps");
    const checked = jest.spyOn(LintEngine.prototype, "checkSteps");
    try {
      const { value } = await run(busy, (ctx) => routes.reviewProposals(ctx, {
        clearance: mm(50),
        proposals: ["A", "B", "C"].map((name) => ({ name, draw: pipe(ctx, ROUND) })),
      }));
      expect(value.proposals.map((p) => p.status)).toEqual(["open", "open", "open"]);
      expect(value.proposals.flatMap((p) => p.findings).some((f) => f.with.includes("C2") && f.with.includes("C3"))).toBe(false);
      expect(built).toHaveBeenCalledTimes(2); // the baseline and the advancing trial index
      expect(checked).toHaveBeenCalledTimes(4); // the same standing question once, then all three trials
    } finally {
      checked.mockRestore();
      built.mockRestore();
    }
  });

  it("refuses a way that can't be drawn or that changes a building element, and carries on", async () => {
    const { value, out } = await run(MODEL, (ctx) => routes.reviewProposals(ctx, { clearance: mm(50), proposals: [
      { name: "too short", draw: pipe(ctx, [[0, 0], [1, 0], [1, 1]]) }, { name: "moves a column", draw: () => { pipe(ctx, STRAIGHT)(); ctx.edit({ type: "delete_elements", ids: ["C1"], policy: "cascade" }); } },
      { name: "nothing", draw: () => undefined }, { name: "round", draw: pipe(ctx, ROUND) },
    ] }));
    expect(of(value, "too short").status).toBe("refused");
    expect(of(value, "moves a column")).toMatchObject({ status: "refused", reasons: [expect.stringContaining("it changes C1, a column")] });
    expect(of(value, "nothing").reasons[0]).toContain("it draws no duct, pipe or conduit");
    expect(of(value, "round").rank).toBe(1);
    expect(edits(out)).toBe(0);
  });

  it("keeps an incomplete linked inventory open even without a named missing reference", async () => {
    const { value } = await run(MODEL, (ctx) => routes.reviewProposals(ctx, two(ctx, {
      checks: { fall: meets, vent: meets, support: meets },
    })), [], true);
    expect(of(value, "round").status).toBe("open");
    expect(of(value, "round").subjects).toContainEqual(expect.objectContaining({ subject: "linked_models", outcome: "unknown" }));
  });

  it("keeps proposals open when only part of a nonempty link was read", async () => {
    const source: LinkedSurfaceSource = { modelId: "S1", label: "Library", elements: [
      { globalId: "far", name: "Column", ifcClass: "IFCCOLUMN", kind: "column", box: [-9000, -300, 0, -8600, 100, 3600] },
    ] };
    const review = (link: LinkedSurfaceSource) => run(MODEL, (ctx) => routes.reviewProposals(ctx, two(ctx, {
      checks: { fall: meets, vent: meets, support: meets, linked_models: meets },
    })), [link]);
    expect(of((await review(source)).value, "round").status).toBe("checked");
    const { value, out } = await review({ ...source, partlyRead: true });
    expect(of(value, "round").status).toBe("open");
    expect(of(value, "round").subjects.filter(s => s.subject === "linked_models")).toEqual([
      { subject: "linked_models", outcome: "unknown", detail: expect.stringContaining("incomplete") },
    ]);
    expect(of(value, "straight").status).toBe("fails");
    expect(edits(out)).toBe(0);
  });

  it("keeps named missing files and the inventory warning together", async () => {
    const { value } = await run(MODEL, (ctx) => routes.reviewProposals(ctx, two(ctx, {
      checks: { fall: meets, vent: meets, support: meets, linked_models: meets },
    })), [{ modelId: "S1", label: "Library", elements: [] }], true);
    const link = of(value, "round").subjects.find(s => s.subject === "linked_models");
    expect(link?.outcome).toBe("unknown");
    expect(link?.detail).toContain("Library");
    expect(link?.detail).toMatch(/incomplete/i);
  });

  it("cannot mark an empty linked model checked by supplying an answer", async () => {
    const { value } = await run(MODEL, (ctx) => routes.reviewProposals(ctx, two(ctx, {
      checks: { fall: meets, vent: meets, support: meets, linked_models: meets },
    })), [{ modelId: "S1", label: "Library", elements: [] }]);
    expect(of(value, "round").status).toBe("open");
    expect(of(value, "round").subjects.filter((s) => s.subject === "linked_models")).toEqual([
      { subject: "linked_models", outcome: "unknown", detail: expect.stringContaining("Library") },
    ]);
  });

  it("preserves an explicit linked-model failure even with no geometry", async () => {
    const { value } = await run(MODEL, (ctx) => routes.reviewProposals(ctx, two(ctx, {
      checks: { fall: meets, vent: meets, support: meets, linked_models: () => ({ outcome: "fails", detail: "Blocked by structure." }) },
    })), [], true);
    expect(of(value, "round").status).toBe("fails");
    expect(of(value, "round").reasons).toContain("Blocked by structure.");
  });

  it("rejects unnamed checks just as it rejects unknown subjects", async () => {
    const checks = { "": meets } as RouteReviewSpec["checks"];
    await expect(run(MODEL, (ctx) => routes.reviewProposals(ctx, two(ctx, { checks })))).rejects.toThrow("isn't a subject");
  });

  it("refuses a request it can't answer", async () => {
    const bad = (over: (ctx: ScriptContext) => unknown) => run(MODEL, (ctx) => routes.reviewProposals(ctx, over(ctx) as RouteReviewSpec));
    await expect(bad((ctx) => ({ ...two(ctx), clearance: undefined }))).rejects.toThrow("There is no default");
    await expect(bad((ctx) => ({ ...two(ctx), proposals: [] }))).rejects.toThrow("1 to 12");
    await expect(bad((ctx) => ({ ...two(ctx), proposals: [{ name: "a", draw: pipe(ctx, ROUND) }, { name: "a", draw: pipe(ctx, ROUND) }] }))).rejects.toThrow("a name of its own");
    await expect(bad((ctx) => two(ctx, { checks: { noise: meets } as RouteReviewSpec["checks"] }))).rejects.toThrow("isn't a subject");
    await expect(bad((ctx) => two(ctx, { checks: { fall: () => ({ outcome: "ok", detail: "" }) as unknown as RouteCheckAnswer } }))).rejects.toThrow("gives back");
  });
});

describe("routes.useProposal", () => {
  it("draws the chosen way once, and refuses one that fails or reads differently now", async () => {
    const { value, out } = await run(MODEL, (ctx) => {
      const spec = two(ctx), review = routes.reviewProposals(ctx, spec);
      expect(() => routes.useProposal(ctx, spec, of(review, "straight"))).toThrow("can't be used");
      expect(() => routes.useProposal(ctx, two(ctx, { checks: { fall: meets } }), of(review, "round"))).toThrow("doesn't read as it did");
      return routes.useProposal(ctx, spec, of(review, "round")).status;
    });
    expect(value).toBe("open");
    expect(edits(out)).toBe(1);
  });

  it("keeps the verified draw without another callback that could edit the building", async () => {
    const { out } = await run(MODEL, (ctx) => {
      let calls = 0;
      const spec = { clearance: mm(50), proposals: [{ name: "round", draw: () => {
        pipe(ctx, ROUND)();
        if (++calls > 2) ctx.edit({ type: "delete_elements", ids: ["C1"], policy: "cascade" });
      } }] };
      const picked = of(routes.reviewProposals(ctx, spec), "round");
      routes.useProposal(ctx, spec, picked);
      expect(calls).toBe(2);
      expect(ctx.model.get("C1")?.kind).toBe("column");
    });
    expect(edits(out)).toBe(1);
  });

  it("refuses a shifted route of equal length and a changed clearance without leaving edits", async () => {
    const { out } = await run(MODEL, (ctx) => {
      const picked = of(routes.reviewProposals(ctx, two(ctx)), "round");
      const shifted = ROUND.map(([x, y]) => [x, y + 2000] as const);
      expect(() => routes.useProposal(ctx, two(ctx, { proposals: [{ name: "round", draw: pipe(ctx, shifted) }] }), picked)).toThrow("doesn't read as it did");
      expect(() => routes.useProposal(ctx, two(ctx, { clearance: mm(51) }), picked)).toThrow("doesn't read as it did");
    });
    expect(edits(out)).toBe(0);
  });

  it("rolls back a check that edits the route's surroundings", async () => {
    const { out } = await run(MODEL, (ctx) => {
      const spec = two(ctx, { checks: { fall: () => {
        ctx.edit({ type: "delete_elements", ids: ["C1"], policy: "cascade" });
        return meets();
      } } });
      expect(() => routes.reviewProposals(ctx, spec)).toThrow("checks may only read");
      expect(ctx.model.get("C1")?.kind).toBe("column");
    });
    expect(edits(out)).toBe(0);
  });

  it("allows fresh route and system IDs with the same automatic name", async () => {
    const { out } = await run(MODEL, (ctx) => {
      const spec = two(ctx, { proposals: [{ name: "cold", draw() {
        routes.along(ctx, {
          level: "L1", domain: "pipe", size: routes.pipe(units.in(3), "copper"),
          system: { id: ctx.id("cold"), kind: "domestic_cold_water" },
          height: mm(1000), points: [at(0, 3200), at(8000, 3200)],
        });
      } }] });
      routes.useProposal(ctx, spec, of(routes.reviewProposals(ctx, spec), "cold"));
    });
    expect(edits(out)).toBe(1);
  });

  it("refuses a changed piping system on an identical route and keeps no edits", async () => {
    const { out } = await run(MODEL, (ctx) => {
      const proposal = (name: string) => two(ctx, { proposals: [{ name: "cold", draw() {
        routes.along(ctx, {
          level: "L1", domain: "pipe", size: routes.pipe(units.in(3), "copper"),
          system: { id: "cold-system", kind: "domestic_cold_water", name },
          height: mm(1000), points: [at(0, 3200), at(8000, 3200)],
        });
      } }] });
      const picked = of(routes.reviewProposals(ctx, proposal("Kitchen")), "cold");
      expect(picked.status).toBe("open");
      expect(() => routes.useProposal(ctx, proposal("Laboratory"), picked)).toThrow("doesn't read as it did");
    });
    expect(edits(out)).toBe(0);
  });

  it("refuses after the model has changed under it, and draws nothing", async () => {
    const { value: review } = await run(MODEL, (ctx) => routes.reviewProposals(ctx, two(ctx)));
    const moved = build([column("C9", 5000, 1500)], MODEL);
    const { out } = await run(moved, (ctx) => { expect(() => routes.useProposal(ctx, two(ctx), of(review, "round"))).toThrow("can't be used"); });
    expect(edits(out)).toBe(0);
  });
});

it("runs the drain example, committing only the selected quarter-inch fall", async () => {
  const preview = (use: string) => runScript(example, { slice: sliceModel(MODEL, example.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: { use }, scriptHash: "route-proposals" });
  const drawn = async (use: string) => {
    const out = await preview(use);
    if (out.kind !== "edits") throw new Error("Expected at least the example column");
    const result = build(out.batches.flatMap((batch) => batch.commands), MODEL);
    return Object.values(result.elements).filter((e) => e.kind === "run_segment").map((e) => e.id);
  };
  expect(await drawn("")).toEqual([]);
  expect(await drawn("round at 1/4")).toEqual(["rp-quarter-s1", "rp-quarter-s2", "rp-quarter-s3"]);
  await expect(preview("round at 1/8")).rejects.toThrow("can't be used");
});
