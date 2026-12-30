// SPDX-License-Identifier: Apache-2.0
import { roomMesh, type RoomMeshSpec } from "../src/airflow/room-mesh";
import { boxMesh } from "../src/airflow/room-mesh";
import { DEFAULT_SETTINGS, asRevision } from "@permitzip/bim-kernel";
const spec: RoomMeshSpec = { spaceId: "s", maxCellM: 0.5, maxCells: 1000 };
it("builds a right-handed six-patch grid and respects the cell budget", () => {
  const result = boxMesh(spec,[0,0,2],[4,3,2.5]);
  expect(result.mesh?.counts).toEqual([8,6,5]);
  expect(result.mesh?.cells).toBe(240);
  expect(result.mesh?.blockMeshDict).toContain("xMax { type patch; faces ((1 2 6 5)); }");
  expect(boxMesh({ ...spec, maxCells: 239 },[0,0,2],[4,3,2.5]).refused).toBeTruthy();
  expect(roomMesh({ modelId: "a", revision: asRevision(1), elements: {}, connections: [], settings: DEFAULT_SETTINGS },spec).refused).toBeTruthy();
});
