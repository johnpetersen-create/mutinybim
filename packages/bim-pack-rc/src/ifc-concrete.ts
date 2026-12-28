import { MESH_GEOMETRY } from "@permitzip/bim-kernel";
import type { BimElement, ImportRuleDef } from "@permitzip/bim-pack/runtime";
import {
  createConcreteStructureSchema, placeConstructionJointSchema, placePenetrationSchema, planBounds,
  validateHostOpenings, validateJointElevation, validateRegions,
} from "./commands";
import { buildConcreteStructureMesh, type RcPenetrationSpec } from "./concrete";
import { concreteStructureRecord, constructionJointRecord, penetrationRecord } from "./elements";
import { RC_CLASS, RC_COMMAND, RC_KIND, RC_PARAM } from "./ids";

function list(value: unknown): unknown {
  if (typeof value !== "string" || value.length > 200_000) throw Error("Missing or oversized concrete data");
  return JSON.parse(value);
}

/** Restore native editing only when the parameters reproduce the entire world-space body.
 * Ordering is intentional. A retessellated or transformed body stays linked for inspection. */
export const concreteImport: ImportRuleDef = {
  id: RC_CLASS.concreteStructure,
  label: "Cast-in-place concrete structure",
  order: 5, // Resolve hosted reinforcement only after the concrete is verified.
  forKinds: [RC_KIND.concreteStructure],
  convert(p, ctx) {
    const params = p.properties.MutinyBIM_Parameters;
    const level = ctx.level(p);
    const mesh = p.geometry.meshes?.[0];
    if (!level || p.entity !== "IfcCivilElement" || p.objectType !== "CONCRETE_STRUCTURE" ||
        !params?.["mutiny.host_key"] || !mesh || p.geometry.meshes?.length !== 1 ||
        p.geometry.extrusions.length || p.geometry.sweptDisks?.length || p.geometry.unread !== MESH_GEOMETRY || p.hostedFeatures === null) {
      return { ok: false, reason: "a native concrete host requires one complete body and unambiguous hosted features on a mapped level" };
    }
    const id = ctx.idFor(p.sourceId);
    const levelId = level.id;
    const records: BimElement[] = [];
    const ids = new Set([id]);
    const pens: RcPenetrationSpec[] = [];
    const add = (record: BimElement, sourceId: string) => {
      const imported = { ...record, partition: ctx.partition(level), provenance: { ...ctx.provenance(p), ifcGlobalId: sourceId } };
      records.push(imported);
    };
    try {
      const { type: _type, ...host } = createConcreteStructureSchema.parse({
        type: RC_COMMAND.createConcreteStructure, id, levelId, name: params.name,
        concreteGrade: params[RC_PARAM.concreteGrade], nominalCoverMm: params[RC_PARAM.nominalCoverMm],
        translucent: params[RC_PARAM.translucent], regions: list(params["rc.regions_v1"]), note: params["rc.note"],
      });
      validateRegions(host.regions);
      for (const f of p.hostedFeatures ?? []) {
        const a = f.parameters;
        const key = ctx.idFor(f.sourceId);
        if (ids.has(key) || a.host_id !== params["mutiny.host_key"]) throw Error("Invalid feature identity");
        ids.add(key);
        const common = { id: key, hostId: id, levelId, note: a["rc.note"] };
        if (f.entity === "IfcVoidingFeature" && f.predefinedType === "HOLE") {
          const { type: _type, ...hole } = placePenetrationSchema.parse({
            type: RC_COMMAND.placePenetration, ...common, name: a.name, regionId: a.region_id,
            shape: a.shape, throughAxis: a["rc.through_axis"], centerUMm: a["rc.center_u_mm"], centerZMm: a["rc.center_z_mm"],
            diameterMm: a.diameter_mm, widthMm: a.width_mm, heightMm: a.height_mm,
          });
          pens.push(hole);
          const region = host.regions.find(r => r.id === hole.regionId);
          if (!region) throw Error("Missing penetration region");
          add(penetrationRecord({ ...hole, bounds2d: planBounds([region]) }, level.name, 0), f.sourceId);
        } else if (f.entity === "IfcSurfaceFeature" && f.objectType === "CONSTRUCTION_JOINT" && f.predefinedType === "USERDEFINED") {
          const { type: _type, ...joint } = placeConstructionJointSchema.parse({
            type: RC_COMMAND.placeConstructionJoint, ...common, label: a.label, elevationMm: a.elevation_mm,
            baseSlabTopZMm: a["rc.base_slab_top_z_mm"], regionIds: a["rc.region_ids"] === undefined ? undefined : list(a["rc.region_ids"]),
          });
          const kicker = a[RC_PARAM.kickerHeightMm];
          if (typeof kicker !== "number" || Math.abs(joint.elevationMm - joint.baseSlabTopZMm - kicker) > 1e-6) throw Error("Inconsistent kicker");
          const bounds2d = validateJointElevation(joint, host, "metric");
          add(constructionJointRecord({ ...joint, bounds2d }, level.name, 0), f.sourceId);
        } else throw Error("Unsupported concrete feature");
      }
      validateHostOpenings(host, pens, "metric");
      const body = buildConcreteStructureMesh(host, pens);
      // The writer rounds each local mesh coordinate to 0.01 mm. Allow half a step plus floating-point noise.
      if ((p.openings ?? 0) !== pens.length || (p.features?.length ?? 0) !== pens.length ||
          mesh.positionsMm.length !== body.positionsMm.length || mesh.indices.length !== body.indices.length ||
          !body.indices.every((v, i) => v === mesh.indices[i]) ||
          !body.positionsMm.every((v, i) => {
            const imported = mesh.positionsMm[i];
            return imported !== undefined && Math.abs(v - imported) <= 0.005001;
          })) {
        return { ok: false, reason: "the concrete parameters do not reproduce the IFC body and cuts" };
      }
      add(concreteStructureRecord(host, level.name, 0), p.sourceId);
      return { ok: true, records };
    } catch {
      return { ok: false, reason: "invalid native concrete regions, openings or construction joints" };
    }
  },
};
