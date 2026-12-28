import { add, cross, distance, dot, perp, scale, sub, unit, type Vec2 } from "@permitzip/bim-kernel";

/** Circular fillets for an explicit wire radius. Points and radius must use the same space. */
export function roundWireCorners(points: readonly Vec2[], radius: number): Vec2[] {
  if (points.length < 3 || !(radius > 0)) return [...points];
  // A waypoint on a straight run consumes no length. Keep reversals and endpoints.
  const pts = points.filter((p, i) => {
    const a = points[i - 1], b = points[i + 1];
    return !a || !b || dot(unit(sub(p, a)), unit(sub(b, p))) < 1 - 1e-10;
  });
  const bends = pts.map((p, i) => {
    const a = pts[i - 1], b = pts[i + 1];
    if (!a || !b) return;
    const incoming = unit(sub(p, a)), outgoing = unit(sub(b, p));
    const cosine = dot(incoming, outgoing);
    if (Math.abs(cosine) > 0.25) return;
    const turn = Math.atan2(cross(incoming, outgoing), cosine);
    const tangent = Math.tan(Math.abs(turn) / 2);
    const incomingLength = distance(a, p);
    const trim = Math.min(radius * tangent, incomingLength, distance(p, b));
    return { incoming, outgoing, turn, tangent, incomingLength, trim };
  });
  // Split a short shared leg equally unless one bend needs less. A terminal leg
  // is available to its only bend in full, even on the shortest device stub.
  for (let i = 1; i < bends.length; i++) {
    const a = bends[i - 1], b = bends[i];
    if (!a || !b) continue;
    const length = b.incomingLength;
    if (a.trim + b.trim <= length) continue;
    a.trim = Math.min(a.trim, Math.max(length / 2, length - b.trim));
    b.trim = length - a.trim;
  }

  const out: Vec2[] = [];
  function append(p: Vec2) {
    const last = out.at(-1);
    if (!last || distance(last, p) > 1e-8) out.push(p);
  }
  pts.forEach((p, i) => {
    const bend = bends[i];
    if (!bend) return append(p);
    const { incoming, outgoing, trim, tangent, turn } = bend;
    const start = sub(p, scale(incoming, trim));
    const center = add(start, scale(perp(incoming), Math.sign(turn) * trim / tangent));
    const radial = sub(start, center);
    append(start);
    for (let step = 1; step < 6; step++) {
      const angle = turn * step / 6;
      append(add(center, add(scale(radial, Math.cos(angle)), scale(perp(radial), Math.sin(angle)))));
    }
    append(add(p, scale(outgoing, trim)));
  });
  return out;
}
