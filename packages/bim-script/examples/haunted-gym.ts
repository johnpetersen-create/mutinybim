/**
 * A haunted trampoline hall to play in: spooky, never gory.
 *
 * The hall closed years ago and nobody told the mascots. Cross the old
 * trampolines, find the key, get the power back on and get out. Two of the
 * beds give way. The mascots chase whoever they see; hide in a wardrobe, get
 * onto the court, or wind the music box. Being caught sends you back to the
 * start with a funny line. A gentle play leaves the surprise out. Up to four
 * play it together and share the list of things to do.
 *
 * Nothing here is special to this game. Every rule is one `games.save` takes
 * from any script, so change the story, the parts or the cast and it is a
 * different game: `hide-and-seek` uses the same words with nothing scary.
 *
 * - Swap a character: give the id of any part type with an avatar as
 *   `mascot`, `ghost` or `player`.
 * - Swap a finish: each name in FINISH takes a color or a material's id.
 * - Play it in a gym that is already modeled: give `gymLevel`, `gymParts`
 *   and `gymPlaces`, with an element's id or a spot in metres for each name
 *   (the report "Names to fill in" lists them). Nothing is built then.
 *   `games.reuse` does the same for the saved game in another project.
 *
 * Run it: `npm run example -- haunted-gym`.
 */
import { building, defineScript, equipment, games, parts, units, type GameActivity, type GamePlace, type GameSpec, type PartBuilder, type ScriptContext, type ViewAtmosphere } from "@permitzip/bim-script";

const mm = units.mm;
const m = units.m;
const at = (x: number, y: number) => ({ x: m(x), y: m(y) });
const area = (x: number, y: number, long: number, wide: number) => ({ ...at(x, y), size: at(long, wide) });

/** What everything is made of: a color, or the id of a material with a picture. */
const FINISH = {
  frame: "#5d6670", chrome: "#a9b1b8", rust: "#8a5a3c", dark: "#1b1d22",
  pad: "#2f5d8c", padEdge: "#24486d", padWorn: "#9db0bf", foam: "#d9c77a", stitch: "#e8e4d4",
  bed: "#22252b", bedOld: "#45443f", mark: "#c9443a", tape: "#b7bcc2", caution: "#e0b32e",
  skirt: "#6b2f3a", skirtSeam: "#4d2029",
  wood: "#7d5637", woodDark: "#55371f", brass: "#b8913f", paper: "#d8cfb4",
  locker: "#4f6b66", lockerDark: "#33474a", dent: "#465f5b",
  fur: "#c98a3d", furDark: "#8f5c22", belly: "#e8d3a6", suit: "#7a3150", eye: "#f7f3df", glow: "#fff2a8",
  shadow: "#15161c", shadowEdge: "#2a2c38",
};
type Finish = (typeof FINISH)[keyof typeof FINISH];
type XYZ = readonly [x: number, y: number, z: number];

type Ring = readonly [z: number, halfX: number, halfY: number, x?: number, y?: number];

/**
 * The same outlines with more between them, at every multiple of `every`, so that the side bends as a ball's does and never
 * bulges past the ones given. Shapes that share `every` share the heights, and a part holds 100 of those.
 */
function curved(rings: readonly Ring[], every: number): readonly Ring[] {
  if (every === 0) return rings;
  // A ball's half size squared bends evenly with height; the middle just shifts.
  const rows = rings.map(([z, halfX, halfY, x = 0, y = 0]) => [z, halfX ** 2, halfY ** 2, x, y]);
  const rise = (i: number, k: number) => ((rows[i + 1]?.[k] ?? 0) - (rows[i]?.[k] ?? 0)) / ((rows[i + 1]?.[0] ?? 0) - (rows[i]?.[0] ?? 0));
  const slope = (i: number, k: number) => {
    if (i === 0) return rise(0, k);
    if (i === rows.length - 1) return rise(i - 1, k);
    const [below, above] = [rise(i - 1, k), rise(i, k)];
    return below * above <= 0 ? 0 : (2 * below * above) / (below + above);
  };
  return rings.flatMap((ring, i) => {
    const [z] = ring;
    const top = rings[i + 1]?.[0] ?? z;
    const heights = Array.from({ length: Math.ceil((top - z) / every) }, (_, n) => (Math.floor(z / every) + 1 + n) * every).filter((height) => height > z + every / 4 && height < top - every / 4);
    return [ring, ...heights.map((height): Ring => {
      const gap = top - z;
      const t = (height - z) / gap;
      const value = (k: number) => {
        const [from = 0, to = 0] = [rows[i]?.[k], rows[i + 1]?.[k]];
        return from + (to - from) * t * t * (3 - 2 * t) + gap * (t * (1 - t) ** 2 * slope(i, k) - t * t * (1 - t) * slope(i + 1, k));
      };
      return [height, Math.sqrt(value(1)), Math.sqrt(value(2)), value(3), value(4)];
    })];
  });
}

/** A few words for modeling in millimetres. Each returns the ids it made. */
function shaping(b: PartBuilder) {
  let n = 0;
  const id = () => `s${++n}`;
  const kit = {
    /** A block by the middle of its base. */
    block(material: Finish, [x, y, z]: XYZ, [length, width, height]: XYZ): string {
      const made = id();
      b.box({ length: mm(length), width: mm(width), height: mm(height) }, { x: mm(x), y: mm(y), base: mm(z), id: made, material });
      return made;
    },
    /** A round bar by its middle. */
    rod(material: Finish, axis: "x" | "y" | "z", [x, y, z]: XYZ, diameter: number, length: number): string {
      const made = id();
      b.cylinder({ diameter: mm(diameter), length: mm(length), axis }, { x: mm(x), y: mm(y), z: mm(z), id: made, material });
      return made;
    },
    /**
     * A skin over outlines stacked up: height, half sizes and middle of each. `square` 2 is round, 8 nearly a box.
     * `every` adds outlines that often, on a curve, for a shape people see up close.
     */
    skin(material: Finish, rings: readonly Ring[], square = 2, corners = 18, every = 0): string {
      const made = id();
      const out = (v: number, half: number) => Math.round(Math.sign(v) * Math.abs(v) ** (2 / square) * half * 10) / 10;
      b.loft(curved(rings, every).map(([z, halfX, halfY, x = 0, y = 0]) => ({
        on: "plan" as const, at: mm(z),
        profile: parts.polygon(Array.from({ length: corners }, (_, i) => {
          const a = ((i + 0.5) / corners) * 2 * Math.PI;
          return [mm(out(Math.cos(a), halfX)), mm(out(Math.sin(a), halfY))] as const;
        })).at(mm(x), mm(y)),
      })), { id: made, material });
      return made;
    },
    /** A flat shape in a view, from one depth to another. */
    slab(on: "plan" | "front" | "side", material: Finish, outline: readonly (readonly [number, number])[], from: number, to: number): string {
      const made = id();
      b.extrude(parts.polygon(outline.map(([u, v]) => [mm(u), mm(v)] as const)), { on, from: mm(from), to: mm(to), id: made, material });
      return made;
    },
    /** The same again, along a line. */
    row(of: string, along: "x" | "y" | "z", count: number, spacing: number): string[] {
      if (count < 2) return [of];
      const made = id();
      b.pattern([of], { along, count, spacing: mm(spacing) }, { id: made });
      return [of, made];
    },
    /** The same on the other side. */
    other(ids: readonly string[], across: "x" | "y" = "y"): string[] {
      const made = id();
      b.mirror(ids, { across }, { id: made });
      return [made];
    },
  };
  return kit;
}

const DECK = 1000;
const BED = 2300;
const BEDS = [-2900, 0, 2900].flatMap((x) => [-1400, 1400].map((y) => ({ x, y })));

