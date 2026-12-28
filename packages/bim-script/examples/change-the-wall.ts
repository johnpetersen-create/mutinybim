// SPDX-License-Identifier: Apache-2.0
/**
 * Change one number, a wall's thickness, and bring its steel door frame along.
 *
 * Give a door's mark and a new thickness. The script finds the wall that door
 * is in and the walls joined to it, makes them that thick, works the pressed-
 * steel frame again from its own saved inputs, slides the door so its frame
 * wraps the new wall, and draws the frame's dimensions again. The blanks laid
 * out flat and the cut list use the same frame, so they change with it.
 *
 * It reports what the check says with only the wall changed, then with the
 * frame worked again, and the cut list before and after. Nothing here happens
 * by itself: one run does it. Undo puts it all back.
 *
 * It works on the shop that from-scratch-to-shop-drawings builds, on the
 * Showcase's build day sheet, and on any `building.hollowMetalFrame` door that
 * stands in a wall. Sizes are typical, to check with the shop.
 */
import { building, checks, defineScript, documents, units, type HollowMetalFrameSizes } from "@permitzip/bim-script";

const mm = units.mm;
type Length = ReturnType<typeof mm>;
const inMm = (length: Length) => Math.round(units.in_(length, "mm") * 100) / 100;
interface Place { readonly x: number; readonly y: number }

export default defineScript({
  kind: "edit",
  reads: { all: true },
  parameters: {
    door: { type: "text", label: "Door mark", default: "HM-26" },
    wall: { type: "quantity", kind: "length", unit: "mm", label: "New wall thickness", default: mm(190), min: mm(120), max: mm(220) },
  },
  notes: { publicNote: "Changed a wall's thickness and worked its steel door frame again to suit." },
  run(ctx, { door: mark, wall: thickness }) {
    const parts = ctx.model.ofKind("part");
    const doors = parts.filter((part) => part.mark === mark && !part.planned);
    const walls = ctx.model.ofKind("wall");
    const found = doors.flatMap((part) => {
      const { hostIds, joinedIds } = building.hollowMetalFrameWalls(ctx, part.id);
      return hostIds.flatMap((id) => {
        const host = walls.find((wall) => wall.id === id);
        return host ? [{ part, host, joinedIds }] : [];
      });
    });
    const [only] = found;
    if (!only || found.length > 1) {
      ctx.report("Nothing changed", only ? `${mark} matches more than one door or wall. Check the marks and host walls.` : `No door marked ${mark} stands in a wall here.`);
      return;
    }
    const { part, host, joinedIds } = only;
    const inputs = building.hollowMetalFrameInputs(ctx, part.typeId);
    if (!inputs || inputs.depth || inputs.throat) {
      ctx.report("Nothing changed", inputs ? `${mark} has a depth set by hand, so it doesn't follow a wall.` : `The saved frame inputs for ${mark} cannot be reproduced.`);
      return;
    }
    if (parts.some((other) => other.typeId === part.typeId && other.id !== part.id)) {
      ctx.report("Nothing changed", `${mark} shares its frame with another door. Give it a type of its own first.`);
      return;
    }
    if (Math.round(inMm(thickness) * 10) === Math.round(host.thickness * 10)) {
      ctx.report("Nothing changed", `${mark} already stands in a ${host.thickness} mm wall.`);
      return;
    }
    const sizes = (made: HollowMetalFrameSizes) => ({ throat: inMm(made.throat), depth: inMm(made.depth), blank: inMm(made.blankWidth) });
    const cut = (made: HollowMetalFrameSizes) => made.pieces.map((piece) => `${piece.qty} x ${piece.mark}, ${piece.name}, ${inMm(piece.width)} x ${inMm(piece.length)}`);

    // Show the intermediate clash in this working copy. The complete edit remains one undo.
    const connected = walls.filter((wall) => joinedIds.includes(wall.id));
    ctx.history.begin();
    ctx.edit({ type: "set_element_thickness", elementIds: [host.id], thicknessMm: inMm(thickness) });
    const says = () => checks.clashes(ctx, { ids: [part.id], involving: true, scope: "all" }).map(({ message }) => message);
    const wallOnly = says();
    ctx.history.undo(); // Determine frame ownership at the original wall thickness.

    // Use the same planner as Walk, so a second frame is never stranded on a joined wall.
    const affected = [host, ...connected.filter((wall) => wall.id !== host.id)].flatMap((wall) =>
      building.hollowMetalWallChange(ctx, wall.id, thickness).map((change) => ({ wall, change })));
    const changed = affected.find(({ change }) => change.partId === part.id)?.change;
    if (!changed) throw new Error(`Check which wall owns ${mark} before resizing it.`);
    const { before, after } = changed;
    const listed = cut(before);

    // The Main planner updates its generated drawings. Supplement the independent
    // example's own dimension IDs for ANY affected frame, regardless of selection.
    // Every pose and wall thickness here is from the original model.
    for (const { wall, change } of affected) {
      const original = parts.find(({ id }) => id === change.partId);
      if (original?.id !== "shop-door" || original.typeId !== "shop-frame") continue;
      const turn = ((original.rotationDeg ?? 0) * Math.PI) / 180;
      const into = { x: -Math.sin(turn), y: Math.cos(turn) };
      const center = (wall.start.x - original.position.x) * into.x + (wall.start.y - original.position.y) * into.y;
      const middle = { x: original.position.x + into.x * center, y: original.position.y + into.y * center };
      redraw(ctx, middle, into, { "WALL ": wall.thickness, "THROAT ": inMm(change.before.throat), "DEPTH ": inMm(change.before.depth) },
        { "WALL ": inMm(thickness), "THROAT ": inMm(change.after.throat), "DEPTH ": inMm(change.after.depth) }, inMm(change.after.depth) - inMm(change.before.depth));
    }

    const now = cut(after), worked = says();
    ctx.report(`${mark}: a ${host.thickness} mm wall to ${inMm(thickness)} mm`, { before: sizes(before), after: sizes(after), walls: connected.length });
    ctx.report("The check, with only the wall changed", wallOnly.length ? wallOnly : "Nothing found.");
    ctx.report("The check, with the frame worked again", worked.length ? worked : "Nothing found.");
    ctx.report("Cut list, what changed", now.flatMap((line, i) => (line === listed[i] ? [] : [{ was: listed[i] ?? "new", is: line }])));
    ctx.report("Hinge, strike and lock heights that moved", after.preps.filter((prep, i) => inMm(prep.fromFloor) !== inMm(before.preps[i]?.fromFloor ?? mm(-1))).length);
    ctx.label(`${mark}: wall and frame, ${host.thickness} mm to ${inMm(thickness)} mm`);
  },
});

