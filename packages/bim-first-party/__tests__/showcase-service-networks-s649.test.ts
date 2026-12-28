/**
 * @jest-environment node
 *
 * Showcase S-649 and S-650: whole services moved past wood framing, and services measured by their real shape.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildViewScene, sheetProof } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { serviceContactsOf } from "@permitzip/bim-pack-structural";
import { defineScript, runScript, sliceModel, structural, units, type NetworkRouteSuggestions } from "@permitzip/bim-script";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { S649_CLEARANCE_IN, S649_STEPS, SERVICE_NETWORKS_IDS as ids, SERVICE_NETWORKS_SHEET, SERVICE_SHAPES_SHEET } from "../src/seed/showcase-service-networks";

const model = createShowcaseDemoModel("showcase-s649");
const hosts: readonly string[] = [...ids.floors, ids.studs, ids.studWall];
const worst = (hostId: string) => {
  const by: Record<string, string> = {};
  for (const c of withModelStatePacks(model, () => serviceContactsOf(model.elements, [hostId], "imperial", { clearanceMm: S649_CLEARANCE_IN * 25.4 })).contacts) by[c.serviceId.replace(/-[sf]\d+$/, "")] ??= c.class;
  return by;
};

describe("Showcase S-649 and S-650", () => {
  it("cuts the joists as laid out, and none after the way used", () => {
    expect(worst(ids.floors[0])).toEqual({ [ids.drawn.water]: "prohibited_cut", [ids.drawn.drain]: "prohibited_cut" });
    expect(worst(ids.floors[1])).toEqual({ [ids.moved.drain]: "permitted" });
  });
  it("moves them the way the script gives for both together", async () => {
    // The bays, their levels and the codes, so the search copies a small model.
    const elements = Object.fromEntries(Object.entries(model.elements).filter(([id, e]) => /^(sys-)?s6(?:49|50)-/.test(id) || e.kind === "level" || e.kind === "determination")) as typeof model.elements;
    let got: NetworkRouteSuggestions | undefined;
    const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { got = structural.suggestNetworkRoutes(ctx, { of: ["S649 W1", "S649 D1"], clearance: units.in(S649_CLEARANCE_IN) }); ctx.report("Status", got.status); } });
    await runScript(script, { slice: sliceModel({ ...model, elements }, script.manifest.reads, [], []), values: {}, scriptHash: "sha256:s649" });
    const asDrawn = (text: string) => text.replaceAll(ids.moved.water, ids.drawn.water).replaceAll(ids.moved.branch, ids.drawn.branch).replaceAll(ids.moved.drain, ids.drawn.drain);
    expect(got?.suggestions[0]?.commands).toEqual(JSON.parse(asDrawn(JSON.stringify(S649_STEPS))));
  });
  it("keeps the joints and the drain's fall", () => {
    const seg = (id: string) => { const e = model.elements[id]; if (e?.kind !== "run_segment") throw new Error(`no ${id}`); return e; };
    const fall = (id: string) => { const s = seg(`${id}-s1`); return Math.round((s.start.z - s.end.z) * 10) / 10; };
    expect(fall(ids.moved.drain)).toBe(fall(ids.drawn.drain));
    const w = [1, 2, 3].map((i) => seg(`${ids.moved.water}-s${i}`)), b = seg(`${ids.moved.branch}-s1`);
    expect([w[0]?.end.z, w[2]?.start.z].every((z) => Math.abs((z ?? 0) - (w[1]?.start.z ?? 0)) < 60)).toBe(true);
    expect(Math.abs(b.start.z - (w[1]?.start.z ?? 0))).toBeLessThan(1);
  });
  it("reads the I-joists by their outline and the wall by its studs, each once", () => {
    expect(worst(ids.floors[2])).toEqual({ [ids.shapes.flange]: "prohibited_cut", [ids.shapes.duct]: "permitted", [ids.shapes.conduit]: "clearance" });
    expect(worst(ids.studs)).toEqual({ [ids.shapes.large]: "prohibited_cut", [ids.shapes.small]: "permitted" });
    const found = withModelStatePacks(model, () => { const e = new LintEngine(); e.build(model, []); return e.check({ config: DEFAULT_LINT_CONFIG }); })
      .filter((f) => f.elementIds.some((id) => hosts.includes(id)) && f.elementIds.some((id) => /^s6(?:49|50)-.*-[sf]\d+$/.test(id)));
    // The way was asked for 1/2 in clear, and the clash check's own clearance is more. The drain's cut joists and those that only need a shield plate are different joists.
    expect(found.map((f) => `${f.rule} ${f.elementIds.find((id) => !hosts.includes(id))?.replace(/-[sf]\d+$/, "")}`).sort()).toEqual([
      `clash-soft ${ids.moved.water}`, `clash-soft ${ids.shapes.conduit}`, `struct.framing_cut_review ${ids.drawn.drain}`,
      `struct.framing_cut_limits ${ids.drawn.drain}`, `struct.framing_cut_limits ${ids.drawn.water}`, `struct.framing_cut_limits ${ids.shapes.flange}`, `struct.framing_cut_limits ${ids.shapes.large}`,
    ].sort());
  });
  it("draws the runs in the sections, and prints clean", () => {
    const drawn = (view: string, gone?: string) => withModelStatePacks(model, () => {
      const elements = Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== gone)) as typeof model.elements;
      return JSON.stringify(buildViewScene({ ...model, elements }, view).scene.primitives);
    });
    for (const [view, runs] of [[ids.views.drawn, [`${ids.drawn.water}-s2`, `${ids.drawn.drain}-s1`]], [ids.views.moved, [`${ids.moved.water}-s2`, `${ids.moved.drain}-s1`]], [ids.views.joists, [`${ids.shapes.conduit}-s1`]], [ids.views.wall, [`${ids.shapes.small}-s1`, `${ids.shapes.large}-s1`]]] as const) {
      const all = drawn(view);
      for (const id of runs) expect([id, drawn(view, id) !== all]).toEqual([id, true]);
    }
    for (const sheet of [SERVICE_NETWORKS_SHEET, SERVICE_SHAPES_SHEET]) expect(sheetProof(model, sheet, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
  });
});