/** The raised court: padded walkways round six openings, springs' rails, legs, a skirt, steps and the foam below. */
function court() {
  const b = parts.part("Trampoline court", { type: "Six beds, raised", category: "generic" });
  const { block, rod, skin, slab, row } = shaping(b);
  const pad = (x: number, y: number, length: number, width: number, worn = false) => {
    // Soft edges: the cover curves over the foam.
    skin(FINISH.pad, [[925, length / 2 - 4, width / 2 - 4, x, y], [950, length / 2, width / 2, x, y], [985, length / 2, width / 2, x, y], [DECK, length / 2 - 22, width / 2 - 22, x, y]], 14, 28);
    const long = length >= width;
    const [run, across] = long ? [length, width] : [width, length];
    const count = Math.floor((run - 160) / 110);
    for (const side of [-1, 1]) {
      const off = side * (across / 2 - 45);
      const first = -((count - 1) * 110) / 2;
      const stitch = long ? block(FINISH.stitch, [x + first, y + off, DECK - 1], [60, 5, 3]) : block(FINISH.stitch, [x + off, y + first, DECK - 1], [5, 60, 3]);
      row(stitch, long ? "x" : "y", count, 110);
    }
    if (!worn) return;
    // Worn through to the cloth, and the foam showing at the corner.
    slab("plan", FINISH.padWorn, [[x - 210, y - 60], [x - 90, y - 120], [x + 130, y - 95], [x + 220, y + 20], [x + 60, y + 115], [x - 150, y + 90]], DECK - 2, DECK + 1);
    slab("plan", FINISH.foam, [[x + 60, y - 40], [x + 140, y - 55], [x + 165, y + 10], [x + 95, y + 45]], DECK - 1, DECK + 2);
  };
  for (const s of [-1, 1]) {
    pad(s * 4375, 0, 650, 5800, s < 0);
    pad(s * 1450, 0, 600, 5800, s > 0);
    for (const x of [-2900, 0, 2900]) pad(x, s * 2725, BED, 350);
  }
  for (const x of [-2900, 0, 2900]) pad(x, 0, BED, 500, x === 0);

  // The rail each bed's springs hook onto.
  for (const { x, y } of BEDS) for (const s of [-1, 1]) {
    rod(FINISH.frame, "x", [x, y + (s * BED) / 2, 915], 48, BED + 48);
    rod(FINISH.frame, "y", [x + (s * BED) / 2, y, 915], 48, BED + 48);
  }
  // Legs with feet, a low rail between them, and rust where they meet.
  for (const s of [-1, 1]) {
    row(rod(FINISH.frame, "z", [-4620, s * 2820, 460], 60, 920), "x", 7, 1540);
    row(rod(FINISH.dark, "z", [-4620, s * 2820, 8], 150, 16), "x", 7, 1540);
    row(rod(FINISH.rust, "z", [-4620, s * 2820, 150], 68, 60), "x", 7, 1540);
    rod(FINISH.frame, "x", [0, s * 2820, 150], 42, 9240);
    // The skirt, sewn from panels, faded and patched.
    block(FINISH.skirt, [0, s * 2880, 30], [9380, 12, 890]);
    row(block(FINISH.skirtSeam, [-4500, s * 2888, 30], [16, 8, 890]), "x", 10, 1000);
    block(FINISH.skirt, [s * 4685, 0, 30], [12, 5760, 890]);
    row(block(FINISH.skirtSeam, [s * 4693, -2400, 30], [8, 16, 890]), "y", 5, 1200);
  }
  slab("side", FINISH.padWorn, [[1200, 260], [1520, 240], [1560, 520], [1240, 560]], 2882, 2892);

  // Steps up, with grip strips and a rail each side.
  [250, 500, 750].forEach((height, i) => {
    const x = -4700 - 300 * (3 - i) + 150;
    block(FINISH.wood, [x, 0, height - 40], [310, 1600, 40]);
    block(FINISH.woodDark, [x + 140, 0, 0], [20, 1560, height - 40]);
    block(FINISH.dark, [x - 100, 0, height], [40, 1500, 3]);
  });
  for (const y of [-830, 830]) {
    block(FINISH.woodDark, [-5150, y, 0], [900, 40, 240]);
    for (const x of [-5560, -4760]) rod(FINISH.chrome, "z", [x, y, 850], 42, 1700);
    rod(FINISH.chrome, "x", [-5160, y, 1700], 42, 842);
  }

  // Foam blocks below, thrown in any way round.
  const foams: readonly Finish[] = [FINISH.foam, FINISH.pad, FINISH.mark];
  BEDS.forEach(({ x, y }, bed) => {
    for (let i = 0; i < 9; i++) {
      const [cx, cy] = [x + ((i % 3) - 1) * 640 + ((bed + i) % 2) * 90, y + (Math.floor(i / 3) - 1) * 640];
      const turn = ((bed * 37 + i * 53) % 90) * (Math.PI / 180);
      const corner = (k: number) => [cx + 210 * Math.cos(turn + (k * Math.PI) / 2), cy + 210 * Math.sin(turn + (k * Math.PI) / 2)] as const;
      slab("plan", foams[(bed + i) % 3] ?? FINISH.foam, [corner(0), corner(1), corner(2), corner(3)], 0, 230 + ((bed + i * 5) % 4) * 30);
    }
  });
  return b.build();
}

/** One bed: a woven mat on springs. A tired one trembles underfoot, and drops when a rule says so. */
function bed(tired: boolean) {
  const b = parts.part(tired ? "Tired trampoline bed" : "Trampoline bed", { type: "1900 mat", category: "generic" });
  const { block, rod, row, slab } = shaping(b);
  const half = 950, top = 950;
  b.instanceParam("sag", { label: "Mat sag", kind: "length", min: 0, max: 160, default: 0 });
  const cloth = tired ? FINISH.bedOld : FINISH.bed;
  const mat = [block(cloth, [0, 0, top - 12], [1900, 1900, 12])];
  for (const s of [-1, 1]) {
    mat.push(block(FINISH.dark, [0, s * (half - 30), top - 16], [1900, 60, 20]), block(FINISH.dark, [s * (half - 30), 0, top - 16], [60, 1900, 20]));
    // The rings the springs pull on.
    mat.push(...row(rod(FINISH.chrome, "z", [-825, s * (half - 14), top], 26, 14), "x", 12, 150), ...row(rod(FINISH.chrome, "z", [s * (half - 14), -825, top], 26, 14), "y", 12, 150));
  }
  // The weave, and the cross that says where to land.
  mat.push(...row(block(FINISH.dark, [-840, 0, top], [3, 1760, 1]), "x", 15, 120), ...row(block(FINISH.dark, [0, -840, top], [1760, 3, 1]), "y", 15, 120));
  mat.push(block(FINISH.mark, [0, 0, top], [620, 60, 2]), block(FINISH.mark, [0, 0, top], [60, 620, 2]));
  if (tired) {
    // Look closely and you can tell: tape, a tear, and springs that are gone.
    mat.push(block(FINISH.tape, [-430, 380, top], [420, 90, 3]), block(FINISH.tape, [-430, 380, top + 1], [90, 420, 3]), block(FINISH.tape, [520, -300, top], [300, 80, 3]));
    mat.push(slab("plan", FINISH.foam, [[300, 420], [420, 455], [640, 400], [560, 480], [430, 520], [350, 490]], top - 1, top + 2));
    for (let i = 0; i < 6; i++) mat.push(block(i % 2 ? FINISH.dark : FINISH.caution, [-790 + i * 90, -790, top + 1], [90, 70, 3]));
  }
  const rail = BED / 2;
  const springs = (along: "x" | "y", s: number, from: number, count: number) => {
    const middle = s * (half + 95);
    const place = (z: number): XYZ => (along === "x" ? [from, middle, z] : [middle, from, z]);
    const axis = along === "x" ? "y" : "x";
    row(rod(tired ? FINISH.rust : FINISH.chrome, axis, place(top - 14), 24, 130), along, count, 150);
    row(rod(FINISH.chrome, axis, place(top - 14), 7, 2 * (rail - half) - 200), along, count, 150);
  };
  for (const s of [-1, 1]) {
    if (tired) {
      springs("x", s, -825, 5);
      springs("x", s, 375, 4);
      springs("y", s, -525, 8);
    } else for (const along of ["x", "y"] as const) springs(along, s, -825, 12);
  }
  if (tired) {
    b.instanceParam("drop", { label: "Mat drop", kind: "length", min: 0, max: 580, default: 0 });
    b.instanceParam("link", { label: "Works with", kind: "text", default: "" });
  }
  b.mechanism({
    bodies: [{ id: "mat", name: "Mat", features: mat }],
    joints: [{ kind: "prismatic", id: "springs", name: "Springs", parent: "ground", child: "mat", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { formula: tired ? "-sag - drop" : "-sag" } }],
    closures: [],
  });
  const press = { trigger: "stand", body: "mat", seconds: 0.12, returnAfterSeconds: 0, states: [{ name: "Flat", values: { sag: 0 } }, { name: "Pressed", values: { sag: tired ? 60 : 140 } }] } as const;
  if (tired) {
    b.interaction({ ...press, states: [...press.states], id: "tremble", name: "Tired bed" });
    // Only a rule sends it down. It waits to come back until nobody is near.
    b.interaction({ id: "give", name: "Springs", trigger: "signal", signal: "link", body: "mat", seconds: 0.35, returnAfterSeconds: 5, clear: mm(1200), states: [{ name: "Holding", values: { drop: 0 } }, { name: "Gone", values: { drop: 580 } }] });
  } else b.interaction({ ...press, states: [...press.states], id: "bounce", name: "Trampoline", bounce: mm(1500) });
  return b.build();
}

