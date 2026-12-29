import type * as WebIFC from "web-ifc";
import type { Mat4, Vec3 } from "./plan-geometry";

/** Reading single lines of an open IFC file, shared by the plan cut and the check of where its meshes sit. */
export type IfcApi = WebIFC.IfcAPI;

export function field(line: unknown, key: string): unknown {
  if (typeof line !== "object" || line === null || !(key in line)) return undefined;
  return Reflect.get(line, key);
}

export function refOf(value: unknown): number | undefined {
  const v = field(value, "value");
  return field(value, "type") === 5 && typeof v === "number" ? v : undefined;
}

export function numberOf(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  const v = field(value, "value");
  if (typeof v === "number") return v;
  const rep = field(value, "_representationValue");
  if (typeof rep === "number") return rep;
  const internal = field(value, "_internalValue");
  if (typeof internal === "string") {
    const n = Number(internal);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export function stringOf(value: unknown): string | undefined {
  const v = field(value, "value");
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

export function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function line(api: IfcApi, modelId: number, id: number): unknown {
  const l: unknown = api.GetLine(modelId, id);
  return l;
}

export function typeName(api: IfcApi, modelId: number, id: number): string {
  const code: unknown = api.GetLineType(modelId, id);
  if (typeof code !== "number" || !Number.isInteger(code)) throw new Error(`Invalid IFC type code for line #${id}.`);
  return api.GetNameFromTypeCode(code).toUpperCase();
}

export function directBodyItems(api: IfcApi, modelId: number, product: unknown): Set<number> {
  const result = new Set<number>();
  const shape = refOf(field(product, "Representation"));
  if (shape === undefined) return result;
  for (const r of listOf(field(line(api, modelId, shape), "Representations"))) {
    const id = refOf(r);
    if (id === undefined) continue;
    const rep = line(api, modelId, id);
    if (stringOf(field(rep, "RepresentationIdentifier"))?.toLowerCase() !== "body") continue;
    for (const item of listOf(field(rep, "Items"))) {
      const entity = refOf(item);
      if (entity !== undefined) result.add(entity);
    }
  }
  return result;
}

export function placement3d(api: IfcApi, modelId: number, id: number | undefined): Mat4 {
  if (id === undefined) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const p = line(api, modelId, id);
  const loc = point(api, modelId, refOf(field(p, "Location")));
  const z = direction(api, modelId, refOf(field(p, "Axis"))) ?? [0, 0, 1];
  const xRaw = direction(api, modelId, refOf(field(p, "RefDirection"))) ?? [1, 0, 0];
  return basis(loc, xRaw, z);
}

export function basis(origin: Vec3, xRaw: Vec3, zRaw: Vec3, scale = 1): Mat4 {
  const zl = Math.hypot(...zRaw);
  const z: Vec3 = [zRaw[0] / zl, zRaw[1] / zl, zRaw[2] / zl];
  const d = xRaw[0] * z[0] + xRaw[1] * z[1] + xRaw[2] * z[2];
  const xo: Vec3 = [xRaw[0] - d * z[0], xRaw[1] - d * z[1], xRaw[2] - d * z[2]];
  const xl = Math.hypot(...xo);
  const x: Vec3 = [xo[0] / xl, xo[1] / xl, xo[2] / xl];
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [x[0] * scale, x[1] * scale, x[2] * scale, 0, y[0] * scale, y[1] * scale, y[2] * scale, 0, z[0] * scale, z[1] * scale, z[2] * scale, 0, origin[0], origin[1], origin[2], 1];
}

export function point(api: IfcApi, modelId: number, id: number | undefined): Vec3 {
  if (id === undefined) return [0, 0, 0];
  const c = listOf(field(line(api, modelId, id), "Coordinates")).map((v) => numberOf(v) ?? 0);
  return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0];
}

export function direction(api: IfcApi, modelId: number, id: number | undefined): Vec3 | undefined {
  if (id === undefined) return undefined;
  const c = listOf(field(line(api, modelId, id), "DirectionRatios")).map((v) => numberOf(v) ?? 0);
  return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0];
}

export function enumToken(value: unknown): string | undefined {
  const raw = typeof value === "string" ? value.trim() : stringOf(value);
  if (!raw) return undefined;
  const cleaned = raw.replace(/^\.+|\.+$/g, "").trim().toUpperCase();
  return cleaned.length > 0 && cleaned !== "NOTDEFINED" ? cleaned : undefined;
}
