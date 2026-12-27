import * as T from "three";
import { staticMeshes } from "@permitzip/bim-viewer-3d/game-runtime";
const { sin, cos, PI } = Math,
  tau = PI * 2;
let seed = 718;
function random() {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}
export const scene = new T.Scene(),
  cam = new T.PerspectiveCamera(68, 1, 0.045, 125);
export const ren = new T.WebGLRenderer({
  antialias: true,
  preserveDrawingBuffer: true, // Keep the scenery outside a moving guest’s redraw area.
  canvas: document.querySelector("canvas"),
  powerPreference: "high-performance",
});
ren.shadowMap.enabled = true;
ren.shadowMap.autoUpdate = false;
ren.shadowMap.type = T.PCFShadowMap;
const gl = ren.getContext(),
  dbg = gl.getExtension("WEBGL_debug_renderer_info");
export const soft = dbg && /swiftshader|llvmpipe/i.test(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL));
ren.setPixelRatio(soft ? 0.7 : Math.min(devicePixelRatio, 1.65));
scene.background = new T.Color(0xcfe5f2);
scene.fog = new T.FogExp2(0xe9f2ff, 0.017);
const sky = new T.HemisphereLight(0xfff8eb, 0xffe6d3, 1.87);
scene.add(sky);
const sun = new T.DirectionalLight(0xffecd0, 2.8);
sun.position.set(-14, 9, -6);
sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 0.1, far: 48 });
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.00018;
sun.shadow.normalBias = 0.012;
sun.shadow.radius = 3;
scene.add(sun);
const fill = new T.DirectionalLight(0xfff5e6, 0.65);
fill.position.set(-3, 6, 6);
scene.add(fill);
export const ceiling = new T.Group(),
  services = new T.Group(),
  shell = new T.Group(),
  out = new T.Group();
scene.add(ceiling, services, shell, out);
const mats = {};
const mat = (c) => (typeof c === "object" ? c : (mats[c] ??= new T.MeshStandardMaterial({ color: c })));
function texture(w, h, make, repeat = 1, ry = repeat) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  make(canvas.getContext("2d"), w, h);
  let t = new T.CanvasTexture(canvas);
  t.colorSpace = T.SRGBColorSpace;
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.repeat.set(repeat, ry);
  t.anisotropy = 8;
  return t;
}
function noise(c, w, h, spread) {
  let im = c.getImageData(0, 0, w, h);
  for (let i = 0; i < im.data.length; i += 4) {
    let d = (random() - 0.5) * spread;
    for (let j = 0; j < 3; j++) im.data[i + j] += d;
  }
  c.putImageData(im, 0, 0);
}
function wood(base, horizontal = false) {
  return new T.MeshStandardMaterial({
    map: texture(512, 512, (c, w, h) => {
      c.fillStyle = base;
      c.fillRect(0, 0, w, h);
      if (horizontal) {
        c.rotate(PI / 2);
        c.translate(0, -w);
      }
      for (let i = 0; i < 3300; i++) {
        c.fillStyle = random() > 0.5 ? "#6b3a1420" : "#ffdca916";
        c.fillRect(random() * w, random() * h - 125, random() * 2, random() * 380);
      }
      noise(c, w, h, 12);
    }),
  });
}
const oak = wood("#bd8a5c"),
  honey = wood("#cf9e70", true),
  nut = wood("#855536"),
  dark = 0x242624,
  cream = 0xeee8dd;
const stone = new T.MeshStandardMaterial({
  map: texture(
    512,
    512,
    (c, w, h) => {
      c.fillStyle = "#ded9cd";
      c.fillRect(0, 0, w, h);
      noise(c, w, h, 19);
      for (let i = 0; i < 4700; i++) {
        c.fillStyle = ["#a18b763a", "#80808047", "#ffffff70"][i % 3];
        let r = random() * 2;
        c.fillRect(random() * w, random() * h, r, r);
      }
      c.strokeStyle = "#a99f9180";
      c.lineWidth = 1.5;
      c.strokeRect(0, 0, w, h);
    },
    12,
    18,
  ),
});
const concrete = new T.MeshStandardMaterial({
  map: texture(512, 512, (c, w, h) => {
    c.fillStyle = "#d4cabb";
    c.fillRect(0, 0, w, h);
    noise(c, w, h, 24);
  }),
});
const halo = texture(128, 128, (c) => {
  let g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "#1d100ee8");
  g.addColorStop(0.62, "#26180c55");
  g.addColorStop(1, "#23190500");
  c.fillStyle = g;
  c.fillRect(0, 0, 128, 128);
});
const shade = new T.MeshBasicMaterial({ map: halo, transparent: true, depthWrite: false, opacity: 0.49 });
const glow = new T.MeshBasicMaterial({ color: 0xfffbea });
const cube = new T.BoxGeometry(),
  ball = new T.SphereGeometry(1, 12, 9),
  round = new T.CylinderGeometry(1, 1, 1, 32);