type Turn = { readonly at: { x: number; y: number; z: number }; readonly along: "x" | "y" | "z" };
/** A part of one body that turns by its own angle. */
function swings(b: PartBuilder, name: string, param: string, features: readonly string[], axis: Turn, most: number, sense: 1 | -1 = 1) {
  b.instanceParam(param, { label: `${name} angle`, kind: "angle", min: 0, max: most, default: 0 });
  return { body: { id: param, name, features: [...features] }, joint: { kind: "revolute" as const, id: `${param}_hinge`, name: `${name} hinge`, parent: "ground", child: param, axis, value: { formula: sense < 0 ? `-${param}` : param } } };
}

/** A costume wardrobe big enough to stand in. Its door faces -y. */
function wardrobe() {
  const b = parts.part("Costume wardrobe", { type: "1000 x 1000, walk in", category: "generic" });
  const { block, rod, row, slab } = shaping(b);
  for (const x of [-485, 485]) block(FINISH.locker, [x, 0, 40], [30, 1000, 2160]);
  block(FINISH.locker, [0, 485, 40], [940, 30, 2160]);
  block(FINISH.lockerDark, [0, 0, 0], [1000, 1000, 40]);
  block(FINISH.locker, [0, 0, 2170], [1000, 1000, 30]);
  block(FINISH.lockerDark, [0, -20, 2200], [1040, 1040, 25]);
  // A shelf, a rail with empty hangers, and dents in the sides.
  block(FINISH.lockerDark, [0, 300, 1880], [940, 340, 18]);
  rod(FINISH.chrome, "x", [0, 250, 1800], 25, 940);
  row(rod(FINISH.brass, "z", [-300, 250, 1740], 6, 110), "x", 4, 130);
  row(block(FINISH.wood, [-300, 250, 1670], [16, 380, 22]), "x", 4, 130);
  slab("front", FINISH.dent, [[-200, 620], [-60, 560], [90, 640], [60, 860], [-120, 900]], 499, 502);
  const leaf = [block(FINISH.locker, [0, -515, 55], [950, 28, 2100])];
  leaf.push(...row(block(FINISH.lockerDark, [0, -532, 1620], [520, 10, 16]), "z", 9, 42), ...row(block(FINISH.lockerDark, [0, -532, 260], [520, 10, 16]), "z", 6, 42));
  // A frame pressed into the leaf, the number plate, a sticker half torn off, and the handle.
  for (const x of [-420, 420]) leaf.push(block(FINISH.dent, [x, -531, 120], [18, 6, 1960]));
  for (const z of [120, 2062]) leaf.push(block(FINISH.dent, [0, -531, z], [858, 6, 18]));
  leaf.push(block(FINISH.brass, [0, -532, 1440], [130, 6, 70]), block(FINISH.dark, [-22, -536, 1455], [10, 4, 40]), block(FINISH.dark, [22, -536, 1455], [10, 4, 40]));
  leaf.push(slab("side", FINISH.paper, [[-300, 1080], [-120, 1100], [-150, 1240], [-210, 1220], [-280, 1290]], -534, -530));
  leaf.push(rod(FINISH.chrome, "z", [390, -575, 1080], 22, 260), rod(FINISH.chrome, "y", [390, -552, 1190], 16, 50), rod(FINISH.chrome, "y", [390, -552, 970], 16, 50), rod(FINISH.chrome, "z", [390, -478, 1080], 22, 200));
  for (const z of [350, 1100, 1850]) rod(FINISH.chrome, "z", [-478, -515, z], 34, 110);
  const { body, joint } = swings(b, "Door", "door", leaf, { at: { x: -478, y: -515, z: 0 }, along: "z" }, 105, -1);
  b.mechanism({ bodies: [body], joints: [joint], closures: [] });
  // It stands open, so nobody has to find out how it opens while they run.
  b.interaction({ id: "door", name: "Wardrobe door", trigger: "use", body: "door", seconds: 0.45, states: [{ name: "Open", action: "Open", values: { door: 105 } }, { name: "Shut", action: "Hide", values: { door: 0 } }] });
  return b.build();
}

/** The old fuse box, with one big switch. Its front faces -y. */
function fuseBox() {
  const b = parts.part("Old fuse box", { type: "Main switch", category: "generic" });
  const { block, rod, row, slab } = shaping(b);
  block(FINISH.frame, [0, 60, 900], [620, 120, 900]);
  block(FINISH.chrome, [0, -4, 925], [570, 10, 850]);
  for (const x of [-180, 0, 180]) rod(FINISH.chrome, "z", [x, 60, 2300], 42, 1000);
  row(block(FINISH.dark, [-190, -14, 1010], [58, 16, 84]), "x", 5, 95);
  row(block(FINISH.paper, [-190, -12, 1110], [58, 8, 18]), "x", 5, 95);
  row(rod(FINISH.brass, "y", [-190, -20, 1180], 44, 24), "x", 5, 95);
  block(FINISH.dark, [0, -14, 1260], [240, 24, 330]);
  block(FINISH.mark, [0, -28, 1545], [90, 6, 26]);
  block(FINISH.paper, [0, -28, 1275], [90, 6, 26]);
  slab("side", FINISH.caution, [[-240, 1650], [-150, 1650], [-195, 1730]], -14, -10);
  slab("side", FINISH.dark, [[-199, 1668], [-191, 1668], [-187, 1706], [-203, 1706]], -17, -13);
  slab("side", FINISH.rust, [[200, 930], [282, 930], [282, 1090], [250, 1040], [220, 1010]], -11, -9);
  const lever = [rod(FINISH.chrome, "y", [0, -70, 1425], 26, 110), rod(FINISH.mark, "x", [0, -130, 1425], 40, 200), block(FINISH.dark, [0, -34, 1400], [70, 24, 50])];
  b.instanceParam("main", { label: "Main switch travel", kind: "length", min: -95, max: 95, default: -95 });
  b.mechanism({ bodies: [{ id: "lever", name: "Main switch", features: lever }], joints: [{ kind: "prismatic", id: "slot", name: "Switch slot", parent: "ground", child: "lever", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "main" } }], closures: [] });
  b.interaction({ id: "main", name: "Main switch", trigger: "use", seconds: 0.3, states: [{ name: "Off", action: "Switch off", values: { main: -95 } }, { name: "On", action: "Switch on", values: { main: 95 } }] });
  return b.build();
}

