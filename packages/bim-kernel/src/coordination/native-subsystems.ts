import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { CONNECTOR_DOMAINS } from "../parts";
import { PART_MOUNTS } from "../part-mount";
import { integrityPortsOf, jointIntegrityIssues, type IntegrityPort, type PortProfile } from "../connections/integrity";
import { connectorAccepts, dist3, len3, partConnector, portInfo, worldConnector, type PortInfo, type WorldConnector } from "../routing/geometry";
import { connectorDomainOf, sameSize } from "../routing/rules";
import { RUN_DOMAINS, type RunPoint, type RunSize } from "../routing/types";
import type { ModelState, PartInstance } from "../types";
import { connectorGap } from "./connector-fit";

const id = z.string().min(1).max(200).refine((value) => value.trim() === value);
const point = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict();
const port = z.object({ elementId: id, port: id }).strict();
const end = { id, from: port, to: port, toleranceMm: z.number().positive().max(100), toleranceDeg: z.number().positive().max(15) };
const member = z.object({
  id, role: id, typeId: id, levelId: id, zone: id,
  // Local insertion height above the selected level, not absolute Z.
  pose: z.object({ atMm: point, rotationDeg: z.number().finite(), mount: z.enum(["as_drawn", ...PART_MOUNTS]).optional(), toleranceMm: z.number().positive().max(100), toleranceDeg: z.number().positive().max(15) }).strict(),
}).strict();
const attachment = z.object({ ...end, kind: z.literal("attachment"), connectorDomain: z.enum(CONNECTOR_DOMAINS), service: id }).strict();
const routeStep = z.object({ elementId: id, enter: id, exit: id }).strict();
const route = z.object({
  ...end, kind: z.literal("route"), domain: z.enum(RUN_DOMAINS), systemId: id, service: id,
  path: z.array(routeStep).max(200).optional(),
}).strict();

const interfaceSchema = z.discriminatedUnion("kind", [attachment, route]);

const nativeSubsystemSchema = z.object({
  id, members: z.array(member).min(2).max(100),
  interfaces: z.array(interfaceSchema).min(1).max(100),
}).strict().superRefine((recipe, ctx) => {
  const members = new Set(recipe.members.map((row) => row.id));
  const check = (valid: boolean, message: string, path: (string | number)[]) => {
    if (!valid) ctx.addIssue({ code: "custom", message, path });
  };
  check(members.size === recipe.members.length, "Member IDs must be unique.", ["members"]);
  check(new Set(recipe.interfaces.map((row) => row.id)).size === recipe.interfaces.length, "Interface IDs must be unique.", ["interfaces"]);
  for (const [i, row] of recipe.interfaces.entries()) {
    check(members.has(row.from.elementId) && members.has(row.to.elementId) && row.from.elementId !== row.to.elementId, "An interface needs two distinct declared native members.", ["interfaces", i]);
    if (row.kind !== "route" || !row.path) continue;
    check(new Set(row.path.map((step) => step.elementId)).size === row.path.length, "An authored route cannot repeat a native element.", ["interfaces", i, "path"]);
    for (const [j, step] of row.path.entries()) {
      check(step.enter !== step.exit && !members.has(step.elementId), "A route step must use two distinct ports on a non-member.", ["interfaces", i, "path", j]);
    }
  }
});

export type NativeSubsystemRecipe = z.input<typeof nativeSubsystemSchema>;
type Endpoint = z.infer<typeof port>;
type Interface = NativeSubsystemRecipe["interfaces"][number];
type IssueCode =
  | "member_missing" | "member_type" | "member_level" | "member_zone" | "member_pose"
  | "member_unverified" | "connector_missing" | "connector_service" | "connector_size" | "connector_shape" | "connector_profile_missing" | "connector_end_type"
  | "route_not_supplied" | "system_missing" | "route_element" | "route_element_missing" | "route_port" | "joint_link" | "joint_position" | "joint_direction";

interface Issue {
  readonly code: IssueCode;
  readonly subject: string;
}

interface NativeJoint {
  readonly ref: Endpoint;
  readonly atMm: RunPoint;
  readonly direction: RunPoint;
  /** The transformed rectangular width axis when the part type supplies one. */
  readonly widthDirection?: RunPoint;
  readonly elementVersion: number;
  readonly domain: string;
  readonly service: string | null;
  readonly profile: PortProfile | null;
  readonly levelId: string;
  readonly link?: Endpoint;
  readonly size?: RunSize;
}

