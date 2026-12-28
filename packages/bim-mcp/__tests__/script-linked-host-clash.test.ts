/**
 * @jest-environment node
 *
 * A part mounted on a linked wall's finish face (`host.kind === "linked_wall_face"`)
 * meets that wall by design, as a part mounted on one of our walls does. The
 * linked clash check must not report it against its own host while its body
 * stays in that wall. It must still report a body that comes out of the wall,
 * and any other linked element it passes through.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { LinkedSurfaceSource } from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { UNTIMED_LANDED_CHECK } from "../testing/local-runner";

const REPO_ROOT = resolve(__dirname, "../../..");
const MODEL = "linked-host-clash-demo";

type Body = Record<string, unknown>;
interface ClashFinding { readonly rule: string; readonly message?: string; readonly linked?: ReadonlyArray<{ readonly globalId: string }> }
interface Clashes { readonly total: number; readonly findings?: readonly ClashFinding[] }

/** A partition along x at y = 3000..3150, a thicker one at y = 6000..6200, and a post built into the first one's south face at x = 2000. */
const WALL = { globalId: "divider", name: "Studio divider", ifcClass: "IfcWall", kind: "wall", storey: "Level 1", box: [0, 3000, 0, 6000, 3150, 3000] } as const;
const THICK = { ...WALL, globalId: "thick", name: "Thick partition", box: [0, 6000, 0, 6000, 6200, 3000] } as const;
const COLUMN = { globalId: "post", name: "Steel post", ifcClass: "IfcColumn", kind: "column", storey: "Level 1", box: [1950, 2900, 0, 2050, 3100, 3000] } as const;
const SOURCES: readonly LinkedSurfaceSource[] = [{
  modelId: "arch", label: "Synthetic studio", discipline: "architecture",
  storeys: [{ name: "Level 1", elevationMm: 0 }], elements: [WALL, THICK, COLUMN],
}];

/** Mounts a wall part on the south face at `x`, `y` (the divider's, unless stated), then reports the in-script linked clashes. */
function mountScript(type: string, x: number, id: string, y = 3000): string {
  return [
    'import { checks, defineScript, equipment, units } from "@permitzip/bim-script";',
    `export default defineScript({ kind: "layout", reads: ${JSON.stringify(READS)}, parameters: {}, run(ctx) {`,
    '  const level = ctx.model.levels()[0];',
    `  const at = { x: ${x}, y: ${y} };`,
    '  const snap = ctx.model.snapToLinkedWall(at, { levelId: level.id, preferRoomSidePoint: { x: at.x, y: at.y - 1000 } });',
    '  if (!snap) throw new Error("No finish face within reach.");',
    `  const part = equipment.place(ctx, { level: level.id, type: "${type}", id: "${id}",`,
    '    at: { x: units.mm(snap.pointOnFace.x), y: units.mm(snap.pointOnFace.y) }, height: units.in(18) });',
    '  ctx.edit({ type: "set_part_host", ids: [part.id], host: snap.host });',
    '  ctx.report("host", snap.host.globalId);',
    '  ctx.report("hits", checks.clashes(ctx, { scope: "touched", types: ["hard"] }).flatMap(f => (f.linked ?? []).map(l => l.globalId)));',
    '}});',
  ].join("\n");
}

const READS = { levels: true, linked: true, kinds: ["part_type"] };

function reported(body: Body, label: string): unknown {
  return (body.report as ReadonlyArray<{ label: string; value: unknown }> | undefined)?.find(r => r.label === label)?.value;
}