/** A music box on a stand. Wind it and a small dancer turns for ten seconds. */
function musicBox() {
  const b = parts.part("Music box", { type: "On a stand", category: "generic" });
  const { block, rod, row, skin } = shaping(b);
  skin(FINISH.woodDark, [[0, 230, 230], [40, 230, 230], [70, 150, 150], [300, 70, 70], [620, 60, 60], [780, 110, 110], [820, 210, 210]], 2, 24);
  block(FINISH.wood, [0, 0, 820], [460, 340, 170]);
  for (const z of [820, 975]) block(FINISH.brass, [0, 0, z], [472, 352, 15]);
  for (const x of [-215, 215]) for (const y of [-155, 155]) block(FINISH.brass, [x, y, 835], [36, 36, 140]);
  // The lid stands open, with a glass in it.
  block(FINISH.wood, [0, 178, 990], [460, 20, 320]);
  block(FINISH.chrome, [0, 165, 1030], [380, 6, 240]);
  // The comb, the drum and its pins.
  rod(FINISH.brass, "x", [0, -95, 1000], 60, 300);
  row(rod(FINISH.chrome, "z", [-130, -95, 1032], 6, 10), "x", 14, 20);
  row(block(FINISH.chrome, [-130, -140, 1010], [14, 60, 4]), "x", 14, 20);
  const dancer = [rod(FINISH.brass, "z", [0, 40, 1000], 130, 14), rod(FINISH.chrome, "z", [0, 40, 1040], 10, 80),
    skin(FINISH.suit, [[1075, 60, 60, 0, 40], [1090, 62, 62, 0, 40], [1125, 16, 16, 0, 40], [1165, 22, 18, 0, 40], [1180, 8, 8, 0, 40]], 2, 16), skin(FINISH.belly, [[1178, 8, 8, 0, 40], [1192, 19, 19, 0, 40], [1212, 19, 19, 0, 40], [1226, 7, 7, 0, 40]], 2, 14),
    rod(FINISH.belly, "x", [0, 40, 1172], 9, 130)];
  const crank = [rod(FINISH.brass, "x", [265, 0, 905], 18, 80), block(FINISH.brass, [300, 0, 835], [12, 18, 80]), rod(FINISH.woodDark, "x", [330, 0, 845], 28, 60)];
  b.instanceParam("turn", { label: "Turns", kind: "angle", min: 0, max: 1440, default: 0 });
  b.mechanism({
    bodies: [{ id: "dancer", name: "Dancer", features: dancer }, { id: "crank", name: "Crank", features: crank }],
    joints: [
      { kind: "revolute", id: "spindle", name: "Spindle", parent: "ground", child: "dancer", axis: { at: { x: 0, y: 40, z: 0 }, along: "z" }, value: { param: "turn" } },
      { kind: "revolute", id: "winder", name: "Winder", parent: "ground", child: "crank", axis: { at: { x: 265, y: 0, z: 905 }, along: "x" }, value: { param: "turn" } },
    ],
    closures: [],
  });
  b.interaction({ id: "wind", name: "Music box", trigger: "use", seconds: 10, returnAfterSeconds: 0, states: [{ name: "Still", action: "Stop", values: { turn: 0 } }, { name: "Playing", action: "Wind", values: { turn: 1440 } }] });
  return b.build();
}

/** A key on a foam tag, and the post it hangs on. */
function key() {
  const b = parts.part("Service room key", { type: "On a foam tag", category: "generic" });
  const { block, rod, skin, row } = shaping(b);
  skin(FINISH.mark, [[0, 38, 14], [12, 46, 18], [120, 46, 18], [132, 38, 14]], 6, 20);
  block(FINISH.paper, [0, -18, 45], [60, 3, 40]);
  rod(FINISH.chrome, "y", [0, 0, 150], 44, 5);
  rod(FINISH.brass, "z", [70, 0, 95], 12, 130);
  rod(FINISH.brass, "y", [70, 0, 175], 56, 9);
  row(block(FINISH.brass, [86, 0, 36], [22, 8, 12]), "z", 3, 18);
  return b.build();
}
function keyPost() {
  const b = parts.part("Coach's post", { type: "With a hook", category: "generic" });
  const { block, rod, skin } = shaping(b);
  skin(FINISH.dark, [[0, 160, 160], [18, 160, 160], [36, 60, 60]], 2, 20);
  rod(FINISH.wood, "z", [0, 0, 620], 60, 1200);
  skin(FINISH.brass, [[1220, 38, 38], [1250, 44, 44], [1290, 30, 30], [1305, 8, 8]], 2, 16);
  rod(FINISH.chrome, "x", [-105, 0, 1150], 12, 170);
  block(FINISH.wood, [0, -38, 760], [330, 16, 190]);
  block(FINISH.paper, [0, -48, 780], [290, 4, 150]);
  for (const z of [820, 855, 890]) block(FINISH.dark, [0, -51, z], [220, 2, 8]);
  return b.build();
}

/** The scoreboard that came down across the middle of the court. */
function scoreboard() {
  const b = parts.part("Fallen scoreboard", { type: "2000 wide", category: "generic" });
  const { block, rod, row, slab } = shaping(b);
  block(FINISH.dark, [0, 0, 0], [2000, 220, 860]);
  for (const z of [0, 830]) block(FINISH.chrome, [0, 0, z], [2030, 240, 30]);
  for (const x of [-1000, 1000]) block(FINISH.chrome, [x, 0, 0], [30, 240, 860]);
  // Two scores in seven bars each, some of them out.
  const digit = (x: number, lit: readonly (0 | 1)[]) => {
    const bars: readonly (readonly [number, number, number, number])[] = [[0, 620, 170, 28], [92, 490, 28, 130], [92, 330, 28, 130], [0, 300, 170, 28], [-92, 330, 28, 130], [-92, 490, 28, 130], [0, 460, 170, 28]];
    bars.forEach(([dx, z, w, h], i) => block(lit[i] ? FINISH.mark : FINISH.lockerDark, [x + dx, -114, z], [w, 12, h]));
  };
  digit(-560, [1, 1, 1, 0, 0, 1, 1]);
  digit(560, [0, 1, 1, 0, 0, 1, 0]);
  for (const s of [-1, 1]) block(FINISH.paper, [s * 560, -112, 700], [420, 6, 70]);
  row(rod(FINISH.glow, "y", [-900, -116, 120], 34, 16), "x", 13, 150);
  slab("side", FINISH.chrome, [[-90, 180], [40, 240], [130, 560], [20, 420]], -113, -109);
  rod(FINISH.dark, "z", [820, 60, 900], 26, 120);
  return b.build();
}

/** Three rows to sit on, and pennants for the walls. */
function bleacher() {
  const b = parts.part("Bleacher", { type: "Three rows, 5 m", category: "generic" });
  const { block, row } = shaping(b);
  [0, 1, 2].forEach((i) => {
    const [y, z] = [550 - i * 520, 400 + i * 330];
    row(block(i === 1 ? FINISH.woodDark : FINISH.wood, [0, y - 105, z], [5000, 90, 40]), "y", 3, 105);
    row(block(FINISH.frame, [-2300, y, 0], [60, 60, z]), "x", 5, 1150);
    row(block(FINISH.frame, [-2300, y, z - 60], [60, 330, 60]), "x", 5, 1150);
  });
  return b.build();
}
function pennants() {
  const b = parts.part("Pennants", { type: "6 m string", category: "generic" });
  const { rod, slab } = shaping(b);
  rod(FINISH.stitch, "x", [0, 0, 420], 8, 6000);
  const colors: readonly Finish[] = [FINISH.mark, FINISH.pad, FINISH.caution, FINISH.suit];
  for (let i = 0; i < 15; i++) {
    const x = -2800 + i * 400;
    // One has lost its tip.
    slab("side", colors[i % 4] ?? FINISH.mark, i % 6 === 4 ? [[x - 150, 418], [x + 150, 418], [x + 70, 200], [x + 20, 240], [x - 40, 170]] : [[x - 150, 418], [x + 150, 418], [x, 20]], -3, 3);
  }
  return b.build();
}

