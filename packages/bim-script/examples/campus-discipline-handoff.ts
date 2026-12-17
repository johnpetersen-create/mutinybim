// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, type CampusDisciplineHandoff } from "@permitzip/bim-script";

const input: CampusDisciplineHandoff = { datumLevelId: "L1", buildings: [
  { buildingId: "studio", buildingType: "Design studio", slabId: "slab-l1-main", levelIds: ["L1", "L2"],
    spaceIds: ["sp-102", "sp-103", "sp-104", "sp-105"], structureIds: ["col-l1-1"], equipmentIds: ["rtu-1"], zoneIds: ["zone-thermal-rtu1"],
    systems: [{ systemId: "sys-sa", memberIds: ["sa-main-s3"] }] },
  { buildingId: "data-hall", buildingType: "Data hall", slabId: "slab-dh-l1", levelIds: ["L1"],
    spaceIds: ["sp-214", "sp-217"], structureIds: ["col-dh-D2-DB"], equipmentIds: ["dc-cdu-1", "dc-ups-a1"], zoneIds: [],
    systems: [{ systemId: "show-hall-supply", memberIds: ["show-hall-supply-s1", "show-hall-supply-s2"] },
      { systemId: "show-hall-tray", memberIds: ["show-hall-tray-s1"] }] },
] };

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["slab-l1-main", "sp-102", "sp-103", "sp-104", "sp-105", "col-l1-1", "rtu-1", "zone-thermal-rtu1", "sys-sa", "sa-main-s3",
    "slab-dh-l1", "sp-214", "sp-217", "col-dh-D2-DB", "dc-cdu-1", "dc-ups-a1", "show-hall-supply", "show-hall-supply-s1", "show-hall-supply-s2",
    "show-hall-tray", "show-hall-tray-s1"] },
  parameters: {},
  run(ctx) {
    ctx.label("Review each synthetic building's selected discipline records");
    ctx.report("Campus discipline handoff", building.readCampusDisciplineHandoff(ctx, input));
  },
});