describe("a part hosted on a linked wall face and the linked clash check", () => {
  let models: LocalModelServer;
  let client: Client;
  let disposeHost: (() => void) | undefined;

  async function call(name: string, args: Body): Promise<Body> {
    const res = (await client.callTool({ name, arguments: args })) as { content?: { type: string; text?: string }[] };
    const text = res.content?.[0]?.text ?? "";
    return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
  }

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    await models.seed(starterModel(MODEL));
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto", linkedSurfaces: async () => ({ sources: SOURCES, note: null }) });
    disposeHost = () => host.dispose();
    const server = createBimToolServer({ host: { ...host, landedCheckLimits: UNTIMED_LANDED_CHECK }, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "script-linked-host-clash-test", version: "0.1.0" });
    await client.connect(clientTransport);
  }, 60_000);

  afterAll(async () => {
    await client.close();
    disposeHost?.();
    await models.close();
  });

  it.each([
    ["a duplex receptacle", "builtin:duplex-receptacle@1", 3200, WALL, []],
    ["a tankless water heater", "builtin:plumbing-water-heater-gas-tankless@1", 3900, WALL, ["clearance-intrusion"]],
    ["a sidewall register", "builtin:sidewall-register-10x6@1", 5300, THICK, []],
  ])("reports no clash between %s and the linked wall it is mounted on, in the script, the preview and after apply", async (_name, type, x, wall, other) => {
    const source = mountScript(type, x, `clear-${x}`, wall.box[1]);
    const preview = await call("bim_run_script", { model_id: MODEL, script: { source, reads: READS }, clashes: { scope: "touched", types: ["hard"] } });
    expect(preview.status).toBe("previewed");
    expect(reported(preview, "host")).toBe(wall.globalId);
    expect(reported(preview, "hits")).toEqual([]);
    expect(preview.clashes).toMatchObject({ include_linked: true, linked_models: 1, total: 0 });

    const applied = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(applied.status).toBe("saved");
    const verification = applied.verification as { verdict: string; findings: { introduced: { id: string; rule: string }[]; note?: string } };
    expect(verification.findings.note).toBeUndefined();
    expect(verification.findings.introduced.filter(f => f.rule.startsWith("clash-"))).toEqual([]);
    // The heater's body is centred on its insertion point, so its service zone still reaches the wall: a clearance warning, not a clash.
    expect(verification.findings.introduced.map(f => f.rule)).toEqual(other);
    expect(verification.verdict).toBe(other.length ? "verified with new findings" : "verified");
  }, 120_000);

  it.each([
    ["a sidewall register whose collar comes out of the far side", "builtin:sidewall-register-10x6@1", 5300],
    ["a ceiling grille laid flat through the wall", "builtin:exhaust-grille-12@1", 4600],
  ])("still reports %s", async (_name, type, x) => {
    const preview = await call("bim_run_script", { model_id: MODEL, script: { source: mountScript(type, x, `through-${x}`), reads: READS }, clashes: { scope: "touched", types: ["hard"] } });
    expect(preview.status).toBe("previewed");
    expect(reported(preview, "hits")).toEqual(["divider"]);
    const clashes = preview.clashes as Clashes;
    expect(clashes.total).toBe(1);
    expect(clashes.findings?.[0]?.message).toContain("the wall it is mounted on, and comes out of it");
  }, 120_000);

  it("still reports a second linked element the hosted part passes through", async () => {
    const source = mountScript("builtin:duplex-receptacle@1", 2000, "blocked");
    const preview = await call("bim_run_script", { model_id: MODEL, script: { source, reads: READS }, clashes: { scope: "touched", types: ["hard"] } });
    expect(preview.status).toBe("previewed");
    expect(reported(preview, "host")).toBe("divider");
    expect(reported(preview, "hits")).toEqual(["post"]);
    const clashes = preview.clashes as Clashes;
    expect(clashes.total).toBe(1);
    expect(clashes.findings?.[0]).toMatchObject({ rule: "clash-hard", linked: [expect.objectContaining({ globalId: "post" })] });

    const applied = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(applied.status).toBe("saved");
    const verification = applied.verification as { verdict: string; findings: { introduced: { id: string; rule: string }[]; note?: string } };
    expect(verification.findings.note).toBeUndefined();
    expect(verification.findings.introduced.filter(f => f.rule === "clash-hard").map(f => f.id)).toEqual([expect.stringContaining("linked:post")]);
    expect(verification.verdict).toBe("verified with new findings");
  }, 120_000);
});