/** A forgotten mascot with a head too big for it, or the shadow of one. Faces +x, as an avatar does. */
function mascot(ghost: boolean) {
  const b = parts.part(ghost ? "Tall shadow" : "Springtail the mascot", { type: ghost ? "Long arms" : "Worn costume", category: "generic" });
  const { skin, rod, block, other } = shaping(b);
  const [fur, dark, belly, suit] = ghost ? [FINISH.shadow, FINISH.shadowEdge, FINISH.shadow, FINISH.shadowEdge] as const : [FINISH.fur, FINISH.furDark, FINISH.belly, FINISH.suit] as const;
  const bodies: { id: string; name: string; features: string[] }[] = [];
  const joints: { kind: "revolute" | "prismatic"; id: string; name: string; parent: string; child: string; axis: Turn; value: { formula: string } }[] = [];
  const hang = (id: string, parent: string, features: string[], [x, y, z]: XYZ, formula: string, kind: "revolute" | "prismatic" = "revolute", along: "x" | "y" | "z" = "y") => {
    bodies.push({ id, name: id, features });
    joints.push({ kind, id: `${id}_joint`, name: `${id} joint`, parent, child: id, axis: { at: { x, y, z }, along }, value: { formula } });
  };
  for (const name of ["look", "lean", "nod", "hip_l", "hip_r", "knee_l", "knee_r", "shoulder_l", "shoulder_r", "elbow_l", "elbow_r"]) b.instanceParam(name, { label: name.replaceAll("_", " "), kind: "angle", min: -90, max: 180, default: 0 });
  b.instanceParam("drop", { label: "drop", kind: "length", min: -100, max: 500, default: 0 });

  hang("core", "ground", [skin(dark, [[760, 120, 150], [800, 170, 205], [900, 185, 220], [940, 160, 200]])], [0, 0, 0], "-drop", "prismatic", "z");
  const chest = [
    skin(fur, [[880, 150, 190], [960, 215, 250], [1100, 235, 265], [1260, 200, 235], [1370, 130, 170], [1410, 80, 100]], 2, 28, 45),
    skin(belly, [[930, 60, 110, 165], [1000, 75, 150, 170], [1120, 78, 155, 172], [1240, 60, 115, 160], [1290, 30, 60, 145]], 2, 24, 45),
  ];
  if (!ghost) {
    // A vest that has lost a button, the zip up its back, and a patch sewn on.
    chest.push(skin(suit, [[1180, 224, 256, -12], [1290, 196, 228, -12], [1385, 128, 168, -12]], 2, 28, 45), rod(FINISH.brass, "x", [205, 0, 1215], 34, 20), block(FINISH.chrome, [-240, 0, 960], [12, 14, 330]));
    chest.push(block(FINISH.belly, [212, 130, 1010], [30, 80, 80]), block(FINISH.stitch, [228, 130, 1004], [4, 92, 6]), block(FINISH.stitch, [228, 130, 1090], [4, 92, 6]));
  }
  hang("chest", "core", chest, [0, 0, 900], "lean");

  const eyes = [skin(ghost ? FINISH.glow : FINISH.eye, [[1610, 8, 22, 268, 95], [1650, 26, 48, 262, 98], [1700, 24, 46, 256, 98], [1740, 8, 20, 246, 95]], 2, 18)];
  if (!ghost) eyes.push(skin(FINISH.dark, [[1640, 8, 14, 288, 88], [1668, 10, 22, 287, 88], [1698, 6, 12, 279, 88]]), skin(fur, [[1715, 24, 58, 262, 98], [1745, 40, 64, 246, 98], [1765, 18, 40, 236, 98]]));
  // Two springs for ears, which is how it got its name.
  const ear = Array.from({ length: 7 }, (_, i) => rod(ghost ? FINISH.shadowEdge : FINISH.chrome, "z", [-20 - i * 6, 150 + i * 9, 1930 + i * 34], i % 2 ? 62 : 74, 12));
  ear.push(rod(dark, "z", [-38, 176, 2030], 16, 240), skin(ghost ? FINISH.shadowEdge : FINISH.mark, [[2150, 14, 14, -62, 214], [2180, 46, 46, -62, 214], [2220, 46, 46, -62, 214], [2250, 14, 14, -62, 214]], 2, 14));
  const head = [
    skin(fur, [[1395, 90, 110], [1430, 190, 220], [1540, 262, 300], [1680, 276, 312], [1810, 230, 262], [1900, 130, 150], [1920, 88, 102], [1932, 24, 30]], 2.3, 36, 45),
    skin(belly, [[1455, 40, 90, 200], [1500, 90, 150, 215], [1570, 96, 150, 225], [1610, 40, 80, 215]], 2, 24, 45),
    ...eyes, ...other(eyes), ...ear, ...other(ear),
  ];
  if (!ghost) head.push(skin(FINISH.dark, [[1580, 14, 24, 305], [1606, 30, 40, 300], [1630, 12, 26, 288]]), ...[-70, 0, 70].map((y) => block(FINISH.dark, [300, y, 1500], [16, 5, 34])), block(FINISH.dark, [306, 0, 1514], [10, 190, 6]), block(FINISH.belly, [120, -262, 1720], [90, 30, 70]));
  else head.push(block(FINISH.glow, [304, 0, 1508], [10, 210, 10]));
  hang("head", "chest", head, [0, 0, 1400], "nod - look * 0.5");

  const upper = [skin(fur, [[1020, 48, 46, 0, 285], [1120, 62, 58, 0, 275], [1260, 76, 70, 0, 250], [1330, 60, 54, 0, 228], [1350, 26, 26, 0, 220]])];
  const long = ghost ? 240 : 0;
  const lower = [skin(fur, [[760 - long, 44, 42, 0, 290], [860 - long / 2, 58, 54, 0, 290], [1000, 60, 56, 0, 287], [1050, 30, 30, 0, 285]]), skin(dark, [[755 - long, 60, 54, 0, 290], [795 - long, 64, 58, 0, 290]])];
  // A glove with three fat fingers and a thumb.
  lower.push(skin(belly, [[640 - long, 40, 26, 10, 290], [690 - long, 74, 40, 8, 290], [770 - long, 56, 44, 0, 290]], 2.4));
  for (const x of [-34, 8, 50]) lower.push(skin(belly, [[540 - long * 1.2, 12, 14, x * 1.2, 288], [570 - long * 1.2, 21, 22, x * 1.15, 288], [670 - long, 24, 26, x, 290]]));
  lower.push(skin(belly, [[620 - long, 12, 12, 92, 276], [650 - long, 22, 20, 82, 278], [710 - long, 24, 22, 50, 284]]));
  const thigh = [skin(fur, [[430, 62, 60, 0, 112], [560, 88, 82, 0, 110], [720, 112, 100, 0, 104], [810, 96, 88, 0, 98], [840, 40, 40, 0, 96]])];
  const shin = [skin(fur, [[110, 62, 60, 0, 114], [260, 78, 72, -6, 114], [400, 76, 72, 0, 112], [470, 40, 40, 0, 112]]), skin(dark, [[120, 74, 72, 0, 114], [165, 80, 76, 0, 114]])];
  const foot = [skin(suit, [[14, 210, 98, 62, 118], [70, 205, 96, 60, 118], [120, 130, 82, 24, 116], [160, 72, 68, 0, 114]], 2.6, 22), skin(belly, [[0, 216, 102, 62, 118], [22, 214, 100, 62, 118]], 2.6, 22)];
  if (!ghost) foot.push(...[96, 136, 176].map((x) => block(FINISH.stitch, [x, 118, 104 - (x - 96) * 0.18], [12, 100, 8])));
  for (const [s, k] of [[1, "l"], [-1, "r"]] as const) {
    const of = (ids: string[]) => (s > 0 ? ids : other(ids));
    hang(`upper_arm_${k}`, "chest", of(upper), [0, s * 232, 1310], `-shoulder_${k}`);
    hang(`fore_arm_${k}`, `upper_arm_${k}`, of(lower), [0, s * 286, 1035], `-elbow_${k}`);
    hang(`thigh_${k}`, "core", of(thigh), [0, s * 100, 800], `-hip_${k}`);
    hang(`shin_${k}`, `thigh_${k}`, of(shin), [0, s * 112, 450], `knee_${k}`);
    hang(`foot_${k}`, `shin_${k}`, of(foot), [0, s * 114, 90], `(hip_${k} - knee_${k}) * 0.85`);
  }
  b.mechanism({ bodies, joints, closures: [] });
  // Arms out in front, and a step that lands late on one side.
  const stride = (hipL: number, hipR: number, kneeL: number, kneeR: number, lean: number, nod: number, drop: number) => ({ values: { hip_l: hipL, hip_r: hipR, knee_l: kneeL, knee_r: kneeR, lean, nod, shoulder_l: 62 + nod, shoulder_r: 74 - nod, elbow_l: 24, elbow_r: 14, drop } });
  return b.avatar({
    eyeHeight: mm(1660), look: "look", hands: { hand: belly, sleeve: fur },
    motions: [
      { when: "still", seconds: 3, poses: [{ values: { lean: 2, nod: -6, shoulder_l: 6, shoulder_r: 2, elbow_l: 10, elbow_r: 16 } }, { values: { lean: 6, nod: 10, shoulder_l: 0, shoulder_r: 8, elbow_l: 18, elbow_r: 8 } }] },
      { when: "walk", stride: mm(1500), poses: [stride(34, -24, 6, 12, 12, -8, 30), stride(4, 10, 6, 62, 8, 0, 0), stride(-26, 36, 16, 8, 14, 9, 40), stride(14, 4, 58, 8, 8, 2, 0)] },
      { when: "use", poses: [{ values: { shoulder_r: 88, elbow_r: 4 } }] },
    ],
  }).build();
}

