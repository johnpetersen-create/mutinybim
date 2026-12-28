import { canonicalJson } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { handoffSource, savedHandoff, type HandoffSnapshot, type HandoffSourcePin } from "./handoff-evidence";
import { powerScenario, type PowerScenarioConnection, type PowerScenarioDevice, type PowerScenarioReport } from "./kit-power-scenario";

type Endpoint = PowerScenarioConnection["from"];
type Mode = PowerScenarioConnection["activeIn"][number];
interface NamedPort {
  readonly id: string;
  readonly at: Endpoint;
}
export interface DeclaredPowerTransfer {
  readonly id: string;
  readonly device: string;
  readonly inputPort: string;
  readonly outputPort: string;
  readonly source: HandoffSourcePin;
}
export interface DeclaredPowerVariant {
  readonly id: string;
  readonly mode: Mode;
  readonly connections: readonly PowerScenarioConnection[];
  /** A documented device-internal transition enabled in this variant. Never inferred. */
  readonly transfers: readonly DeclaredPowerTransfer[];
  readonly loads: readonly { readonly loadId: string; readonly permittedSourceIds: readonly string[] }[];
}
export interface PowerVariantComparisonSpec {
  readonly expected?: HandoffSnapshot;
  readonly devices: readonly PowerScenarioDevice[];
  readonly sources: readonly NamedPort[];
  readonly loads: readonly NamedPort[];
  readonly variants: readonly [DeclaredPowerVariant, DeclaredPowerVariant];
}
type PathStatus = "permitted_path_declared" | "prohibited_path_declared" | "path_unresolved" | "no_declared_path";
interface Step {
  readonly kind: "connection" | "transfer";
  readonly id: string;
}
interface Witness {
  readonly sourceId: string;
  readonly steps: readonly Step[];
  readonly blocked: readonly (Step & { readonly reason: string })[];
}
interface Outcome {
  readonly variantId: string;
  readonly mode: Mode;
  readonly status: PathStatus;
  readonly permitted: Witness | null;
  readonly prohibited: Witness | null;
  readonly unresolved: Witness | null;
}
export interface PowerVariantComparison {
  readonly schema: "declared-power-variants/1";
  readonly purpose: "declared_topology_only";
  readonly snapshot: HandoffSnapshot;
  readonly loads: readonly { readonly loadId: string; readonly before: Outcome; readonly after: Outcome }[];
}

interface Edge extends Step {
  readonly from: string;
  readonly to: string;
  readonly issue?: string;
}
const unique = (ids: readonly string[]) => ids.every((id) => typeof id === "string" && id.trim().length > 0 && id.length <= 120) &&
  new Set(ids).size === ids.length;
const endpointKey = ({ device, port }: Endpoint) => canonicalJson([device, port]);
const sourceRole = (role: PowerScenarioDevice["role"] | undefined) =>
  role === "grid" || role === "generator" || role === "storage" || role === "pv_string";
const modes: readonly Mode[] = ["normal", "backup", "island"];

// Deterministic shortest explicit path. There is no implicit adjacency between device ports.
function findPath(edges: ReadonlyMap<string, readonly Edge[]>, from: string, to: string): Edge[] | undefined {
  const visited = new Map<string, Edge | undefined>([[from, undefined]]);
  const queue = [from];
  // The loop also visits ports added to the queue while it runs.
  for (const at of queue) {
    if (at === to) {
      const result: Edge[] = [];
      for (let edge = visited.get(at); edge; edge = visited.get(edge.from)) result.push(edge);
      return result.reverse();
    }
    for (const edge of edges.get(at) ?? []) if (!visited.has(edge.to)) {
      visited.set(edge.to, edge);
      queue.push(edge.to);
    }
  }
  return undefined;
}

function adjacency(edges: readonly Edge[], reviewableOnly: boolean): ReadonlyMap<string, readonly Edge[]> {
  const graph = new Map<string, Edge[]>();
  const ordered = [...edges].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const edge of ordered) if (!reviewableOnly || !edge.issue) {
    const out = graph.get(edge.from) ?? [];
    out.push(edge);
    graph.set(edge.from, out);
  }
  return graph;
}

