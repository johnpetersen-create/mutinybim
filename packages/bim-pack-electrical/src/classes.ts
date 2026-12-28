import { partRecognitionCondition, type PackClass } from "@permitzip/bim-pack/runtime";
import { equipmentRole } from "./connections/equipment-role";
import { ELECTRICAL_PROFILE_SERVICE_ROWS } from "./services/rows";

/**
 * First-party Electrical device subclasses under `mep.electrical_device` so
 * power plans can hide lighting controls (`electrical.lighting_control`) and
 * lighting plans can hide receptacles (`electrical.receptacle`) independently
 * through standard view `categoryOverrides`.
 */
export const ELECTRICAL_CLASSES: readonly PackClass[] = [
  // Exact inbound IFC homes follow the already registered profile service.
  // Existing native records without an explicit class keep their current recognition and graphics.
  ...ELECTRICAL_PROFILE_SERVICE_ROWS.flatMap((row): PackClass[] => {
    const hints = row.ifc.routeProfile;
    if (!hints) return [];
    // A standard carrier BEND is shared with conduit, so let its general fitting rule inspect the declared group.
    return (["segment", "elbow"] as const).filter((part) => part === "segment" || !!hints.elbow.objectType).map((part): PackClass => {
      const id = `${row.id}_${part}`;
      return { id, label: `${row.label} ${part}`, discipline: "electrical",
        ifc: { ...hints[part], import: { rule: part === "segment" ? "kernel.run_segment" : "kernel.run_fitting", options: { profileService: row.id } } },
        recognize: { elementKinds: [part === "segment" ? "run_segment" : "run_fitting"], where: [
          { path: "domain", op: "equals", value: "profile" }, { path: "classId", op: "equals", value: id },
        ] } };
    });
  }),
  {
    id: "electrical.transformer",
    label: "Transformers",
    parent: "mep.electrical_equipment",
    discipline: "electrical",
    recognize: {
      partCategories: ["electrical_equipment"],
      where: [partRecognitionCondition("electrical.transformer", (part, type) => equipmentRole(part, type) === "transformer")],
    },
  },
  {
    id: "electrical.receptacle",
    label: "Receptacles",
    parent: "mep.electrical_device",
    discipline: "electrical",
    ifc: { entity: "IfcOutlet", predefinedType: "POWEROUTLET", typeEntity: "IfcOutletType" },
    recognize: {
      partCategories: ["electrical_device"],
      where: [{ path: "family", op: "contains", value: "receptacle" }],
    },
  },
  {
    id: "electrical.lighting_control",
    label: "Lighting controls & switches",
    parent: "mep.electrical_device",
    discipline: "electrical",
    ifc: { entity: "IfcSwitchingDevice", typeEntity: "IfcSwitchingDeviceType" },
    recognize: {
      partCategories: ["electrical_device"],
      where: [{ path: "param.device_role", op: "equals", value: "lighting_control" }],
    },
  },
];
