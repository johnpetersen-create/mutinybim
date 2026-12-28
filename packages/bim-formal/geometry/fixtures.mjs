const rectangle = (x0, x1, y0, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const room = (id, outer, holes) => ({ id, outer, ...(holes ? { holes } : {}) });
const fixture = (id, slab, rooms, expected) => ({ id, input: { unit: "mm", slab, rooms }, expected });

/** Named numerical controls. Coordinates are explicit millimetres and answers are square millimetres. */
export const rectangleOverlap = fixture("rectangles-with-a-triple-overlap",
  { outer: rectangle(0, 10000, 0, 2000) },
  [room("a", rectangle(-2000, 6000, 0, 2000)), room("b", rectangle(4000, 8000, 0, 2000)),
    room("c", rectangle(4500, 5500, 500, 1600)), room("touch", rectangle(10000, 12000, 0, 2000))],
  ["20000000", "16000000", "4000000", "4000000"]);

const lFloor = [[0, 0], [8000, 0], [8000, 3000], [3000, 3000], [3000, 8000], [0, 8000]];
const hole = rectangle(1000, 2000, 1000, 2000);

export const concaveDiagonal = fixture("perforated-concave-slab-with-diagonal-room",
  { outer: lFloor, holes: [hole] },
  [room("a", [[0, 0], [8000, 0], [0, 8000]]), room("b", rectangle(0, 3000, 0, 8000))],
  ["38000000", "33500000", "4500000", "18500000"]);

export const fractional = fixture("intersection-at-fractional-coordinates",
  { outer: rectangle(0, 4, 0, 4) },
  [room("a", [[0, 0], [4, 0], [0, 4]]), room("b", [[0, 0], [4, 0], [4, 2]])],
  ["16", "28/3", "20/3", "8/3"]);

export const separateDiagonals = fixture("rooms-only-share-a-diagonal",
  { outer: rectangle(0, 10000, 0, 10000) },
  [room("a", [[0, 0], [10000, 0], [10000, 10000]]), room("b", [[0, 0], [10000, 10000], [0, 10000]])],
  ["100000000", "100000000", "0", "0"]);

export const roomHole = fixture("room-with-its-own-hole",
  { outer: rectangle(0, 8, 0, 8) },
  [room("perforated", rectangle(0, 8, 0, 8), [rectangle("1/2", "2.5", "1.5", "5/2")])],
  ["64", "62", "2", "0"]);

export const totalKeys = ["floorArea", "coveredArea", "unclaimedArea", "overlapArea"];
export const totalsOf = (result) => totalKeys.map((key) => result[key].value);
export const oracleFixtures = [rectangleOverlap, concaveDiagonal, fractional, separateDiagonals, roomHole];