/** Compare declared, pinned paths on the same saved slice. Not a wiring model or an operating check. */
export function comparePowerVariants(ctx: ScriptContext, input: PowerVariantComparisonSpec): PowerVariantComparison {
  if (input.variants.length !== 2 || !unique(input.variants.map((row) => row.id)) ||
    input.sources.length < 1 || input.sources.length > 6 || !unique(input.sources.map((row) => row.id)) ||
    new Set(input.sources.map((source) => endpointKey(source.at))).size !== input.sources.length ||
    input.loads.length < 1 || input.loads.length > 4 || !unique(input.loads.map((row) => row.id)) ||
    new Set(input.loads.map((load) => endpointKey(load.at))).size !== input.loads.length) {
    throw new ScriptRunError("Compare two named variants with one to six distinct source ports and one to four distinct load ports.");
  }
  const deviceById = new Map(input.devices.map((d) => [d.id, d]));
  const port = ({ device, port }: Endpoint) => deviceById.get(device)?.ports.find((p) => p.id === port);
  const sourceIds = new Set(input.sources.map((row) => row.id));
  const loadIds = new Set(input.loads.map((row) => row.id));
  if (input.sources.some(({ at }) => !sourceRole(deviceById.get(at.device)?.role) || !port(at) || port(at)?.direction === "input") ||
    input.loads.some(({ at }) => deviceById.get(at.device)?.role !== "load" || !port(at) || port(at)?.direction === "output")) {
    throw new ScriptRunError("Name existing output ports on declared sources and receiving ports on declared loads.");
  }
  for (const variant of input.variants) {
    if (!modes.includes(variant.mode) || variant.transfers.length > 16 ||
      !unique([...variant.connections, ...variant.transfers].map((row) => row.id)) ||
      variant.connections.some((row) => row.from.device === row.to.device || !port(row.from) || !port(row.to)) ||
      variant.loads.length !== loadIds.size || !unique(variant.loads.map((row) => row.loadId)) ||
      variant.loads.some((row) => !loadIds.has(row.loadId) || !unique(row.permittedSourceIds) || row.permittedSourceIds.some((id) => !sourceIds.has(id))) ||
      variant.transfers.some((row) => row.inputPort === row.outputPort ||
        !port({ device: row.device, port: row.inputPort }) || !port({ device: row.device, port: row.outputPort }))) {
      throw new ScriptRunError("For each variant give a mode, exact permitted sources for every load, unique step IDs, connections between declared device ports, and up to 16 documented transfers within devices.");
    }
  }
  // Existing rules still check native connector reads, AC/DC sides, source pins, and the declared mode.
  const scenario = (variant: DeclaredPowerVariant) => powerScenario(ctx, { expected: input.expected, devices: input.devices, connections: variant.connections });
  const [variantBefore, variantAfter] = input.variants;
  const reportBefore = scenario(variantBefore), reportAfter = scenario(variantAfter);
  return savedHandoff(ctx, "electrical.comparePowerVariants", input.expected, (model) => {
    const build = (variant: DeclaredPowerVariant, evidence: PowerScenarioReport) => {
      const edges: Edge[] = evidence.connections.flatMap((row) => row.activeIn.includes(variant.mode) && port(row.from) && port(row.to)
        ? [{ kind: "connection", id: row.id, from: endpointKey(row.from), to: endpointKey(row.to),
          ...(row.state === "unresolved" ? { issue: row.unresolved.join(" ") } : {}) }] : []);
      for (const row of variant.transfers) {
        const device = evidence.devices.find((item) => item.id === row.device);
        const from = device?.ports.find((item) => item.id === row.inputPort);
        const to = device?.ports.find((item) => item.id === row.outputPort);
        if (!device || !from || !to) throw new ScriptRunError(`Transfer "${row.id}" needs ports that device "${row.device}" lists. Check its inputPort and outputPort.`);
        const pin = handoffSource(model, row.source);
        const issue = from.direction === "output" || to.direction === "input" ? "The declared transfer needs a receiving port and an outgoing port."
          : device.source.status !== "pinned" || pin.status !== "pinned" || device.partState === "missing" || from.native === "missing" || to.native === "missing"
            ? "The transfer or its named device ports need matching saved evidence." : undefined;
        edges.push({ kind: "transfer", id: row.id, from: endpointKey({ device: row.device, port: row.inputPort }),
          to: endpointKey({ device: row.device, port: row.outputPort }), ...(issue ? { issue } : {}) });
      }
      return { variant, qualified: adjacency(edges, true), declared: adjacency(edges, false) };
    };
    const before = build(variantBefore, reportBefore);
    const after = build(variantAfter, reportAfter);
    const outcome = (graph: typeof before, load: NamedPort): Outcome => {
      const { variant, qualified, declared } = graph;
      const permissions = variant.loads.find((row) => row.loadId === load.id);
      if (!permissions) throw new ScriptRunError(`Variant "${variant.id}" does not list load "${load.id}". Give its permittedSourceIds.`);
      const allowed = new Set(permissions.permittedSourceIds);
      const target = endpointKey(load.at);
      const witness = (sourceId: string, path: readonly Edge[]): Witness => ({ sourceId,
        steps: path.map(({ id, kind }) => ({ id, kind })),
        blocked: path.flatMap(({ id, kind, issue }) => issue ? [{ id, kind, reason: issue }] : []) });
      let permitted: Witness | null = null, prohibited: Witness | null = null, unresolved: Witness | null = null;
      for (const source of input.sources) {
        const from = endpointKey(source.at);
        if (!allowed.has(source.id)) {
          const path = findPath(declared, from, target);
          if (path?.length && !prohibited) prohibited = witness(source.id, path);
          continue;
        }
        const path = findPath(qualified, from, target);
        if (path?.length) {
          permitted ??= witness(source.id, path);
        } else {
          const tentative = findPath(declared, from, target);
          if (tentative?.length) unresolved ??= witness(source.id, tentative);
        }
      }
      return { variantId: variant.id, mode: variant.mode, permitted, prohibited, unresolved,
        status: prohibited ? "prohibited_path_declared" : permitted ? "permitted_path_declared" : unresolved ? "path_unresolved" : "no_declared_path" };
    };
    return { schema: "declared-power-variants/1", purpose: "declared_topology_only", snapshot: { modelId: model.modelId, revision: model.revision },
      loads: input.loads.map((load) => ({ loadId: load.id, before: outcome(before, load), after: outcome(after, load) })) };
  });
}