function mesh(g, x, y, z, w, h, d, c, p = shell) {
  let o = new T.Mesh(g, mat(c));
  o.position.set(x, y, z);
  o.scale.set(w, h, d);
  p.add(o);
  o.castShadow = o.receiveShadow = !o.material.transparent;
  return o;
}
function box(x, y, z, w, h, d, c, p) {
  return mesh(cube, x, y, z, w, h, d, c, p);
}
function cyl(x, y, z, r, h, c, p) {
  return mesh(round, x, y, z, r, h, r, c, p);
}
function oval(x, y, z, w, h, d, c, p) {
  return mesh(ball, x, y, z, w, h, d, c, p);
}
function shadow(x, z, w, d, y = 0.012) {
  let o = mesh(new T.PlaneGeometry(), x, y, z, w, d, 1, shade);
  o.rotation.x = -PI / 2;
}
export const blocks = [];
function block(x, z, w, d) {
  blocks.push([x, z, w / 2 + 0.2, d / 2 + 0.2]);
}
function leg(x, z, h, r = 0.029) {
  cyl(x, h / 2, z, r, h, dark);
}
function plant(x, z, s = 1) {
  block(x, z, s * 0.51, s * 0.51);
  shadow(x, z, s * 1.45, s * 1.25);
  mesh(new T.CylinderGeometry(1, 0.79, 1, 32), x, 0.27 * s, z, 0.3 * s, 0.54 * s, 0.3 * s, concrete);
  cyl(x, 0.54 * s, z, 0.275 * s, 0.02, 0x302e1c);
  for (let i = 0; i < 42; i++) {
    let a = random() * tau,
      r = random() * 0.54 + 0.07,
      h = 0.52 + random() * 0.6 + (1 - r) * 0.8,
      dx = sin(a) * r,
      dz = cos(a) * r;
    let v = new T.Vector3(dx, h - 0.53, dz);
    const stem = cyl(
      x + (dx * s) / 2,
      ((h + 0.53) * s) / 2,
      z + (dz * s) / 2,
      0.008 * s,
      v.length() * s,
      0x405225,
    );
    stem.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), v.normalize());
    let leaf = oval(
      x + dx * s,
      h * s,
      z + dz * s,
      0.11 * s,
      (random() * 0.22 + 0.19) * s,
      0.024 * s,
      [0x426326, 0x294727, 0x6b823a, 0x365634][i % 4],
    );
    leaf.rotation.order = "YXZ";
    leaf.rotation.y = a;
    leaf.rotation.x = 0.4 + r * 1.4;
  }
}
// Sunlit courtyard and distant buildings
box(0, -0.2, 0, 100, 0.3, 100, 0x9fae76, out);
for (let i = 0; i < 48; i++) {
  let a = (i * tau) / 48,
    r = 22 + random() * 15,
    h = 4 + random() * 10;
  box(cos(a) * r, h / 2 - 1, sin(a) * r, 5, h, 6, [0xccc8bf, 0xe7e1d7, 0xbfb9ab][i % 3], out);
}
for (let i = 0; i < 49; i++) {
  let a = (i * tau) / 49,
    r = 12 + random() * 9,
    x = cos(a) * r,
    z = sin(a) * r,
    h = 2 + random() * 3.6;
  cyl(x, h / 2, z, 0.12, h, 0x736658, out);
  for (let j = 0; j < 9; j++) {
    let t = j * 2.4,
      w = 0.65 + random() * 1.45;
    mesh(
      new T.DodecahedronGeometry(1, 0),
      x + sin(t) * 1.4,
      h + random() * 2,
      z + cos(t) * 1.5,
      w,
      w * 0.93,
      w,
      [0x729455, 0x456947, 0x73944e, 0x95a960, 0x577d45][(i + j) % 5],
      out,
    );
  }
}
box(0, -0.12, 0, 16, 0.24, 23, stone);
box(0, 5.12, 0, 16, 0.2, 23, 0x514c42);
box(0, 4.39, 0, 16, 0.13, 23, cream, ceiling);
for (let x = -7.5; x <= 7.5; x += 1.5)
  for (let z = -10; z < 11; z += 3.5) {
    cyl(x, 4.31, z, 0.089, 0.031, dark, ceiling);
    cyl(x, 4.29, z, 0.071, 0.018, glow, ceiling);
  }
