import * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { MUTINY_PALETTE, mutinyDefaultTheme } from "@permitzip/bim-ui";
import { defaultBanner } from "../banner-schema.ts";

// The sign, model plinth and spawn circle share one accent material. Updating
// the sign only redraws its texture, leaving the batched geometry in place.
const accent = new T.MeshBasicMaterial({ toneMapped: false });
const sign = document.createElement("canvas");
sign.width = 2048;
sign.height = 512;
const map = new T.CanvasTexture(sign);
map.colorSpace = T.SRGBColorSpace;

export function setBanner(banner) {
  accent.color.set(banner.accent);
  const ctx = sign.getContext("2d");
  ctx.clearRect(0, 0, sign.width, sign.height);
  ctx.fillStyle = banner.accent;
  ctx.save();
  ctx.transform(1, 0, -0.35, 1, 200, 0);
  for (let bar = 0; bar < 3; bar++) ctx.fillRect(bar * 100, 120, 68, 272);
  ctx.restore();

  const font = mutinyDefaultTheme.typography.fontHeading;
  ctx.textBaseline = "middle";
  ctx.fillStyle = MUTINY_PALETTE.white;
  ctx.font = "800 224px " + font;
  ctx.fillText(banner.title, 500, banner.tagline ? 186 : 256, 1480);
  if (banner.tagline) {
    ctx.fillStyle = MUTINY_PALETTE.paleGray;
    ctx.font = "500 94px " + font;
    ctx.fillText(banner.tagline, 506, 375, 1474);
  }
  map.needsUpdate = true;
}

setBanner(defaultBanner);