/** What the game needs to know of a gym: the level, and an element or a place for each of its names. */
interface Gym {
  readonly level: string;
  readonly parts: Readonly<Record<string, string>>;
  readonly places: Readonly<Record<string, GamePlace>>;
  readonly aisles?: GameSpec["aisles"];
}
const PARTS = ["key", "service", "exit", "main", "music", "tiredA", "tiredB", "wardrobeA", "wardrobeB", "wardrobeC"];
const PLACES = ["start", "lobby", "outside", "court", "onCourt", "below", "steps", "keySpot", "byService", "bySwitch", "round1", "round2", "round3", "round4", "dressing", "byMusic"];

/** The hall, its rooms and everything in them. */
function build(ctx: ScriptContext): Gym {
  const types = { court: court(), bed: bed(false), tired: bed(true), wardrobe: wardrobe(), fuses: fuseBox(), music: musicBox(), key: key(), post: keyPost(), score: scoreboard(), bleacher: bleacher(), pennants: pennants(), mascot: mascot(false), ghost: mascot(true) };
  ctx.edit({ type: "save_part_types", types: Object.entries(types).map(([id, definition]) => ({ typeId: `example.haunt-${id}`, definition })) });

  const level = building.level(ctx, { name: "Old trampoline hall", elevation: mm(0) });
  building.floor(ctx, { level, points: [at(-8, 3), at(-5.1, 3), at(-0.1, 3), at(-0.1, -0.1), at(23.1, -0.1), at(23.1, 12.1), at(-0.1, 12.1), at(-0.1, 9.1), at(-8, 9.1)], thickness: mm(150) });
  const wall = (from: readonly [number, number], to: readonly [number, number], height = 5200) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: mm(200), height: mm(height) });
  wall([0, 0], [18, 0]);
  wall([18, 12], [0, 12]);
  const west = wall([0, 12], [0, 0]);
  const east = wall([18, 0], [18, 12]);
  wall([18, 0], [23, 0], 3200);
  wall([23, 0], [23, 12], 3200);
  wall([23, 12], [18, 12], 3200);
  wall([18, 5], [23, 5], 3200);
  wall([0, 9], [-5, 9], 3200);
  const front = wall([-5, 9], [-5, 3], 3200);
  wall([-5, 3], [0, 3], 3200);
  building.opening(ctx, { wall: west, along: m(6), width: m(2), height: m(2.4) });
  building.opening(ctx, { wall: east, along: m(9), width: m(1.8), height: m(2.4) });
  const service = building.door(ctx, { wall: east, along: m(2.5), width: mm(1000), height: mm(2134), mark: "SERVICE" });
  const exit = building.door(ctx, { wall: front, along: m(3), width: mm(1000), height: mm(2134), mark: "EXIT" });
  building.ceiling(ctx, { level, height: mm(5200), outline: [at(0, 0), at(18, 0), at(18, 12), at(0, 12)] });
  building.ceiling(ctx, { level, height: mm(3200), outline: [at(18, 0), at(23, 0), at(23, 12), at(18, 12)] });
  building.ceiling(ctx, { level, height: mm(3200), outline: [at(-5, 3), at(0, 3), at(0, 9), at(-5, 9)] });

  const place = (type: string, mark: string, x: number, y: number, height = 0, rotationDeg = 0) => equipment.place(ctx, { level, type: `example.haunt-${type}`, mark, at: at(x, y), height: mm(height), rotationDeg }).id;
  place("court", "Court", 8.5, 6);
  // Two of the six are tired. The marks don't say which: the tape does.
  const tired = new Map([[1, "A"], [4, "B"]]);
  const beds = BEDS.map(({ x, y }, i) => place(tired.has(i) ? "tired" : "bed", `Bed ${i + 1}`, 8.5 + x / 1000, 6 + y / 1000));
  place("score", "Scoreboard", 8.5, 6, DECK, 6);
  // Beside the way across, turned to whoever comes along it, with the key clear of its post.
  place("post", "Post", 13.05, 6.45, DECK, -90);
  const keyId = place("key", "Key", 13.05, 6.62, DECK + 1000, -90);
  const wardrobes = [place("wardrobe", "Wardrobe 1", 5, 11.35), place("wardrobe", "Wardrobe 2", 13, 11.35), place("wardrobe", "Wardrobe 3", 21.5, 11.35)];
  const main = place("fuses", "Main switch", 22.78, 2.5, 0, -90);
  const music = place("music", "Music box", 16.7, 6.2, 0, -90);
  place("bleacher", "Bleacher", 8.5, 1);
  for (const [x, y, turn] of [[4.5, 11.85, 0], [12.5, 11.85, 0], [4.5, 0.15, 180], [12.5, 0.15, 180]] as const) place("pennants", "Pennants", x, y, 3500, turn);
  for (const [x, y, z] of [[4, 4, 4900], [8.5, 4, 4900], [13, 4, 4900], [4, 8, 4900], [8.5, 8, 4900], [13, 8, 4900], [20.5, 2.5, 3000], [20.5, 8.5, 3000], [-2.5, 6, 3000]] as const) equipment.place(ctx, { level, type: "builtin:troffer-2x4-led@1", at: at(x, y), height: mm(z), mark: "Light" });

  return {
    level,
    parts: { key: keyId, service, exit, main, music, tiredA: beds[1] ?? "", tiredB: beds[4] ?? "", wardrobeA: wardrobes[0] ?? "", wardrobeB: wardrobes[1] ?? "", wardrobeC: wardrobes[2] ?? "" },
    places: {
      start: { ...at(-3.6, 6), turnDeg: 0 }, lobby: area(-2.5, 6, 4.8, 5.8), outside: { ...at(-6.4, 6), radius: m(1) },
      court: area(7.9, 6, 10.9, 6), onCourt: { ...area(8.5, 6, 9.4, 5.8), z: mm(DECK) }, below: area(8.5, 6, 9.2, 5.6), steps: { ...at(2, 6), turnDeg: 0 },
      keySpot: { ...at(12.6, 6), z: mm(DECK) }, byService: at(17.2, 2.5), bySwitch: at(21.9, 2.5),
      round1: at(1.8, 2.4), round2: at(15, 2.4), round3: at(15, 10), round4: at(1.8, 10), dressing: at(21, 8.5), byMusic: at(16, 6.2),
    },
    // Round the court, up its steps and across it, and into each room.
    aisles: [
      [at(1.8, 2.4), at(15, 2.4), at(15, 10), at(1.8, 10), at(1.8, 2.4)],
      [at(-6.4, 6), at(-3.6, 6), at(1.8, 6), at(2.6, 6), { ...at(3.9, 6), z: mm(DECK) }, { ...at(12.6, 6), z: mm(DECK) }],
      [at(15, 2.4), at(17.2, 2.5), at(21.9, 2.5)],
      [at(15, 9), at(21, 9), at(21, 8.5)],
    ],
  };
}