for (let i = 0; i < 51; i++) box(-6.07 + i * 0.162, 4.23, 0, 0.088, 0.2, 22, honey, ceiling);
for (let x of [-5.6, -2.7, 0.53]) box(x, 4.12, 0, 0.066, 0.03, 20, glow, ceiling);
for (let x of [-5, 0, 5]) {
  box(x, 4.6, 0, 1, 0.53, 21, 0x99a9aa, services);
  for (let z = -10; z <= 10; z += 2.5) box(x, 4.6, z, 1.05, 0.57, 0.056, 0x606a6e, services);
  for (let i = 0; i < 3; i++)
    cyl(x + 1 + 0.29 * i, 4.47, 0, 0.096, 21, [0xaf4430, 0x4d7796, 0x8b9186][i], services).rotation.x =
      PI / 2;
}
for (let z of [-10, -5, 0, 5, 10]) {
  box(-6, 2.18, z, 0.44, 4.36, 0.44, concrete);
  shadow(-6, z, 1.3, 1.2);
  block(-6, z, 0.45, 0.45);
  box(0, 4.07, z, 13, 0.22, 0.28, honey, ceiling);
}
function glazing(x, z, len, side) {
  let holder = new T.Group();
  holder.position.set(x, 0, z);
  holder.rotation.y = side ? PI / 2 : 0;
  shell.add(holder);
  for (let i = 0; i <= len; i += 1.6) box(i - len / 2, 2.2, 0, 0.068, 4.4, 0.12, dark, holder);
  for (let h of [0.1, 3.22, 4.29]) box(0, h, 0, len, 0.09, 0.115, dark, holder);
  box(0, 0.038, 0, len, 0.076, 0.33, concrete, holder);
}
for (let x of [-6.4, 6.4]) glazing(x, 0, 20.8, true);
for (let z of [-10.4, 10.4]) glazing(0, z, 12.8, false);
// Reception wall and signage
box(3.76, 2.18, -1.47, 5.3, 4.36, 0.15, 0x513526);
block(3.76, -1.47, 5.3, 0.23);
for (let i = 0; i < 65; i++)
  box(1.16 + i * 0.081, 2.18, -1.34, 0.063, 4.36, 0.105, [nut, oak, oak, honey][i % 4]);
box(3.8, 0.11, -1.29, 5.28, 0.21, 0.095, nut);
const sign = texture(2048, 340, (c, w) => {
  c.fillStyle = "#fff9e8";
  c.textAlign = "center";
  c.font = "600 186px Inter, sans-serif";
  c.letterSpacing = "22px";
  c.fillText("NORTHLINE", w / 2, 200);
  c.font = "500 61px Inter, sans-serif";
  c.letterSpacing = "29px";
  c.fillText("S T U D I O", w / 2, 315);
});
mesh(
  new T.PlaneGeometry(),
  3.68,
  2.37,
  -1.221,
  4.4,
  0.73,
  1,
  new T.MeshBasicMaterial({ map: sign, transparent: true }),
);
box(3.84, 0.46, 0.46, 4.19, 0.9, 1.03, nut);
block(3.84, 0.46, 4.34, 1.14);
box(3.84, 0.55, 0.52, 4.4, 0.84, 1.11, concrete);
box(3.84, 0.985, 0.54, 4.49, 0.05, 1.18, cream);
box(3.84, 0.13, 1, 0.0 + 4.19, 0.045, 0.035, glow);
shadow(3.84, 0.65, 6.6, 2.3);
for (let x of [2.68, 4.69]) {
  box(x, 1.31, 0.4, 0.7, 0.4, 0.049, 0x3d4040);
  box(x, 1.13, 0.45, 0.09, 0.28, 0.09, 0x4f5252);
  box(x, 1.02, 0.46, 0.28, 0.025, 0.2, dark);
}
for (let i = 0; i < 3; i++) {
  let x = 2.35 + 1.44 * i;
  cyl(x, 3.75, 0.52, 0.011, 1.98, dark);
  cyl(x, 2.91, 0.52, 0.075, 0.41, 0x805732);
  cyl(x, 2.71, 0.52, 0.076, 0.025, glow);
}
plant(1.09, 0.47, 1.3);
plant(5.62, 1.98, 1);
function seat(x, z, a, color, size = 1) {
  let p = new T.Group();
  p.position.set(x, 0, z);
  p.rotation.y = a;
  shell.add(p);
  for (let side of [-1, 1]) {
    for (let k of [-1, 1]) cyl(0.34 * size * side, 0.14, 0.29 * k, 0.03, 0.27, dark, p);
    box(0.43 * size * side, 0.45, 0, 0.13, 0.48, 0.84, color, p);
  }
  box(0, 0.3, 0, 0.88 * size, 0.24, 0.8, color, p);
  box(0, 0.46, 0.08, 0.78 * size, 0.14, 0.64, color, p);
  box(0, 0.62, -0.34, 0.87 * size, 0.59, 0.19, color, p).rotation.x = -0.075;
  shadow(x, z, 1.75 * size, 1.55, 0.039);
  block(x, z, 0.88 * size, 0.85);
}
box(-3.88, 0.016, 3.6, 4.15, 0.03, 4.3, 0xbab2a1);
seat(-4.98, 3.5, PI / 2, 0xd4b994, 2.49);
block(-5, 3.5, 1, 2.25);
seat(-3, 2.21, -0.54, 0xac512b);
seat(-2.94, 5.02, PI + 0.56, 0xb35e34);
cyl(-3.72, 0.41, 3.55, 0.72, 0.076, honey);
cyl(-3.72, 0.21, 3.55, 0.35, 0.39, nut);
shadow(-3.72, 3.55, 1.9, 1.9, 0.04);
block(-3.72, 3.55, 1.3, 1.3);
for (let i = 0; i < 3; i++)
  box(-3.5, 0.46 + i * 0.036, 3.63, 0.41, 0.035, 0.31, [dark, cream, 0x69705d][i]).rotation.y = 0.37 * i;
