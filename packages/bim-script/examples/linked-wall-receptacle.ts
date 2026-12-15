import { defineScript, equipment, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, linked: true, kinds: ["part_type"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.ofKind("level")[0];
    const wall = level && ctx.model.linkedWalls({ levelId: level.id })[0];
    if (!level || !wall) {
      ctx.report("Linked wall", "Load a linked IFC with a wall on the first level.");
      return;
    }
    // The Showcase partition already has a receptacle at its midpoint.
    const at = { x: wall.start.x + (wall.end.x - wall.start.x) / 4, y: wall.start.y + (wall.end.y - wall.start.y) / 4 };
    const toward = { x: at.x + wall.normalLeft.x * 500, y: at.y + wall.normalLeft.y * 500 };
    const snap = ctx.model.snapToLinkedWall(at, { levelId: level.id, modelId: wall.linkedModelId, preferRoomSidePoint: toward });
    if (!snap) throw new Error("No finish face within reach.");
    ctx.note({ publicNote: "Place a wall-mounted duplex on the first linked partition." });
    const part = equipment.place(ctx, { level: level.id, type: "builtin:duplex-receptacle@1",
      at: { x: units.mm(snap.pointOnFace.x), y: units.mm(snap.pointOnFace.y) }, height: units.in(18) });
    ctx.edit({ type: "set_part_host", ids: [part.id], host: snap.host });
    ctx.report("Linked wall", { partId: part.id, globalId: snap.host.globalId, stationMm: snap.stationMm });
  },
});