interface MemberEvidence {
  readonly id: string;
  readonly role: string;
  readonly observed?: {
    readonly typeId: string;
    readonly levelId: string;
    readonly zone: string | null;
    readonly atMm: RunPoint;
    readonly rotationDeg: number;
    readonly mount: "as_drawn" | (typeof PART_MOUNTS)[number];
    readonly absoluteAtMm: RunPoint;
    readonly elementVersion: number;
    readonly typeVersion: number;
    readonly levelVersion: number;
  };
  readonly issues: readonly Issue[];
}

type InterfaceGeometry = "verified" | "incompatible" | "unresolved";
type InterfaceContinuity = "unjoined" | "reciprocal" | "nonreciprocal" | "missing_route" | "unresolved";

interface InterfaceEvidence {
  readonly id: string;
  readonly status: "unresolved" | "references_aligned" | "native_route_verified" | "native_attachment_verified";
  readonly geometry: InterfaceGeometry;
  readonly continuity: InterfaceContinuity;
  readonly joints: readonly NativeJoint[];
  readonly systemVersion?: number;
  readonly issues: readonly Issue[];
}

export interface NativeSubsystemReceipt {
  readonly format: "mutinybim-native-subsystem-v1";
  readonly modelId: string;
  readonly recipeId: string;
  readonly digest: string;
  readonly status: "layouts_verified" | "unresolved";
  readonly members: readonly MemberEvidence[];
  readonly interfaces: readonly InterfaceEvidence[];
}

const keyOf = (ref: Endpoint): string => `${ref.elementId}:${ref.port}`;
const matches = (link: Endpoint | undefined, ref: Endpoint): boolean => link?.elementId === ref.elementId && link.port === ref.port;
// Native rotation/rounding can produce -0. Use the same values the JSON receipt will carry.
const jsonPoint = ({ x, y, z }: RunPoint): RunPoint => ({ x: x + 0, y: y + 0, z: z + 0 });

function facing(issues: Issue[], left: NativeJoint, right: NativeJoint, spec: Interface): void {
  const subject = `${keyOf(left.ref)} / ${keyOf(right.ref)}`;
  const gap = connectorGap(left, right, "opposed");
  if (gap.offByMm > spec.toleranceMm) issues.push({ code: "joint_position", subject });
  if (len3(left.direction) === 0 || len3(right.direction) === 0 || gap.turnedDeg > spec.toleranceDeg) {
    issues.push({ code: "joint_direction", subject });
  }
}

function geometryResult(issues: readonly Issue[]): InterfaceGeometry {
  const incompatible = issues.some(({ code }) => code === "connector_service" || code === "connector_size"
    || code === "connector_shape" || code === "connector_end_type" || code === "route_element"
    || code === "joint_position" || code === "joint_direction");
  if (incompatible) return "incompatible";
  return issues.some(({ code }) => code !== "joint_link") ? "unresolved" : "verified";
}

/**
 * Review exactly the supplied native placement and connections. No route search, connect,
 * sizing, or host approval. Z at an interface includes that element's stored level offset.
 */
