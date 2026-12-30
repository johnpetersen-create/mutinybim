/** Two 50 VA track heads share one powered rail. See Showcase E-102. */
import { building, defineScript, electrical, equipment, parts, rendering, units } from "@permitzip/bim-script";

const at = (x: number) => ({ x: units.mm(x), y: units.mm(-15000) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "service_link", "service_catalog"] },
  parameters: { still: { type: "boolean", label: "Render the track heads at dusk", default: false } },
  run(ctx, { still }) {
    ctx.note({ publicNote: "Circuit a sample track rail with two heads supplied through their host." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const panel = equipment.place(ctx, { level, id: "sample-panel", type: "builtin:panelboard-125-208-1ph@3", at: at(-24000), mark: "LP-TRACK" });
    // These render settings affect the lens alone. Only the power connector contributes VA.
    const lens = rendering.defineMaterial(ctx, {
      id: "project.track_lens", name: "Warm opal lens", color: "#fff4e6", roughness: 0.2,
      emissive: "#ffb46b", emissiveIntensity: 2.4,
    });
    const types = [true, false].map((rail) => {
      const fixture = parts.part("Sample track", { type: rail ? "Powered rail" : "Spot head", category: "lighting_fixture" });
      if (rail) {
        fixture.param("load_va", { label: "Rail load", kind: "number", unit: "va", min: 0, value: 0 });
        fixture.box({ length: units.mm(1800), width: units.mm(40), height: units.mm(40) });
      } else {
        fixture.box({ length: units.mm(100), width: units.mm(100), height: units.mm(118) }, { id: "housing", base: units.mm(2) });
        fixture.box({ length: units.mm(88), width: units.mm(88), height: units.mm(2) }, { id: "lens", material: lens });
      }
      fixture.connector("top", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: 120, poles: 1, flow: rail ? 0 : 50 });
      return { typeId: rail ? "sample.rail" : "sample.head", definition: fixture.build() };
    });
    ctx.edit({ type: "save_part_types", types });
    const rail = equipment.place(ctx, { level, id: "sample-rail", type: "sample.rail", at: at(-20000), height: units.mm(2500), mark: "S-TR" });
    ctx.edit({ type: "create_service_link", linkId: "sample-track", sourceId: panel.id, positions: [1], members: [{ elementId: rail.id }], description: "Sample track" });
    const heads = [-600, 600].map((dx, i) => equipment.place(ctx, {
      level, type: "sample.head", id: `sample-head-${i + 1}`, mark: `S-TH-${i + 1}`,
      onPart: rail.id, at: at(-20000 + dx), height: units.mm(-120),
    }));
    electrical.supplyFromHost(ctx, heads);
    const loads = ctx.read<{ links: { linkId: string; inventory: { va: number } }[] }>("electrical.loads", { panel: "LP-TRACK" });
    ctx.report("Track circuit", loads.links.find(link => link.linkId === "sample-track"));
    if (still) ctx.report("Dusk still", rendering.renderStill(ctx, {
      eye: [units.mm(-20650), units.mm(-16600), units.mm(1400)],
      target: [units.mm(-20000), units.mm(-15000), units.mm(2440)],
      fovDeg: 40, width: 640, height: 360, samples: 8, lighting: "dusk", fileName: "track-heads.png",
    }));
  },
});