cyl(-3.95, 0.56, 3.55, 0.11, 0.22, cream);
oval(-3.95, 0.74, 3.55, 0.16, 0.135, 0.16, 0x567039);
plant(-5.25, 0.77, 1.38);
plant(-5.13, 6.7, 1.22);
plant(5.52, 8.83, 1.37);
// Conference suite, glazed opening and acoustic wall
box(1.12, 2.15, -7.52, 0.14, 4.3, 5.86, 0xeae6dd);
block(1.12, -7.52, 0.14, 5.86);
for (let z of [-4.6, -1.55]) box(1.12, 2.15, z, 0.15, 4.3, 0.15, dark);
box(1.12, 3.44, -3.08, 0.14, 1.8, 3, 0xeae6dd);
box(3.86, 0.77, -5.9, 1.47, 0.11, 4.83, honey);
block(3.86, -5.9, 1.5, 4.8);
for (let z of [-7.55, -6.45, -5.35, -4.25]) {
  for (let s of [-1, 1]) seat(3.86 + s * 1.2, z, (-s * PI) / 2, 0x536960);
  if (z === -7.55 || z === -4.25) box(3.86, 0.37, z, 0.92, 0.74, 0.16, dark);
}
box(3.86, 2.65, -5.9, 0.19, 0.13, 4.25, dark);
box(3.86, 2.58, -5.9, 0.17, 0.012, 4.23, glow);
for (let z of [-7.76, -4.12]) cyl(3.86, 3.65, z, 0.018, 2, dark);
box(3.88, 1.94, -1.573, 2.41, 1.41, 0.073, 0x25282e);
plant(5.68, -9.2);
for (let z of [-3.35, -7.55]) {
  box(-3.8, 0.76, z, 3.5, 0.094, 1.45, honey);
  block(-3.8, z, 3.5, 1.45);
  for (let dx of [-1.55, 1.55]) box(-3.8 + dx, 0.38, z, 0.074, 0.76, 1.28, dark);
  for (let dx of [-0.86, 0.86])
    for (let s of [-1, 1]) {
      let x = -3.8 + dx;
      seat(x, z + s * 1.14, s > 0 ? PI : 0, 0x4e5653);
      box(x, 1.21, z + 0.18 * s, 0.82, 0.47, 0.046, 0x242a2d);
      leg(x, z + 0.18 * s, 1.1);
    }
}
plant(-1.91, -9.26, 1.25);
plant(-5.71, -5.5);
for (let x of [2.5, 4.5]) {
  seat(x, 7.22, PI, 0x6e7962);
  cyl(x, 0.41, 6.16, 0.44, 0.05, honey);
  leg(x, 6.16, 0.4, 0.11);
  block(x, 6.16, 0.8, 0.8);
}
// Batch static geometry by finish
for (let group of [shell, out, ceiling, services]) {
  group.updateMatrixWorld(true);
  let batches = new Map();
  group.traverse((o) => {
    if (!o.isMesh) return;
    let m = o.material;
    if (!batches.has(m)) batches.set(m, []);
    let geo = o.geometry.clone().applyMatrix4(o.matrixWorld);
    batches.get(m).push(geo);
  });
  group.clear();
  for (let [m, gs] of batches) {
    for (const obj of staticMeshes(gs, m)) {
      obj.castShadow = !m.transparent && group !== out;
      obj.receiveShadow = group !== out;
      group.add(obj);
    }
  }
}