export function reviewNativeSubsystem(model: ModelState, input: NativeSubsystemRecipe): NativeSubsystemReceipt {
  const recipe = nativeSubsystemSchema.parse(input);
  const elements = model.elements;
  const validMembers = new Map<string, PartInstance>();
  const members = recipe.members.map((expected): MemberEvidence => {
    const part = elements[expected.id];
    const issues: Issue[] = [];
    const issue = (code: IssueCode) => issues.push({ code, subject: expected.id });
    if (part?.kind !== "part" || part.planned) {
      issue("member_missing");
      return { id: expected.id, role: expected.role, issues };
    }
    const type = elements[part.typeId];
    const level = elements[part.levelId];
    if (type?.kind !== "part_type" || part.typeId !== expected.typeId) issue("member_type");
    if (level?.kind !== "level" || part.levelId !== expected.levelId) issue("member_level");
    if (part.partition?.zone !== expected.zone) issue("member_zone");
    const atMm = jsonPoint({ ...part.position, z: part.offsetMm });
    const delta = Math.abs(((part.rotationDeg - expected.pose.rotationDeg) % 360 + 360) % 360);
    const mount = part.mount ?? "as_drawn";
    if (dist3(atMm, expected.pose.atMm) > expected.pose.toleranceMm || Math.min(delta, 360 - delta) > expected.pose.toleranceDeg
      || (expected.pose.mount !== undefined && expected.pose.mount !== mount)) issue("member_pose");
    if (issues.length === 0) validMembers.set(part.id, part);
    return {
      id: expected.id, role: expected.role,
      ...(type?.kind === "part_type" && level?.kind === "level" ? { observed: {
        typeId: part.typeId, levelId: part.levelId, zone: part.partition?.zone ?? null, atMm, rotationDeg: part.rotationDeg, mount,
        absoluteAtMm: jsonPoint({ ...atMm, z: atMm.z + level.elevationMm }),
        elementVersion: part.version, typeVersion: type.version, levelVersion: level.version,
      } } : {}),
      issues,
    };
  });

  const interfaces = recipe.interfaces.map((spec): InterfaceEvidence => {
    const issues: Issue[] = [];
    const joints: NativeJoint[] = [];
    const issue = (code: IssueCode, subject: string) => issues.push({ code, subject });
    const domain = spec.kind === "route" ? connectorDomainOf(spec.domain) : spec.connectorDomain;
    const endpoint = (ref: Endpoint): { world: WorldConnector; joint: NativeJoint; integrity: IntegrityPort; link?: Endpoint } | undefined => {
      const part = validMembers.get(ref.elementId);
      if (!part) { issue("member_unverified", ref.elementId); return; }
      const type = elements[part.typeId];
      const level = elements[part.levelId];
      if (type?.kind !== "part_type" || level?.kind !== "level") return;
      const integrity = integrityPortsOf(elements, part).find((p) => p.ref.port === ref.port);
      const world = integrity ? partConnector(part, type, ref.port) : null;
      if (!world || !integrity) { issue("connector_missing", keyOf(ref)); return; }
      if (world.connector.domain !== domain || world.connector.systemKind !== spec.service) {
        issue("connector_service", keyOf(ref));
      }
      // A connector family with its own native run domain needs a defined section.
      const usesNativeSection = RUN_DOMAINS.some((kind) => kind === domain && connectorDomainOf(kind) === domain);
      if (!integrity.profile && (spec.kind === "route" || usesNativeSection || world.connector.shape !== "none")) {
        issue("connector_profile_missing", keyOf(ref));
      }
      const widthAxis = type.definition.connectors.find((connector) => connector.id === ref.port)?.widthAxis;
      const widthDirection = widthAxis ? worldConnector(part, { ...world.connector, direction: widthAxis }).direction : undefined;
      const joint = {
        ref, atMm: jsonPoint({ ...world.position, z: world.position.z + level.elevationMm }),
        direction: jsonPoint(world.direction), elementVersion: part.version, domain: integrity.domain,
        service: integrity.systemKind ?? null, profile: integrity.profile, levelId: level.id,
        ...(widthDirection ? { widthDirection: jsonPoint(widthDirection) } : {}),
        ...(part.links?.[ref.port] ? { link: part.links[ref.port] } : {}),
      };
      return { world, joint, integrity, link: part.links?.[ref.port] };
    };

    const a = endpoint(spec.from);
    const b = endpoint(spec.to);
    if (a) joints.push(a.joint);

    function inspectIntegrity(left: IntegrityPort, right: IntegrityPort): void {
      const subject = keyOf(left.ref) + " / " + keyOf(right.ref);
      for (const found of jointIntegrityIssues(left, right)) {
        const code = found.check === "shape_mismatch" ? "connector_shape"
          : found.check === "size_mismatch" ? "connector_size"
          : found.check === "end_type_mismatch" ? "connector_end_type"
          : found.check === "service_mismatch" ? "connector_service" : undefined;
        if (code) issue(code, subject);
      }
    }

    if (spec.kind === "attachment") {
      if (b) joints.push(b.joint);
      let continuity: InterfaceContinuity = "unresolved";
      if (a && b) {
        facing(issues, a.joint, b.joint, spec);
        inspectIntegrity(a.integrity, b.integrity);
        if (!a.link && !b.link) continuity = "unjoined";
        else if (matches(a.link, b.joint.ref) && matches(b.link, a.joint.ref)) continuity = "reciprocal";
        else {
          continuity = "nonreciprocal";
          issue("joint_link", keyOf(a.joint.ref) + " / " + keyOf(b.joint.ref));
        }
      }
      const geometry = geometryResult(issues);
      const status = issues.length ? "unresolved" : continuity === "reciprocal" ? "native_attachment_verified" : "references_aligned";
      return { id: spec.id, status, geometry, continuity, joints, issues };
    }

    const system = elements[spec.systemId];
    const validSystem = system?.kind === "mep_system" && system.domain === spec.domain && system.systemKind === spec.service;
    if (!validSystem) issue("system_missing", spec.systemId);
    if (!spec.path?.length) issue("route_not_supplied", spec.id);
    let previous: { joint: NativeJoint; integrity: IntegrityPort; link?: Endpoint; size?: PortInfo["size"] } | undefined = a;
    let observedSteps = 0;
    let complete = a !== undefined && b !== undefined;
    function inspectPair(left: NonNullable<typeof previous>, right: NonNullable<typeof previous>): void {
      const subject = keyOf(left.joint.ref) + " / " + keyOf(right.joint.ref);
      if (!matches(left.link, right.joint.ref) || !matches(right.link, left.joint.ref)) issue("joint_link", subject);
      if (left.size && right.size && !sameSize(left.size, right.size)) {
        issue(left.integrity.profile?.shape === right.integrity.profile?.shape ? "connector_size" : "connector_shape", subject);
      }
      inspectIntegrity(left.integrity, right.integrity);
      facing(issues, left.joint, right.joint, spec);
    }
    function inspectMountedProfile(connector: WorldConnector, adjacent: { size?: PortInfo["size"]; integrity: IntegrityPort }, ref: Endpoint): void {
      if (!adjacent.size || !connectorAccepts(connector.connector, adjacent.size)) {
        issue(connector.connector.shape !== adjacent.integrity.profile?.shape ? "connector_shape" : "connector_size", keyOf(ref));
      }
    }
    for (const [i, step] of (spec.path ?? []).entries()) {
      const element = elements[step.elementId];
      if (!element) {
        issue("route_element_missing", step.elementId); previous = undefined; complete = false; continue;
      }
      observedSteps += 1;
      if ((element.kind !== "run_segment" && element.kind !== "run_fitting") || element.systemId !== spec.systemId || element.domain !== spec.domain) {
        issue("route_element", step.elementId); previous = undefined; complete = false; continue;
      }
      const level = elements[element.levelId];
      const nativePorts = integrityPortsOf(elements, element);
      const readPort = (name: string) => {
        const ref = { elementId: element.id, port: name };
        const info = portInfo(elements, ref);
        const integrity = nativePorts.find((p) => p.ref.port === name);
        if (!info?.size || !integrity || level?.kind !== "level") { issue("route_port", keyOf(ref)); return; }
        const joint = {
          ref, atMm: jsonPoint({ ...info.position, z: info.position.z + level.elevationMm }),
          direction: jsonPoint(info.direction), elementVersion: element.version,
          size: info.size, ...(info.link ? { link: info.link } : {}),
          domain: integrity.domain, service: integrity.systemKind ?? null, profile: integrity.profile, levelId: level.id,
        };
        joints.push(joint);
        return { joint, integrity, link: info.link, size: info.size };
      };
      const entry = readPort(step.enter);
      const exit = readPort(step.exit);
      if (!entry || !exit) complete = false;
      if (previous && entry) inspectPair(previous, entry);
      if (i === 0 && a && entry) inspectMountedProfile(a.world, entry, spec.from);
      previous = exit;
    }
    if (b) {
      joints.push(b.joint);
      if (spec.path?.length && previous) {
        inspectPair(previous, b);
        inspectMountedProfile(b.world, previous, spec.to);
      }
    }
    const continuity: InterfaceContinuity = !observedSteps ? "missing_route" : !complete ? "unresolved"
      : issues.some((entry) => entry.code === "joint_link") ? "nonreciprocal" : "reciprocal";
    return {
      id: spec.id, status: issues.length ? "unresolved" : "native_route_verified",
      geometry: geometryResult(issues), continuity, joints, issues,
      ...(validSystem ? { systemVersion: system.version } : {}),
    };
  });

  const stable = {
    format: "mutinybim-native-subsystem-v1" as const, modelId: model.modelId, recipeId: recipe.id,
    status: (members.some((row) => row.issues.length) || interfaces.some((row) => row.issues.length) ? "unresolved" : "layouts_verified") as NativeSubsystemReceipt["status"],
    members, interfaces,
  };
  return { ...stable, digest: payloadDigest(canonicalBytes({ recipe, ...stable })) };
}


