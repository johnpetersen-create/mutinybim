/**
 * @jest-environment node
 *
 * Showcase S-627: what each service through the framing is, on the sheet and in the checks.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildViewScene, playCopy, sheetProof } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { HOLE_RULES, serviceContactsOf } from "@permitzip/bim-pack-structural";
import { defineScript, runScript, sliceModel, structural, units, type ServiceRouteSuggestions } from "@permitzip/bim-script";
import { measureIn } from "@permitzip/bim-units";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { SERVICE_COORDINATION_GROUP, SERVICE_COORDINATION_IDS as ids, SERVICE_COORDINATION_SHEET, S627_CLEARANCE_IN } from "../src/seed/showcase-service-coordination";

const model = guestStudy("showcase-s627", SERVICE_COORDINATION_GROUP);
const hosts = [...ids.floors, ids.truss];
const byRun = (units: "imperial" | "metric" = "imperial") => withModelStatePacks(model, () => serviceContactsOf(model.elements, hosts, units, { clearanceMm: S627_CLEARANCE_IN * 25.4 }));

describe("Showcase S-627: services through wood framing", () => {
  it("gives each run one word", () => {
    const worst: Record<string, string> = {};
    for (const c of byRun().contacts) { const run = c.serviceId.replace(/-[sf]\d+$/, ""); worst[run] ??= c.class; }
    expect(worst).toEqual({
      [ids.runs.hole]: "permitted", [ids.runs.low]: "prohibited_cut", [ids.runs.around]: "permitted", [ids.runs.vent]: "permitted", [ids.runs.flange]: "prohibited_cut", [ids.runs.square]: "insufficient",
      [ids.runs.open]: "permitted", [ids.runs.post]: "prohibited_cut",
    });
  });
  it("lists each bad one once in the model checks, and the permitted ones not at all", () => {
    const found = withModelStatePacks(model, () => { const e = new LintEngine(); e.build(model, []); return e.check({ config: DEFAULT_LINT_CONFIG }); })
      .filter((f) => f.elementIds.some((id) => hosts.includes(id as never)) && f.elementIds.some((id) => Object.values(ids.runs).some((r) => id.startsWith(`${r}-`))));
    expect(found.map((f) => `${f.rule} ${f.elementIds.find((id) => !hosts.includes(id as never))?.replace(/-[sf]\d+$/, "")}`).sort()).toEqual([
      `struct.framing_cut_limits ${ids.runs.flange}`, `struct.framing_cut_limits ${ids.runs.low}`, `struct.framing_cut_limits ${ids.runs.post}`, `struct.framing_cut_review ${ids.runs.square}`,
    ]);
  });
  it("takes W3 the way the script suggests for W2", async () => {
    // The bays, their levels and the codes, so the search copies a small model.
    const elements = Object.fromEntries(Object.entries(model.elements).filter(([id, e]) => /^(sys-)?s627-/.test(id) || e.kind === "level" || e.kind === "determination")) as typeof model.elements;
    let got: ServiceRouteSuggestions | undefined;
    const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { got = structural.suggestServiceRoutes(ctx, { run: `${ids.runs.low}-s1`, clearance: units.in(S627_CLEARANCE_IN) }); ctx.report("Status", got.status); } });
    await runScript(script, { slice: sliceModel({ ...model, elements }, script.manifest.reads, [], []), values: {}, scriptHash: "sha256:s627" });
    const heights = got?.suggestions.filter((s) => s.through === "holes").map((s) => s.points.map((p) => Math.round(measureIn(p.height, "in") * 10) / 10));
    expect(heights).toContainEqual([134.5, 138.6, 138.6, 134.5]);
  });
  it("draws every run and the truss in its section", () => {
    const drawn = (view: string, gone?: string) => withModelStatePacks(model, () => {
      const elements = Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== gone)) as typeof model.elements;
      return JSON.stringify(buildViewScene({ ...model, elements }, view).scene.primitives);
    });
    const r = ids.runs;
    [[r.hole, r.low, r.around], [r.vent, r.flange, r.square], [r.open, r.post]].forEach((runs, i) => {
      const view = ids.sections[i] ?? "", all = drawn(view);
      for (const id of [...runs.map((run) => `${run}-s1`), ...(i === 2 ? [ids.truss] : [])]) expect([id, drawn(view, id) !== all]).toEqual([id, true]);
    });
  });
  it("prints clean, in millimetres too, and a guest's copy holds no hole row", () => {
    expect(sheetProof(model, SERVICE_COORDINATION_SHEET, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
    expect(byRun("metric").contacts.map((c) => c.why).join(" ")).not.toMatch(/\d in\b|"/);
    expect(JSON.stringify(model.elements[ids.floors[1]])).toContain(HOLE_RULES.key);
    const floor = playCopy(model, GUEST_STUDY).model.elements[ids.floors[1]];
    expect(floor).toBeDefined();
    expect(JSON.stringify(floor)).not.toContain(HOLE_RULES.key);
  });
});