type Script = Parameters<typeof building.level>[0];
/** The separate example's three known dimension IDs only. The saved points must still
 * measure the old sizes about the wall's middle. Nearby hand-drawn labels are not evidence of ownership. */
function redraw(ctx: Script, middle: Place, into: Place, oldSizes: Readonly<Record<string, number>>, sizes: Readonly<Record<string, number>>, grew: number): void {
  const items = ctx.model.ofKind("drawing_item");
  const distance = (p: Place) => (p.x - middle.x) * into.x + (p.y - middle.y) * into.y;
  let changed = false;
  for (const [id, prefix] of [["shop-jamb-wall", "WALL "], ["shop-jamb-throat", "THROAT "], ["shop-jamb-depth", "DEPTH "]] as const) {
    const item = items.find(({ id: candidate }) => candidate === id);
    if (!item) continue; // A drawing item intentionally deleted remains deleted.
    const old = oldSizes[prefix], size = sizes[prefix], [a, b] = item.points;
    if (item.ownerId !== "shop-jamb" || item.shape !== "dimension" || item.points.length !== 2 ||
        item.dim?.kind !== "linear" || item.dim.direction !== "vertical" || item.dim.chain !== undefined ||
        item.dim.prefix !== prefix || item.dim.textOverride !== undefined || item.dim.anchors3d?.length ||
        item.dim.refs?.length || old === undefined || size === undefined || !a || !b ||
        Math.abs(distance(a) + old / 2) > 0.1 || Math.abs(distance(b) - old / 2) > 0.1) {
      throw new Error(`The saved dimension ${id} was edited or no longer measures the old frame. Restore or remove it before changing the wall.`);
    }
    const point = (from: Place, side: number) => {
      const off = side * (size / 2) - distance(from);
      return { x: from.x + into.x * off, y: from.y + into.y * off };
    };
    ctx.edit({ type: "update_drawing_item", itemId: item.id, points: [point(a, -1), point(b, 1)] });
    changed = true;
  }
  if (!changed) return;
  const view = ctx.model.ofKind("view").find(({ id }) => id === "shop-jamb");
  const min = view?.cropMin, max = view?.cropMax;
  if (!view || !min || !max) return;
  const around = { x: Math.abs(into.x) * (grew / 2), y: Math.abs(into.y) * (grew / 2) };
  documents.setCrop(ctx, view.id, { from: { x: mm(min.x - around.x), y: mm(min.y - around.y) }, to: { x: mm(max.x + around.x), y: mm(max.y + around.y) } });
}