const assemblySchema = z.object({
  id, subsystems: z.array(z.object({ id, members: z.array(member).min(1).max(16) }).strict()).min(2).max(12),
  boundaries: z.array(z.object({ fromSubsystem: id, toSubsystem: id, interface: interfaceSchema }).strict()).min(1).max(24),
}).strict();

export type NativeSubsystemAssembly = z.input<typeof assemblySchema>;
export interface NativeSubsystemAssemblyReceipt {
  readonly format: "mutinybim-native-subsystem-assembly-v1";
  readonly assemblyId: string;
  readonly modelId: string;
  readonly observedRevision: number;
  readonly status: "assembly_verified" | "unresolved";
  readonly digest: string;
  readonly subsystems: readonly { readonly id: string; readonly memberIds: readonly string[] }[];
  readonly boundaries: readonly (InterfaceEvidence & { readonly fromSubsystem: string; readonly toSubsystem: string })[];
  readonly members: NativeSubsystemReceipt["members"];
}

/** Keep subsystem ownership explicit. Delegate all geometric and service checks to the native interface reviewer. */
export function reviewNativeSubsystemAssembly(model: ModelState, input: NativeSubsystemAssembly): NativeSubsystemAssemblyReceipt {
  const assembly = assemblySchema.parse(input);
  const owners = new Map<string, string>();
  const peers = new Map<string, Set<string>>();
  const members: NativeSubsystemRecipe["members"] = [];
  for (const subsystem of assembly.subsystems) {
    if (peers.has(subsystem.id)) throw new Error("Subsystem IDs must be unique.");
    peers.set(subsystem.id, new Set());
    for (const item of subsystem.members) {
      if (owners.has(item.id)) throw new Error("Each member must belong to exactly one subsystem.");
      owners.set(item.id, subsystem.id);
      members.push(item);
    }
  }
  if (members.length > 60) throw new Error("Review up to 60 members in one assembly.");
  const consumed = new Map<string, Set<string>>();
  let steps = 0;
  for (const { fromSubsystem, toSubsystem, interface: boundary } of assembly.boundaries) {
    const fromPeers = peers.get(fromSubsystem), toPeers = peers.get(toSubsystem);
    if (!fromPeers || !toPeers || fromSubsystem === toSubsystem || owners.get(boundary.from.elementId) !== fromSubsystem || owners.get(boundary.to.elementId) !== toSubsystem) {
      throw new Error(`Boundary ${boundary.id} must connect one declared member from each of its two named subsystems.`);
    }
    for (const end of [boundary.from, boundary.to]) {
      const used = consumed.get(end.elementId) ?? new Set<string>();
      if (used.has(end.port)) throw new Error(`An assembly member connector cannot be claimed by two boundaries: ${keyOf(end)}.`);
      used.add(end.port);
      consumed.set(end.elementId, used);
    }
    if (boundary.kind === "route") steps += boundary.path?.length ?? 0;
    fromPeers.add(toSubsystem);
    toPeers.add(fromSubsystem);
  }
  if (steps > 200) throw new Error("Review up to 200 native route steps in one assembly.");
  const reachable = new Set(assembly.subsystems.slice(0, 1).map((row) => row.id));
  for (const group of reachable) for (const other of peers.get(group) ?? []) reachable.add(other);
  if (reachable.size !== peers.size) throw new Error("The declared boundaries must connect every subsystem in the assembly.");
  const native = reviewNativeSubsystem(model, { id: assembly.id, members, interfaces: assembly.boundaries.map((row) => row.interface) });
  const boundaries = native.interfaces.map((result, i) => {
    const declared = assembly.boundaries[i];
    if (!declared) throw new Error(`Interface ${result.id} was reviewed but no boundary declares it.`);
    return { ...result, fromSubsystem: declared.fromSubsystem, toSubsystem: declared.toSubsystem };
  });
  const accepted = native.status === "layouts_verified" && boundaries.every((row) => row.geometry === "verified" &&
    row.continuity === "reciprocal" && (row.status === "native_route_verified" || row.status === "native_attachment_verified"));
  const body: Omit<NativeSubsystemAssemblyReceipt, "digest"> = {
    format: "mutinybim-native-subsystem-assembly-v1", assemblyId: assembly.id, modelId: model.modelId, observedRevision: model.revision,
    status: accepted ? "assembly_verified" : "unresolved",
    subsystems: assembly.subsystems.map((row) => ({ id: row.id, memberIds: row.members.map((item) => item.id) })),
    boundaries, members: native.members,
  };
  return { ...body, digest: payloadDigest(canonicalBytes({ ...body, nativeEvidenceDigest: native.digest })) };
}
