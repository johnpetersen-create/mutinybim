/**
 * @jest-environment node
 *
 * Verifies `electrical.insertDisconnect` in `@permitzip/bim-script`:
 * - Places a local disconnect switch within sight of remote HVAC equipment (NEC 440.14)
 * - Re-routes power inline (`HP-1 -> SD-RTU-1 -> RTU-1`) while preserving original breaker positions
 * - Discoverable through `searchReference("disconnect")`
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  DEFAULT_SETTINGS,
  asRevision,
  elementsOfKind,
  executeCommand,
  linkDesign,
  withUpgradePolicy,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  defineScript,
  electrical,
  equipment,
  runScript,
  searchReference,
  sliceModel,
  units,
} from "@permitzip/bim-script";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const runWithFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

function emptyModel(id: string): ModelState {
  return { modelId: id, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

describe("electrical.insertDisconnect", () => {
  it.each([
    { panel: "builtin:panelboard-225-480@3", load: "builtin:rtu-5-ton@1", expected: "builtin:disconnect-nf-60-480@1", fused: false },
    { panel: "builtin:panelboard-225-mcb@3", load: "builtin:equipment-connection-3p@1", expected: "builtin:disconnect-nf-60-208@1", fused: false },
    { panel: "builtin:panelboard-225-mcb@3", load: "builtin:equipment-connection-3p@1", expected: "builtin:disconnect-fused-60-208@1", fused: true },
    { panel: "builtin:panelboard-225-mcb@3", load: "builtin:equipment-connection-3p@1", expected: "builtin:disconnect-nf-60-208@1", fused: false, edited: true },
    { panel: "builtin:panelboard-225-mcb@3", load: "builtin:equipment-connection-3p@1", expected: "builtin:disconnect-nf-60-208@1", fused: false, edited: true, downstreamA: 20 },
  ])("selects $expected for $panel and preserves the upstream breaker (#$#)", async ({ panel, load, expected, fused, edited, downstreamA }) => {
    const hits = searchReference("disconnect");
    expect(hits.some((h) => h.kind === "function" && h.name === "electrical.insertDisconnect")).toBe(true);

    let model = emptyModel("insert-disc-test");
    const r0 = runWithFeatures(() => executeCommand(model, { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 }));
    if (!r0.ok) throw new Error(r0.error.message);
    model = r0.model;
    const r1 = runWithFeatures(() => executeCommand(model, { type: "create_level", levelId: "roof", name: "Roof", elevationMm: 4000 }));
    if (!r1.ok) throw new Error(r1.error.message);
    model = r1.model;

    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type", "service_link"] },
      parameters: {},
      run(ctx) {
        const hp = equipment.place(ctx, {
          level: "Level 1",
          type: panel,
          at: { x: units.ft(2), y: units.ft(2) },
          mark: "HP-1",
        });
        const rtu = equipment.place(ctx, {
          level: "Roof",
          type: load,
          at: { x: units.ft(40), y: units.ft(10) },
          mark: "RTU-1",
        });
        if (edited) {
          // A control link can be listed before power for the same equipment.
          ctx.edit({ type: "create_service_link", adapter: "control", linkId: "control", sourceId: hp.id,
            members: [{ elementId: rtu.id, connector: "signal" }] });
          ctx.edit({ type: "route_run", idPrefix: "span", levelId: "l1", domain: "conduit",
            system: { id: "power", kind: "power", name: "Power" }, elevationMm: 2500,
            size: { shape: "conduit", tradeSizeMm: 63.5, conduitType: "emt" }, points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }] });
        }
        ctx.edit({
          type: "create_service_link",
          linkId: "ckt-hp-rtu",
          sourceId: hp.id,
          positions: [1, 3, 5],
          members: [{ elementId: rtu.id }],
          description: "RTU-1",
          electrical: { ratingA: edited ? 20 : 40 },
        });
        if (edited) ctx.edit({ type: "edit_service_link", linkId: "ckt-hp-rtu", sourcePort: "custom-out", realizedBy: ["span-s1"], design: { electrical: { ratingA: 40, frameA: 60 } } });
        const inserted = electrical.insertDisconnect(ctx, rtu, { mark: "SD-RTU-1", fused, ...(downstreamA ? { ratingA: downstreamA } : {}) });
        ctx.label(`Inserted ${inserted.mark}`);
      },
    });

    const out = await runWithFeatures(() =>
      runScript(script, {
        slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES),
        values: {},
        scriptHash: "sha256:insert-disconnect-test",
      }),
    );
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    for (const batch of out.batches) {
      for (const cmd of batch.commands) {
        const res = runWithFeatures(() => executeCommand(model, cmd));
        if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
        model = res.model;
      }
    }

    const parts = elementsOfKind(model.elements, "part");
    const disc = parts.find((p) => p.mark === "SD-RTU-1");
    const rtu = parts.find((p) => p.mark === "RTU-1");
    const hp = parts.find((p) => p.mark === "HP-1");
    expect(disc?.typeId).toBe(expected);
    expect(rtu).toBeDefined();
    expect(hp).toBeDefined();
    expect(disc!.levelId).toBe("roof");

    const links = elementsOfKind(model.elements, "service_link");
    const upstream = links.find((l) => l.id === "ckt-hp-rtu");
    expect(upstream?.source.elementId).toBe(hp!.id);
    expect(upstream && linkDesign(upstream, "electrical")).toMatchObject({ ratingA: 40 });
    if (edited) expect(upstream?.design?.electrical).toMatchObject({ ratingA: 40, frameA: 60 });
    expect(upstream?.source.positions).toEqual([1, 3, 5]);
    expect(upstream?.members.map((m) => m.elementId)).toEqual([disc!.id]);

    const downstream = links.find((l) => l.source.elementId === disc!.id);
    expect(downstream?.electrical?.ratingA).toBe(downstreamA ?? 40);
    expect(downstream?.members.map((m) => m.elementId)).toEqual([rtu!.id]);
    expect(downstream?.source.positions).toEqual([]);
    expect(upstream?.role).toBe("feeder");
    expect(downstream?.role).toBe("branch");
    if (edited) {
      expect(upstream).toMatchObject({ source: { port: "custom-out" }, realizedBy: ["span-s1"] });
      expect(links.find((l) => l.id === "control")?.members).toEqual([{ elementId: rtu!.id, connector: "signal" }]);
      const remove = defineScript({
        kind: "layout", reads: { levels: true, kinds: ["part", "part_type", "service_link"] }, parameters: {},
        run(ctx) {
          const restored = electrical.removeDisconnect(ctx, "RTU-1");
          expect(restored.restoredLinkId).toBe("ckt-hp-rtu");
        },
      });
      const result = await runWithFeatures(() => runScript(remove, {
        slice: sliceModel(model, remove.manifest.reads, [], SERVER_FEATURES),
        values: {}, scriptHash: "sha256:remove-disconnect-test",
      }));
      if (result.kind !== "edits") throw new Error("Expected switch removal edits");
      for (const batch of result.batches) for (const command of batch.commands) {
        const applied = runWithFeatures(() => executeCommand(model, command));
        if (!applied.ok) throw new Error(applied.error.message);
        model = applied.model;
      }
      expect(model.elements["ckt-hp-rtu"]).toMatchObject({
        role: "branch", source: upstream?.source, realizedBy: ["span-s1"], design: upstream?.design,
        members: downstream?.members,
      });
      expect(model.elements.control).toEqual(links.find((l) => l.id === "control"));
    }
  });

  it("requires an explicit feed choice when two electrical inputs serve one device", async () => {
    const script = defineScript({
      kind: "layout", reads: { levels: true, kinds: ["part", "part_type", "service_link"] }, parameters: {},
      run(ctx) {
        ctx.edit({ type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
        const ats = equipment.place(ctx, { level: "Level 1", type: "builtin:ats-400-480@1", at: { x: units.ft(12), y: units.ft(3) }, mark: "ATS" });
        for (const [connector, x] of [["normal", 2], ["emergency", 6]] as const) {
          const source = equipment.place(ctx, { level: "Level 1", type: "builtin:panelboard-225-480@3", at: { x: units.ft(x), y: units.ft(3) }, mark: connector });
          ctx.edit({ type: "create_service_link", linkId: `feed-${connector}`, sourceId: source.id, members: [{ elementId: ats.id, connector }], electrical: { ratingA: 40 } });
        }
        electrical.insertDisconnect(ctx, ats);
      },
    });
    await expect(runWithFeatures(() => runScript(script, {
      slice: sliceModel(emptyModel("two-inputs"), script.manifest.reads, [], SERVER_FEATURES),
      values: {}, scriptHash: "sha256:insert-disconnect-ambiguous",
    }))).rejects.toThrow(/multiple electrical inputs/);
  });

  it.each([undefined, "builtin:disconnect-nf-60-208@1"])("keeps a 208 V load unfed without a panel and honors type %s", async typeId => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type", "service_link"] },
      parameters: {},
      run(ctx) {
        ctx.edit({ type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
        const load = equipment.place(ctx, { level: "Level 1", type: "builtin:equipment-connection-3p@1", at: { x: units.ft(10), y: units.ft(3) }, mark: "M1" });
        const disc = electrical.insertDisconnect(ctx, load, typeId ? { typeId } : {});
        expect(disc.typeId).toBe(typeId ?? "builtin:disconnect-nf-30-208@1");
        expect(disc.upstreamLinkId).toBeNull();
        expect(electrical.removeDisconnect(ctx, load).restoredLinkId).toBeNull();
      },
    });
    const run = runWithFeatures(() => runScript(script, {
      slice: sliceModel(emptyModel("unfed"), script.manifest.reads, [], SERVER_FEATURES),
      values: {}, scriptHash: "sha256:insert-disconnect-unfed",
    }));
    await expect(run).resolves.toMatchObject({ kind: "edits" });
  });

  it.each([
    { typeId: undefined, refusal: null },
    { typeId: "builtin:disconnect-nf-30-480@1", refusal: /480.*208/ },
    { typeId: "builtin:panelboard-225-mcb@3", refusal: /not a disconnect switch/ },
    { typeId: "builtin:disconnect-nf-30-208@1", refusal: /rated at least 40 A/ },
  ])("uses sourceId and verifies an explicit type ($typeId)", async ({ typeId, refusal }) => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type", "service_link"] },
      parameters: {},
      run(ctx) {
        ctx.edit({ type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
        const panel = equipment.place(ctx, { level: "Level 1", type: "builtin:panelboard-225-mcb@3", at: { x: units.ft(2), y: units.ft(3) }, mark: "LP" });
        const load = equipment.place(ctx, { level: "Level 1", type: "builtin:equipment-connection-3p@1", at: { x: units.ft(10), y: units.ft(3) }, mark: "M1" });
        const inserted = electrical.insertDisconnect(ctx, load, { sourceId: panel.id, ...(typeId ? { typeId, ratingA: typeId === "builtin:disconnect-nf-30-208@1" ? 40 : 30 } : {}) });
        expect(inserted.typeId).toBe("builtin:disconnect-nf-30-208@1");
      },
    });
    const run = runWithFeatures(() => runScript(script, {
      slice: sliceModel(emptyModel("source-id"), script.manifest.reads, [], SERVER_FEATURES),
      values: {},
      scriptHash: "sha256:insert-disconnect-source-id",
    }));
    if (refusal) await expect(run).rejects.toThrow(refusal);
    else await expect(run).resolves.toMatchObject({ kind: "edits" });
  });
});
