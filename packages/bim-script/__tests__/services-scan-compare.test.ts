// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  executeCommand,
  readScanCloud,
  withUpgradePolicy,
  writeLas12,
  type ModelState,
  type Revision,
  type ScanCloud,
  type ScanLink,
} from "@permitzip/bim-kernel";
import {
  building,
  checks,
  defineScript,
  equipment,
  routes,
  runScript,
  searchReference,
  sliceModel,
  units,
  type CompareScannedServicesResult,
  type ScriptContext,
  type ScriptOutput,
} from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";

installFirstPartyAddOns();
const { mm, in: inch, ft } = units;

const empty = (): ModelState => ({
  modelId: "scan-compare-script",
  revision: 0 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
});

function applyOutput(model: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") return model;
  return withUpgradePolicy(
    () => true,
    () => {
      let current = model;
      for (const batch of output.batches) {
        const res = executeCommand(current, batch);
        if (!res.ok) throw new Error(res.error.message);
        current = { ...res.model, revision: (current.revision + 1) as Revision };
      }
      return current;
    },
  );
}

function makeScanCloud(pointsMm: readonly (readonly [number, number, number])[], id = "field-scan"): ScanCloud {
  const bytes = writeLas12(pointsMm.map(([x, y, z]) => [x / 1000, y / 1000, z / 1000]));
  const digest = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
  const link: ScanLink = {
    id,
    label: "Synthetic field scan",
    digest,
    format: "las",
    units: "m",
    basis: { kind: "file_origin" },
    synthetic: true,
  };
  return readScanCloud(bytes, link, { voxelMm: 10 });
}

function cylinderAlongZ(cx: number, cy: number, z0: number, z1: number, r: number, step = 40): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let z = z0; z <= z1; z += step) {
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a), z]);
    }
  }
  return out;
}

function cylinderAlongX(x0: number, x1: number, cy: number, cz: number, r: number, step = 45): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let x = x0; x <= x1; x += step) {
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      out.push([x, cy + r * Math.cos(a), cz + r * Math.sin(a)]);
    }
  }
  return out;
}

async function runWithClouds(
  model: ModelState,
  clouds: readonly ScanCloud[],
  body: (ctx: ScriptContext) => void,
  reads: object = { all: true, pointClouds: true },
) {
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      body(ctx);
      ctx.report("done", true);
      ctx.label("Compare scanned services");
    },
  });
  return runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES, {}, { pointClouds: clouds }),
    values: {},
    scriptHash: "sha256:services-scan-compare",
  });
}