/** "key=P-12, exit=D-3" by name. */
const pairs = (text: string) => new Map(text.split(/[;\n]/).map((pair) => pair.split("=").map((word) => word.trim())).flatMap(([name, value]) => (name && value ? [[name, value] as const] : [])));

/** A gym that is already there. A spot is `x,y` or `x,y,z` in metres, then `:4x3` for a rectangle: `court=8.5,6:9.4x5.8`. */
function standing(level: string, partsGiven: string, placesGiven: string): Gym {
  const [ids, spots] = [pairs(partsGiven), pairs(placesGiven)];
  const lacks = [...PARTS.filter((name) => !ids.has(name)), ...PLACES.filter((name) => !spots.has(name))];
  if (lacks.length > 0) throw new Error(`The gym on ${level} needs something for: ${lacks.join(", ")}.`);
  const spot = (name: string): GamePlace => {
    const [where = "", size] = (spots.get(name) ?? "").split(":");
    const [x = NaN, y = NaN, z = 0] = where.split(",").map(Number);
    const [long = NaN, wide = NaN] = size === undefined ? [1, 1] : size.split("x").map(Number);
    if (![x, y, z, long, wide].every(Number.isFinite)) throw new Error(`Give ${name} as x,y in metres, or x,y,z:4x3.`);
    return { ...at(x, y), z: m(z), ...(size === undefined ? {} : { size: at(long, wide) }) };
  };
  return { level, parts: Object.fromEntries(PARTS.map((name) => [name, ids.get(name) ?? ""])), places: Object.fromEntries(PLACES.map((name) => [name, spot(name)])) };
}

/** How the hall is lit before and after the power comes back. A flashlight that starts on, so nobody hunts for a key in the dark. */
const DARK: ViewAtmosphere = { lightingPreset: "night", emitterDimmer: 0.35, emitterColorTempK: 3000, darkness: 0.85, flicker: 0.5, fog: { visibilityMm: 16_000, color: "#1c2530" }, flashlight: { on: true, reachMm: 14_000 } };
const LIT: ViewAtmosphere = { lightingPreset: "evening", emitterDimmer: 1, emitterColorTempK: 4000, darkness: 0.2, flicker: 0, fog: null };