export function pavilion() {
  const group = new T.Group(),
    props = new T.Group();
  group.add(props);
  const materials = new Map();
  const dark = 0x192325,
    rail = 0x344448,
    timber = 0xad623b,
    cream = 0xece7da;
  const lamp = new T.MeshBasicMaterial({ color: 0xfff3cc });
  const glass = new T.MeshStandardMaterial({
    color: 0xa9dcdf,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    side: T.DoubleSide,
  });
  function add(geo, c, x, y, z, rx = 0, ry = 0, rz = 0) {
    if (typeof c === "number" && !materials.has(c))
      materials.set(c, new T.MeshStandardMaterial({ color: c, roughness: 0.75 }));
    const mesh = new T.Mesh(geo, materials.get(c) || c);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    props.add(mesh);
    return mesh;
  }
  const box = (c, x, y, z, w, h, d, a = 0) => add(new T.BoxGeometry(w, h, d), c, x, y, z, 0, a);
  const cyl = (c, x, y, z, r, h) => add(new T.CylinderGeometry(r, r, h, 36), c, x, y, z);
  function circle(c, x, y, z, r, t) {
    add(new T.TorusGeometry(r, t, 8, 84), c, x, y, z, Math.PI / 2);
  }
  // Open-air rooftop under a slatted canopy
  for (let i = -8; i < 8; i++)
    for (let j = -7; j < 7; j++)
      box(
        [0xbdbfbb, 0xbfc2bb, 0xc6c6c1][Math.abs(i * 5 + j) % 3],
        i + 0.5,
        -0.095,
        j + 0.5,
        0.993,
        0.18,
        0.993,
      );
  box(rail, 0, -0.22, 0, 16, 0.28, 14);
  for (const s of [-1, 1]) {
    box(glass, 7.9 * s, 0.63, 0, 0.045, 1.26, 14);
    box(rail, 7.9 * s, 1.26, 0, 0.08, 0.06, 14);
    box(glass, 0, 0.63, 6.9 * s, 16, 1.26, 0.05);
    box(rail, 0, 1.26, 6.9 * s, 16, 0.06, 0.08);
    for (let i = -3; i <= 3; i++) {
      box(rail, 7.91 * s, 0.62, i * 2, 0.055, 1.25, 0.055);
      box(rail, i * 2, 0.62, 6.91 * s, 0.055, 1.25, 0.055);
    }
    for (const z of [-5.6, 0, 5.6]) {
      box(dark, 6 * s, 2.5, z, 0.28, 5, 0.28);
      box(timber, 5.82 * s, 2.45, z, 0.1, 4.9, 0.27);
    }
    box(dark, 6 * s, 5, 0, 0.5, 0.37, 14);
    for (let i = 0; i < 18; i++) box(timber, (1.8 + i * 0.235) * s, 5, 0, 0.15, 0.19, 14);
    box(lamp, 2 * s, 4.89, 0, 0.04, 0.03, 14);
  }
  for (const z of [-6, -3, 0, 3, 6]) box(rail, 0, 5.2, z, 12.5, 0.22, 0.24);
  // Illuminated timber presentation wall and a scale model of the destination
  box(dark, 0, 2.36, -5.65, 9, 4.72, 0.36);
  for (let i = -25; i <= 25; i++)
    box([timber, 0x9b5830, 0xbd754b][Math.abs(i) % 3], i * 0.17, 2.36, -5.4, 0.114, 4.72, 0.12);
  const backdrop = new T.MeshBasicMaterial({ color: MUTINY_PALETTE.charcoal, toneMapped: false });
  box(backdrop, 0, 2.95, -5.23, 6.15, 1.73, 0.18);
  box(accent, 0, 2.105, -5.125, 6.1, 0.035, 0.02);
  add(
    new T.PlaneGeometry(5.85, 1.47),
    new T.MeshBasicMaterial({ map, transparent: true, toneMapped: false }),
    0,
    2.94,
    -5.125,
  );
  box(rail, 0, 0.48, -3.6, 4, 0.96, 1.52);
  box(cream, 0, 0.97, -3.6, 4.28, 0.095, 1.7);
  box(accent, 0, 0.886, -2.83, 3.92, 0.033, 0.038);
  for (let i = 0; i < 24; i++) box(timber, i * 0.16 - 1.84, 0.46, -2.833, 0.11, 0.7, 0.025);
  for (let i = 0; i < 3; i++) {
    box(cream, 0.25 * i, 1.034 + i * 0.16, -3.56, 2.4 - 0.4 * i, 0.04, 1.16 - 0.06 * i);
    box(0x72999f, 0.25 * i, 1.12 + i * 0.16, -3.56, 2.32 - 0.4 * i, 0.14, 1.1 - 0.06 * i);
    for (let j = 0; j < 12 - 2 * i; j++)
      box(cream, 0.45 * i - 1.1 + j * 0.2, 1.11 + i * 0.16, -3 + 0.03 * i, 0.021, 0.18, 0.04);
  }
  box(cream, 0.5, 1.5, -3.56, 1.6, 0.04, 0.99);
  for (const s of [-1, 1]) {
    for (const z of [-4.1, 4.4]) {
      const x = 5.06 * s;
      cyl(rail, x, 0.37, z, 0.55, 0.74);
      cyl(0x633b26, x, 0.75, z, 0.5, 0.04);
      for (let i = 0; i < 28; i++) {
        const a = i * 2.4,
          h = 0.44 + (i % 8) * 0.15;
        const leaf = add(
          new T.SphereGeometry(1, 7, 5),
          [0x346c43, 0x62934c, 0x245737, 0x7baa51][i % 4],
          x + Math.sin(a) * 0.44,
          0.78 + h * 0.5,
          z + Math.cos(a) * 0.44,
        );
        leaf.scale.set(0.19, h * 0.61, 0.08);
        leaf.rotation.set(0.48, a, 0, "YXZ");
      }
    }
    // built-in lounge
    box(timber, 4.98 * s, 0.25, 0.55, 1.55, 0.5, 5);
    box(0x344643, 5.51 * s, 0.83, 0.55, 0.42, 0.78, 5);
    for (let i = 0; i < 4; i++) {
      box(0x426060, 4.79 * s, 0.57, -1.3 + i * 1.235, 1.13, 0.22, 1.21);
      box(0x507670, 5.25 * s, 0.94, -1.3 + i * 1.235, 0.25, 0.63, 1.2);
    }
    for (const z of [-0.66, 1.76]) {
      cyl(dark, 3.19 * s, 0.23, z, 0.23, 0.46);
      cyl(cream, 3.19 * s, 0.48, z, 0.59, 0.08);
    }
    for (const z of [-2.5, 2.5]) {
      const x = 4.2 * s;
      cyl(dark, x, 4.54, z, 0.018, 1);
      cyl(dark, x, 4.04, z, 0.45, 0.2);
      cyl(lamp, x, 3.92, z, 0.42, 0.045);
    }
  }
  cyl(rail, 0, 0.012, 0.88, 2.23, 0.035);
  circle(accent, 0, 0.04, 0.88, 2.1, 0.026);
  circle(0x607675, 0, 0.04, 0.88, 1.86, 0.018);
  for (let i = 0; i < 32; i++) {
    let a = (i * Math.PI) / 16;
    box(cream, Math.sin(a) * 1.96, 0.039, 0.88 + Math.cos(a) * 1.96, 0.012, 0.01, 0.115, a);
  }
  // Layered stylized skyline with warm lit windows
  let seed = 312;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 146; i++) {
    const a = i * 2.4,
      d = 20 + rand() * 51,
      h = 7 + rand() * 24,
      w = 2 + rand() * 5;
    const x = Math.sin(a) * d,
      z = Math.cos(a) * d;
    box([0x78929c, 0x9faeb0, 0x5d7985, 0xaab6bb][i % 4], x, h / 2 - 23, z, w, h, w);
    for (let j = 0; j < h; j += 1.7) box(0xc8d5d7, x, j - 23, z, w + 0.07, 0.22, w + 0.07);
  }
  const batches = new Map();
  for (const obj of props.children) {
    obj.updateMatrix();
    let list = batches.get(obj.material) || [];
    list.push(obj.geometry.applyMatrix4(obj.matrix));
    batches.set(obj.material, list);
  }
  props.clear();
  for (const [mat, list] of batches) {
    const mesh = new T.Mesh(mergeGeometries(list), mat);
    mesh.receiveShadow = true;
    mesh.castShadow = !mat.transparent;
    props.add(mesh);
  }
  return group;
}
