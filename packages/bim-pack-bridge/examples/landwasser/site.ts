import type { SiteScatterInstance } from "@permitzip/bim-kernel";
import { crc32, deflateSync } from "node:zlib";
import { levelId, plan, radius } from "./geometry";
import type { Landwasser } from "./model";
import { groundDm, horizon, stream } from "./relief";
import { Scenery, type Point } from "./scenery";

const minX = -148, minY = -124, step = 4;
const height = (i: number, j: number) => groundDm[j]![i]! / 10;

// Match the diagonal and spacing used by the editor's 64 x 64 imagery drape.
function elevation(x: number, y: number) {
  const a = (x - minX) / step, b = (y - minY) / step;
  const i = Math.floor(a), j = Math.floor(b), u = a - i, v = b - j;
  return height(i, j) * (1 - Math.max(u, v)) + height(i + 1, j + 1) * Math.min(u, v)
    + height(i + 1, j) * Math.max(0, u - v) + height(i, j + 1) * Math.max(0, v - u);
}

function randomSequence() {
  let seed = 1729;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// A small RGB PNG generated from slope and height. No aerial photograph of a second bridge under the arches.
function groundCover() {
  const size = 256, random = randomSequence();
  const data = Buffer.alloc(size * (size * 3 + 1));
  let cursor = 0;
  for (let row = 0; row < size; row++) {
    cursor++; // PNG filter 0
    for (let col = 0; col < size; col++) {
      const x = minX + col + 0.5, y = minY + size - row - 0.5;
      const z = elevation(x, y);
      const slope = Math.hypot(elevation(x + 0.4, y) - elevation(x - 0.4, y),
        elevation(x, y + 0.4) - elevation(x, y - 0.4)) / 0.8;
      const gravel = z < -60 && slope < 0.48;
      const color = gravel ? [174, 167, 146] : slope + random() * 0.4 > 1 ? [146, 139, 128] : [79, 104, 60];
      const shade = 0.78 + random() * 0.37 + Math.sin(z * 2 + x / 3) * 0.065;
      for (const channel of color) data[cursor++] = Math.round(channel * shade);
    }
  }
  const uint = (x: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(x); return b; };
  const chunk = (tag: string, bytes: Buffer) => {
    const body = Buffer.concat([Buffer.from(tag), bytes]);
    return Buffer.concat([uint(bytes.length), body, uint(crc32(body))]);
  };
  const header = Buffer.concat([uint(size), uint(size), Buffer.from([8, 2, 0, 0, 0])]);
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(data)), chunk("IEND", Buffer.alloc(0))]);
  return "data:image/png;base64," + png.toString("base64");
}

function forest() {
  const random = randomSequence(), approach = plan(71000);
  const conifers: SiteScatterInstance[] = [], broadleaf: SiteScatterInstance[] = [];
  for (let i = 0; i < 55; i++) for (let j = 0; j < 55; j++) {
    const x = minX + 2 + 4.6 * i + random() * 4, y = minY + 2 + 4.6 * j + random() * 4;
    const z = elevation(x, y);
    const across = (y - approach.y / 1000) * Math.cos(0.71) - (x - approach.x / 1000) * Math.sin(0.71);
    if (x > 60 && Math.abs(across) < 7) continue;
    if (x > -76 && Math.abs(Math.hypot(x, 100 - y) - 100) < 7) continue;
    if (z < -61 || random() > 0.5 || Math.hypot(elevation(x + 1, y) - z, elevation(x, y + 1) - z) > 1.4) continue;
    const pine = random() > 0.15;
    (pine ? conifers : broadleaf).push({ x: Math.round(x * 1000), y: Math.round(y * 1000),
      z: Math.round(z * 1000) - 550, scale: 0.95 + random() * (pine ? 1.75 : 0.65), rotationDeg: random() * 360 });
  }
  return [{ id: "pines", assetId: "civil.evergreen_cypress", instances: conifers },
    { id: "trees", assetId: "civil.deciduous_tree", instances: broadleaf }];
}

function mountains() {
  const mesh = new Scenery();
  // Stitch the local square to successively more circular rings of distant elevations.
  function ring(r: number, heights?: number[]): Point[] {
    return Array.from({ length: 64 }, (_, i) => {
      const t = (i % 16) / 8 - 1;
      const [u, v] = ([[t, -1], [1, t], [-t, 1], [-1, -t]] as const)[Math.floor(i / 16)]!;
      const blend = Math.min(1, (r - 128) / 560);
      const scale = r * (1 - blend + blend / Math.hypot(u, v));
      return [-20 + scale * u, 4 + scale * v, heights ? heights[i]! / 10 : height(32 + u * 32, 32 + v * 32)];
    });
  }
  let inner = ring(128);
  for (const { radius: r, heightsDm } of horizon) {
    const outer = ring(r, heightsDm);
    const color = r < 250 ? "#405d4c" : r < 530 ? "#587568" : r < 900 ? "#708d88" : "#93adba";
    for (let i = 0; i < 64; i++) {
      const j = (i + 1) % 64;
      mesh.triangle(color, inner[i]!, outer[i]!, outer[j]!);
      mesh.triangle(color, inner[i]!, outer[j]!, inner[j]!);
    }
    inner = outer;
  }
  return mesh;
}

