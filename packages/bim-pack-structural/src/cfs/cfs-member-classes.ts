// SPDX-License-Identifier: Apache-2.0
import type { PackClass } from "@permitzip/bim-pack/runtime";
import type { CfsDeckRole } from "./cfs-deck-members";

/**
 * What a saved member is, so it lists and exports as that and not as an unnamed shape. IFC 4.3 has no cold-formed
 * steel types: the nearest documented entity and member is used, and a pair of sections is still the beam it acts as.
 */
export const CFS_MEMBER_CLASSES = {
  joist: { id: "struct.cfs_joist", label: "Steel joists", entity: "IfcBeam", predefinedType: "JOIST" },
  beam: { id: "struct.cfs_beam", label: "Steel framing girders and headers", entity: "IfcBeam", predefinedType: "BEAM" },
  edge: { id: "struct.cfs_edge_track", label: "Steel rim and band tracks", entity: "IfcBeam", predefinedType: "EDGEBEAM" },
  rafter: { id: "struct.cfs_rafter", label: "Steel rafters", entity: "IfcMember", predefinedType: "RAFTER" },
  post: { id: "struct.cfs_post", label: "Steel framing posts", entity: "IfcMember", predefinedType: "POST" },
  tie: { id: "struct.cfs_tie", label: "Steel rafter ties", entity: "IfcMember", predefinedType: "MEMBER" },
  brace: { id: "struct.cfs_brace", label: "Steel framing blocking and bridging", entity: "IfcMember", predefinedType: "BRACE" },
} as const;
const MEMBER_CLASS: Readonly<Record<CfsDeckRole, keyof typeof CFS_MEMBER_CLASSES>> = {
  joist: "joist", tail_joist: "joist", rim_track: "edge", band_track: "edge", girder: "beam", header: "beam", trimmer: "beam", ridge_beam: "beam", ridge_board: "beam", rafter_tie: "tie",
  rafter: "rafter", jack_rafter: "rafter", tail_rafter: "rafter", hip_rafter: "rafter", valley_rafter: "rafter", valley_plate: "edge", post: "post", blocking: "brace", strap: "brace",
};
export const cfsMemberClassOf = (role: CfsDeckRole): string => CFS_MEMBER_CLASSES[MEMBER_CLASS[role]].id;

export function cfsMemberClasses(parent: string): PackClass[] {
  return Object.values(CFS_MEMBER_CLASSES).map(({ id, label, entity, predefinedType }) => ({
    id, label, discipline: "structure", parent, ifc: { entity, predefinedType, typeEntity: `${entity}Type`, exportOnly: true, importsStated: true, import: { rule: "kernel.part", options: { category: "generic" } } },
    recognize: { elementKinds: ["part"], where: [{ path: "classId", op: "equals", value: id }] }, drawsUnder: "structure", hiddenAboveCut: true,
    description: `${label} of cold-formed steel, saved as parts from a steel floor or roof framing set.`,
  }));
}