describe("checks.compareScannedServices (@permitzip/bim-script)", () => {
  it("classifies confirmed, shifted (120 mm), concealed/unverified (with circuit), and unmodeled cluster while staying strictly read-only", async () => {
    const pts: [number, number, number][] = [];
    // Drywall faces of 200 mm wall at y = -100 and y = +100
    for (let x = 500; x <= 5500; x += 80) {
      for (let z = 600; z <= 2200; z += 120) {
        pts.push([x, -100, z], [x, 100, z]);
      }
    }
    // Confirmed 1 in. copper pipe at x = 1500, y = 0
    pts.push(...cylinderAlongZ(1500, 0, 900, 1800, 14.3));
    // Shifted 6 in. duct modeled at y = 260, z = 1500 -> scanned at y = 260, z = 1620 (+120 mm in Z)
    pts.push(...cylinderAlongX(2400, 3400, 260, 1620, 76.2));
    // Unmodeled pipe inside cut zone at x = 4000, y = 0
    pts.push(...cylinderAlongZ(4000, 0, 1000, 1600, 16));

    const cloud = makeScanCloud(pts, "field-scan");

    // Stage the model first, then run a strictly read-only script against that saved model state.
    let wallId = "";
    const staged = await runWithClouds(empty(), [cloud], (ctx) => {
      const l1 = building.level(ctx, { name: "Level 1", elevation: mm(0) });
      wallId = building.wall(ctx, { level: l1, from: { x: mm(0), y: mm(0) }, to: { x: mm(6000), y: mm(0) }, thickness: mm(200), height: mm(3000) });
      routes.along(ctx, {
        level: l1,
        domain: "pipe",
        size: routes.pipe(inch(1), "copper"),
        height: mm(400),
        insulation: null,
        system: { id: "dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
        points: [{ x: mm(1500), y: mm(0), height: mm(400) }, { x: mm(1500), y: mm(0), height: mm(2600) }],
      });
      routes.along(ctx, {
        level: l1,
        domain: "duct",
        size: routes.round(inch(6)),
        height: mm(1500),
        insulation: null,
        system: { id: "sa", kind: "supply_air", name: "Supply air" },
        points: [{ x: mm(2200), y: mm(260) }, { x: mm(3600), y: mm(260) }],
      });
      routes.along(ctx, {
        level: l1,
        domain: "conduit",
        size: routes.conduit(inch(0.75), "emt"),
        height: mm(500),
        insulation: null,
        system: { id: "pwr", kind: "power", name: "Power" },
        points: [{ x: mm(4800), y: mm(0), height: mm(500) }, { x: mm(4800), y: mm(0), height: mm(2500) }],
      });
      const panel = equipment.place(ctx, { id: "lp-1", level: l1, type: "builtin:panelboard-225@1", mark: "LP-1", at: { x: ft(30), y: ft(10) } });
      const sw = equipment.place(ctx, { id: "sw-1", level: l1, type: "builtin:switch-dimmer@1", mark: "SD-1", at: { x: mm(4500), y: mm(0) }, height: mm(1200) });
      ctx.edit({
        type: "create_service_link",
        linkId: "ckt-3",
        sourceId: panel.id,
        positions: [3],
        electrical: { ratingA: 20 },
        description: "Receptacles",
        members: [{ elementId: sw.id }],
      });
    });

    const savedModel = applyOutput(empty(), staged);
    let captured: CompareScannedServicesResult | undefined;
    const readOnly = await runWithClouds(savedModel, [cloud], (ctx) => {
      captured = checks.compareScannedServices(ctx, {
        zone: {
          wall: wallId,
          face: "right",
          region: { from: mm(500), to: mm(5200), bottom: mm(600), top: mm(2200) },
          behind: mm(300),
          margin: mm(0),
        },
        scan: "field-scan",
        tolerance: mm(25),
        searchRadius: mm(300),
        minPoints: 5,
      });
    });

    // Strictly read-only: zero mutations emitted!
    expect(readOnly.kind).toBe("edits");
    if (readOnly.kind === "edits") {
      expect(readOnly.steps).toBe(0);
      expect(readOnly.batches).toEqual([]);
    }
    expect(captured).toBeDefined();
    expect(captured!.counts).toEqual({ confirmed: 1, shifted: 1, unverified: 2, unmodeled: 1 });
    expect(captured!.scan).toMatchObject({ linkId: "field-scan", synthetic: true });
    expect(captured!.note).toMatch(/never says one is off/i);
    expect(captured!.note).toMatch(/never be assumed absent/i);

    const confirmed = captured!.services.find((s) => s.service.kind === "pipe")!;
    expect(confirmed.status).toBe("confirmed");
    expect(measureIn(confirmed.meanDeviation!, "mm")).toBeLessThanOrEqual(10);

    const shifted = captured!.services.find((s) => s.service.kind === "duct")!;
    expect(shifted.status).toBe("shifted");
    expect(Math.abs(measureIn(shifted.shiftDistance!, "mm") - 120)).toBeLessThan(10);
    expect(Math.abs(measureIn(shifted.offset!.dz, "mm") - 120)).toBeLessThan(10);

    const unverifiedConduit = captured!.services.find((s) => s.service.kind === "conduit")!;
    expect(unverifiedConduit.status).toBe("unverified");
    expect(unverifiedConduit.message).toMatch(/never assume absent/i);

    const unverifiedSwitch = captured!.services.find((s) => s.service.id === "sw-1")!;
    expect(unverifiedSwitch.status).toBe("unverified");
    expect(unverifiedSwitch.service.circuits).toEqual([expect.objectContaining({ circuit: "LP-1-3", panel: "LP-1" })]);
    expect(unverifiedSwitch.message).toMatch(/never assume absent/i);

    expect(captured!.unmodeled).toHaveLength(1);
    expect(Math.abs(measureIn(captured!.unmodeled[0]!.center.x, "mm") - 4000)).toBeLessThan(20);
  });

  it("fails closed when reads.all or reads.pointClouds is missing, when scan id is missing, or when options are invalid", async () => {
    const cloud = makeScanCloud([[100, 100, 100]], "field-scan");
    // Build a non-empty model so a partial slice (reads: { levels: true }) actually omits elements.
    const staged = await runWithClouds(empty(), [cloud], (ctx) => {
      const l1 = building.level(ctx, { name: "Level 1", elevation: mm(0) });
      building.wall(ctx, { level: l1, from: { x: mm(0), y: mm(0) }, to: { x: mm(3000), y: mm(0) }, thickness: mm(200), height: mm(3000) });
    });
    const model = applyOutput(empty(), staged);

    await expect(
      runWithClouds(
        model,
        [cloud],
        (ctx) => {
          checks.compareScannedServices(ctx, {
            zone: { box: { min: { x: mm(0), y: mm(0), z: mm(0) }, max: { x: mm(500), y: mm(500), z: mm(500) } } },
            scan: "field-scan",
          });
        },
        { levels: true, pointClouds: true },
      ),
    ).rejects.toThrow(/reads:\s*\{\s*all:\s*true/i);

    await expect(
      runWithClouds(
        model,
        [cloud],
        (ctx) => {
          checks.compareScannedServices(ctx, {
            zone: { box: { min: { x: mm(0), y: mm(0), z: mm(0) }, max: { x: mm(500), y: mm(500), z: mm(500) } } },
            scan: "field-scan",
          });
        },
        { all: true },
      ),
    ).rejects.toThrow(/pointClouds/i);

    await expect(
      runWithClouds(model, [cloud], (ctx) => {
        checks.compareScannedServices(ctx, {
          zone: { box: { min: { x: mm(0), y: mm(0), z: mm(0) }, max: { x: mm(500), y: mm(500), z: mm(500) } } },
          scan: "does-not-exist",
        });
      }),
    ).rejects.toThrow(/does-not-exist.*field-scan/i);

    await expect(
      runWithClouds(model, [cloud], (ctx) => {
        checks.compareScannedServices(ctx, {
          zone: { box: { min: { x: mm(0), y: mm(0), z: mm(0) }, max: { x: mm(500), y: mm(500), z: mm(500) } } },
          scan: "field-scan",
          tolerance: mm(50),
          searchRadius: mm(20),
        });
      }),
    ).rejects.toThrow(/searchRadius/i);

    await expect(
      runWithClouds(model, [cloud], (ctx) => {
        checks.compareScannedServices(ctx, {
          zone: { box: { min: { x: mm(0), y: mm(0), z: mm(0) }, max: { x: mm(500), y: mm(500), z: mm(500) } } },
          scan: "field-scan",
          tolerence: mm(25),
        } as never);
      }),
    ).rejects.toThrow(/"tolerence".*"tolerance"/);

    await expect(
      runWithClouds(model, [cloud], (ctx) => {
        checks.compareScannedServices(ctx, {
          zone: { wall: "wall-1", face: "left", regoin: { from: mm(0), to: mm(100), bottom: mm(0), top: mm(100) } } as never,
          scan: "field-scan",
        });
      }),
    ).rejects.toThrow(/"regoin".*"region"/);
  });

  it("is discoverable via reference search without displacing documents.underlays", () => {
    const queries = [
      "compare point cloud scan against hidden services",
      "shifted pipe from point cloud",
      "unmodeled service in scan",
      "services not where the model says",
    ];
    for (const q of queries) {
      const hits = searchReference(q, 3).map((h) => h.name);
      expect(hits).toContain("checks.compareScannedServices");
    }
    const pdfHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(pdfHits).toContain("documents.underlays");
  });
});
