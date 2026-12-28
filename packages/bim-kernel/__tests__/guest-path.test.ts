// SPDX-License-Identifier: Apache-2.0
import { KERNEL_PLAY } from "../src/play/kernel-kinds";
import type { BimElement } from "../src/types";
import type { PlayContext } from "../src/play/face";

it.each(["wall", "component"] as const)("keeps only surveyed geometry on a guest %s path", kind => {
  const face = KERNEL_PLAY[kind];
  if (!face || !face.shape) throw Error("missing guest shape");
  const point = { x: 200, y: 100, future: "private" };
  const placement = {
    kind: "path", levelId: "L1", start: { ...point, x: 0 }, lateral: "center", offsetMm: 20,
    startStationMm: 900, future: "private",
    segments: [{ kind: "line", to: point, future: "private" }, { kind: "arc", to: { ...point, y: 300 }, bulge: 0.2, future: "private" }],
    profile: [{ stationMm: 900, elevationMm: 100, future: "private" }],
  };
  const guest = face.shape({ kind, placement, wallType: "Wall" } as unknown as BimElement, {} as PlayContext);
  expect(guest?.placement).toEqual({
    kind: "path", levelId: "L1", start: { x: 0, y: 100 }, lateral: "center", offsetMm: 20, startStationMm: 900,
    segments: [{ kind: "line", to: { x: 200, y: 100 } }, { kind: "arc", to: { x: 200, y: 300 }, bulge: 0.2 }],
    profile: [{ stationMm: 900, elevationMm: 100 }],
  });
  expect(placement.segments[0]?.future).toBe("private");
});