function river() {
  const water = new Scenery(), random = randomSequence();
  let prev: Point[] = [];
  for (let i = 0; i < stream.length; i++) {
    const [x, y, z] = stream[i]!;
    const before = stream[Math.max(0, i - 1)]!, after = stream[Math.min(i + 1, stream.length - 1)]!;
    const angle = Math.atan2(after[0] - before[0], after[1] - before[1]);
    const row: Point[] = [];
    for (let j = 0; j <= 12; j++) {
      const d = (j - 6) * (0.78 + random() * 0.1);
      const p: Point = [x + d * Math.cos(angle), y - d * Math.sin(angle), z + random() * 0.1];
      row.push(p);
      if (i && j) {
        const color = j < 3 || j > 10 ? "#62a49a" : random() < 0.3 ? "#358880" : "#379292";
        water.triangle(color, prev[j - 1]!, prev[j]!, p);
        water.triangle(color, prev[j - 1]!, p, row[j - 1]!);
        if ((j <= 2 || j >= 11) && random() < 0.6) {
          const r = 0.25 + 0.45 * random();
          water.rod("#858477", [p[0], p[1], z - r], [p[0] + r / 3, p[1], z + r / 2], r, 7);
        }
      }
    }
    prev = row;
  }
  return water;
}

function portal() {
  const asset = new Scenery(), stone = "#e0cbaa", dark = "#090f10";
  asset.box("#887563", [4.36, 0, 2.1], [8.5, 9.3, 12.6]);
  asset.box("#c5bca7", [4.1, 0, 8.63], [9.05, 9.8, 0.57]);
  asset.box(dark, [0.06, 0, 1.55], [0.18, 4.98, 4.48]);
  asset.rod(dark, [-0.04, 0, 3.8], [0.16, 0, 3.8], 2.49, 40);
  for (const side of [-1, 1]) asset.box(stone, [-0.15, side * 2.88, 1.5], [0.53, 0.78, 4.7]);
  for (let i = 0; i < 21; i++) {
    const a = (i + 0.5) * Math.PI / 21;
    asset.box(stone, [-0.13, 2.89 * Math.cos(a), 3.8 + 2.89 * Math.sin(a)], [0.61, 0.45, 0.84], a - Math.PI / 2);
  }
  return asset;
}

export function addSite(scene: Landwasser) {
  scene.apply({ type: "set_site_location", location: { latitudeDeg: 46.680965, longitudeDeg: 9.675925,
    elevationMm: 1052000, timeZoneOffsetHours: 1, label: "Landwasserviadukt · Filisur, Graubünden" } });
  scene.apply({ type: "set_true_north", angleDeg: 162.46749 });
  scene.apply({ type: "civil.build_grading_surface", id: "swiss-relief", name: "Landwasser · swissALTI3D",
    sourceNotice: "© swisstopo, swissALTI3D 2023 · 4 m grid adjusted locally at track level",
    levelId, role: "existing", linearUnit: "m", featureLineIds: [],
    spotPoints: groundDm.flatMap((row, j) => row.map((dm, i) => ({
      xMm: (minX + i * step) * 1000, yMm: (minY + j * step) * 1000, elevationMm: dm * 100,
    }))),
  });
  scene.apply({ type: "set_site_visual_context", imageryDrape: {
    uri: groundCover(), boundsMm: { minX: -148000, minY: -124000, maxX: 108000, maxY: 132000 },
    attribution: "Ground cover derived from swissALTI3D © swisstopo",
  }, scatterGroups: forest() });
  scene.visual("portal", "Tunnel entrance", portal(), [8500, 9300, 8800], [4250, 0, 4400]);
  scene.place("portal", "Landwasser-tunnel", plan(-70200), 180 - 70200 / radius * 180 / Math.PI);
  scene.visual("river", "Landwasser", river(), [1000, 1000, 150], [-19000, 0, -64200]);
  scene.place("river", "Landwasser-river", { x: 0, y: 0 });
  scene.visual("alps", "Albula valley · © swisstopo", mountains(), [100, 100, 100], [-148000, 0, 42000]);
  scene.place("alps", "Terrain-horizon", { x: 0, y: 0 });
}