const CAUGHT = ["Tag! It only wanted a high five.", "Caught. It has been practicing that hug since 1994.", "Got you. It says you would look great in the squirrel suit.", "Again? It is starting to think you like it."];

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Built an old trampoline hall and saved a haunted game to play in it: find the key, get the power on and get out before the mascots tag you." },
  reads: { all: true },
  parameters: {
    name: { type: "text", label: "What the game's 3D view is called", maxLength: 80, default: "Haunted gym" },
    mascot: { type: "text", label: "Mascot avatar (a part type's id)", maxLength: 200, default: "example.haunt-mascot" },
    ghost: { type: "text", label: "Shadow avatar (a part type's id)", maxLength: 200, default: "example.haunt-ghost" },
    player: { type: "text", label: "Player avatar (a part type's id, or empty for your own)", maxLength: 200, default: "" },
    pace: { type: "quantity", kind: "length", unit: "m", label: "How far a mascot runs in a second", default: m(3.4), min: m(1), max: m(7) },
    gymLevel: { type: "text", label: "Level of a gym that is already here (empty: build one)", maxLength: 100, default: "" },
    gymParts: { type: "text", label: "Its parts: key=id; exit=id; …", maxLength: 400, default: "" },
    gymPlaces: { type: "text", label: "Its places in metres: start=0,6; court=8,6:10x6; …", maxLength: 400, default: "" },
  },
  run(ctx, values) {
    const builds = values.gymLevel.trim() === "";
    const gym = builds ? build(ctx) : standing(values.gymLevel.trim(), values.gymParts, values.gymPlaces);
    const mascots = ["springtail", "tumble"];
    const lookOut = {
      sees: m(11), near: mm(500), speedPerSecond: values.pace, lookSeconds: 3,
      // The court is too bouncy for them, and the lobby is home.
      avoids: ["court", "lobby"],
      // They stop to listen while the music box plays, and leave whoever they just caught alone for a while.
      if: [{ kind: "state", part: "music", interaction: "wind", state: "Still" }, { kind: "counter", counter: "rest", atMost: 0 }],
    } as const;
    const shut = (part: string) => [{ kind: "state", part, interaction: "door", state: "Shut" }] as const;
    const id = games.save(ctx, {
      name: values.name,
      title: "The Last Bounce",
      intro: "This hall closed years ago and nobody told the mascots. Find the key, get the power on, get out. If one sees you: run, climb onto the court, or shut yourself in a wardrobe.",
      level: gym.level, parts: gym.parts, places: gym.places, ...(gym.aisles ? { aisles: gym.aisles } : {}),
      timeLimitSeconds: 480, pointsPerSecondLeft: 1,
      // One without a label is not shown. `rest`: 1 or 2 while nobody may tag you. `row`: catches since you last got something done.
      counters: [{ id: "tags", label: "Tagged" }, { id: "falls", label: "Falls" }, { id: "rest", each: true }, { id: "row", each: true }],
      roles: [
        { id: "visitor", name: "Visitor", start: "start", many: 4, speedPerSecond: m(3.2), ...(values.player.trim() ? { avatar: values.player.trim() } : {}) },
        { id: "springtail", name: "Springtail", start: "round3", npc: true, avatar: values.mascot, speedPerSecond: m(1.1), chases: lookOut, does: [{ kind: "patrol", places: ["round4", "round1", "round2", "round3"] }] },
        { id: "tumble", name: "Tumble", start: "dressing", npc: true, avatar: values.mascot, speedPerSecond: m(0.9), chases: lookOut, does: [{ kind: "patrol", places: ["byMusic", "dressing"] }, { kind: "wait", seconds: 4 }] },
        // Not in the game until a rule brings it in.
        { id: "shadow", name: "Shadow", start: "bySwitch", npc: true, away: true, avatar: values.ghost },
      ],
      items: [{ part: "key", name: "Service room key", at: "keySpot" }],
      objectives: [
        { id: "key", label: "Get the key from the post across the court", role: "visitor", kind: "event", when: { kind: "pick", part: "key" }, at: "keySpot", points: 50 },
        { id: "service", label: "Unlock the service room", role: "visitor", kind: "use", part: "service", interaction: "door", state: "Open", at: "byService", points: 20, after: ["key"] },
        { id: "power", label: "Throw the main switch", role: "visitor", kind: "use", part: "main", interaction: "main", state: "On", at: "bySwitch", points: 50, after: ["service"] },
        { id: "out", label: "Get out by the front door", role: "visitor", kind: "reach", at: "outside", points: 80, after: ["power"] },
      ],
      locks: [
        { part: "service", if: [{ kind: "holds", part: "key" }], say: "Locked. The coach kept the key across the court." },
        { part: "exit", if: [{ kind: "done", objective: "power" }], say: "The lock is electric, and the power is off." },
      ],
      // Shut the door behind you and nobody can see in.
      hides: ["wardrobeA", "wardrobeB", "wardrobeC"].map((part) => ({ place: { part, x: m(0), y: m(0), size: at(0.95, 0.95) }, if: shut(part) })),
      rules: [
        { id: "dark", when: { kind: "begin" }, do: [{ kind: "look", atmosphere: DARK }, { kind: "sound", sound: "music_box" }] },

        // Caught: only when the mascot can see you, and never on the court. They go home too, so nobody waits at the lobby door.
        // Once the power is on the lobby is the way out, so being caught then takes you back to the switch.
        ...[{ id: "tagged", to: "start", not: true }, { id: "tagged-late", to: "bySwitch", not: false }].map(({ id: rule, to, not }) => ({
          id: rule, when: mascots.map((other) => ({ kind: "near" as const, other, within: mm(1100), sees: true })),
          if: [{ kind: "inside" as const, place: "onCourt", not: true }, { kind: "inside" as const, place: "lobby", not: true }, { kind: "done" as const, objective: "power", not }, { kind: "counter" as const, counter: "rest", atMost: 0 }],
          do: [{ kind: "count" as const, counter: "tags", by: 1 }, { kind: "count" as const, counter: "row", by: 1 }, { kind: "count" as const, counter: "rest", to: 1 }, { kind: "sound" as const, sound: "whoosh" }, { kind: "move" as const, place: to }, { kind: "move" as const, role: "springtail", place: "round3" }, { kind: "move" as const, role: "tumble", place: "dressing" }],
        })),
        // Then nobody tags you for 4 seconds. After three catches with nothing done in between it is 12, and they say what to try.
        { id: "rested", when: { kind: "counter", counter: "rest", atLeast: 1, atMost: 1 }, afterSeconds: 4, if: [{ kind: "counter", counter: "rest", atMost: 1 }], do: { kind: "count", counter: "rest", to: 0 } },
        { id: "stuck", when: { kind: "counter", counter: "rest", atLeast: 1, atMost: 1 }, if: [{ kind: "counter", counter: "row", atLeast: 3 }], do: { kind: "count", counter: "rest", to: 2 } },
        { id: "rested-long", when: { kind: "counter", counter: "rest", atLeast: 2 }, afterSeconds: 12, do: { kind: "count", counter: "rest", to: 0 } },
        { id: "hint", when: { kind: "counter", counter: "rest", atLeast: 2 }, afterSeconds: 2, if: [{ kind: "done", objective: "power", not: true }], do: { kind: "say", text: "They'll give you a head start. Climb the steps onto the court: they can't follow you up there." } },
        { id: "hint-late", when: { kind: "counter", counter: "rest", atLeast: 2 }, afterSeconds: 2, if: [{ kind: "done", objective: "power" }], do: { kind: "say", text: "They'll give you a head start. Go now, straight for the front door." } },
        { id: "got-on", when: ["key", "service", "power"].map((objective) => ({ kind: "done" as const, objective })), do: { kind: "count", counter: "row", to: 0 } },
        ...CAUGHT.map((text, i) => ({ id: `line-${i + 1}`, when: { kind: "counter" as const, counter: "tags", atLeast: i + 1, atMost: i + 1 }, do: { kind: "say" as const, text } })),
        ...mascots.map((other) => ({ id: `heart-${other}`, when: { kind: "near" as const, other, within: m(5) }, if: [{ kind: "gentle" as const, not: true }], do: { kind: "sound" as const, sound: "heartbeat" } })),

        // A tired bed trembles, creaks, and a second later lets go.
        ...["tiredA", "tiredB"].flatMap((part) => {
          const trembles = { kind: "state", part, interaction: "tremble", state: "Pressed" } as const;
          return [
            { id: `${part}-creaks`, when: trembles, do: [{ kind: "sound", sound: "creak" }, { kind: "say", text: "Creeeak. That one doesn't sound right." }] as const },
            { id: `${part}-goes`, when: trembles, afterSeconds: 1, do: { kind: "set", part, interaction: "give", state: "Gone" } as const },
          ];
        }),
        { id: "fell", when: { kind: "enter", place: "below", role: "visitor" }, do: [{ kind: "count", counter: "falls", by: 1 }, { kind: "sound", sound: "thud" }, { kind: "say", text: "Swallowed by the foam pit. It burps you out by the steps." }, { kind: "move", place: "steps" }] },

        { id: "music", when: { kind: "state", part: "music", interaction: "wind", state: "Playing" }, do: [{ kind: "sound", sound: "music_box", place: "byMusic" }, { kind: "say", text: "They stop to listen. Go!" }] },
        { id: "music-again", when: { kind: "state", part: "music", interaction: "wind", state: "Playing" }, afterSeconds: 4, do: { kind: "sound", sound: "music_box", place: "byMusic" } },

        // The lights come back, and so does somebody else, for one second.
        { id: "lights", when: { kind: "done", objective: "power" }, do: [{ kind: "sound", sound: "buzzer" }, { kind: "look", atmosphere: LIT }, { kind: "say", text: "The lights hum back on. The front door clicks open." }] },
        { id: "surprise", when: { kind: "done", objective: "power" }, afterSeconds: 2.5, if: [{ kind: "gentle", not: true }], do: [{ kind: "move", role: "shadow", before: "visitor", ahead: m(1.7) }, { kind: "sound", sound: "whoosh" }] },
        { id: "gone", when: { kind: "done", objective: "power" }, afterSeconds: 3.6, do: { kind: "away", role: "shadow" } },
        { id: "bye", when: { kind: "done", objective: "out" }, do: [{ kind: "sound", sound: "cheer" }, { kind: "say", text: "Out! Springtail waves. You may wave back." }] },
      ],
    });
    ctx.report("Names to fill in for another gym", { parts: PARTS, places: PLACES });

    // Can it be won? Play it through as a careful person would, and as a careless one.
    const winning: readonly GameActivity[] = [
      { kind: "patrol", places: ["steps", "keySpot"] }, { kind: "pick", part: "key" },
      { kind: "patrol", places: ["steps", "round1"] },
      { kind: "use", part: "service", interaction: "door", state: "Open" }, { kind: "use", part: "main", interaction: "main", state: "On" },
      { kind: "use", part: "exit", interaction: "door", state: "Open" }, { kind: "patrol", places: ["outside"] },
    ];
    const won = games.simulate(ctx, id, { people: { visitor: winning } });
    ctx.report("Played well", { ended: won.phase, seconds: Math.round(won.elapsedSeconds), score: won.score, tagged: won.counters[0]?.value });
    // In a gym of your own these are for you to read. The one built here has to pass.
    if (builds && won.phase !== "complete") throw new Error(`Nobody can win this: ${JSON.stringify(won.objectives)}`);
    const careless = games.simulate(ctx, id, { maxSeconds: 60, people: { visitor: [{ kind: "patrol", places: ["round4", "round3"] }, { kind: "wait", seconds: 60 }] } });
    ctx.report("Walking straight up to one", { ended: careless.phase, tagged: careless.counters[0]?.value });
    if (builds && !careless.counters[0]?.value) throw new Error("A mascot should tag someone who walks up to it.");
    const said = (gentle: boolean) => games.simulate(ctx, id, { gentle, people: { visitor: winning } }).log.some((e) => e.type === "move" && e.role === "shadow");
    ctx.report("The shadow appears: ordinary play, gentle play", [said(false), said(true)]);
    ctx.label("Haunted gym to play in 3D: open the view, press W and pick a role");
  },
});
