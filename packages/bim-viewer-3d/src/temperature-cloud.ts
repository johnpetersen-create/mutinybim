// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { clippedColumns, fluidEdges, fluidLookup, writeFluid } from "./fluid-texture";
import { OpeningPlayback } from "./opening-playback";
import { boundaryLines, type FieldBoundary } from "./temperature-boundaries";
import { kernelToScene } from "./coords";
import { volumeVertex, volumeRay } from "./volume-ray";

/** Immutable, checked fields in project metres, cell centred and X fastest. */
export interface TemperatureSeries {
  readonly footprintM?: readonly (readonly [number,number])[];
  readonly activeCells?: readonly number[];
  readonly originM: readonly number[];
  readonly widths: readonly (readonly number[])[];
  readonly frames: readonly { readonly endS: number; readonly temperaturesK: readonly number[]; readonly terminals?: readonly FieldBoundary[] }[];
}

const fragment = /* glsl */ `
uniform float blend;
uniform float reference;
uniform float strength;
${fluidLookup}
${volumeRay}
  // Integrate a continuous scalar. Clip in physical space before sampling.
  vec3 uv = stepDir / size;
  float travel = end - start;
  float dt = travel / 48.;
  float opticalStep = dt * unit / max(max(size.x*pitch.x, size.y*pitch.y), size.z*pitch.z);
  vec4 sum = vec4(0.);
  for (int i=0; i<48; ++i) {
    vec3 p = vExit + uv * (start + (float(i) + .5) * dt);
    #ifdef FLUID_CELLS
      vec3 q = clamp(p,0.,.99999994);
      ivec3 ijk = ivec3(cellAt(q.x,0),cellAt(q.y,1),cellAt(q.z,2));
      vec4 cell = texelFetch(voxels, ijk, 0);
      if (cell.b < .5) continue;
      #ifdef WALL_COUNT
        if (cell.a > .5 && !insidePlan(q.xy)) continue;
      #endif
      vec2 pair = cell.rg;
    #else
      vec2 pair = texture(voxels, p).rg;
    #endif
    float value = mix(pair.x, pair.y, blend);
    // Values around the initial room mean are faint, so a plume is visible
    // behind near-ambient air. Flat fields still have a visible baseline.
    float delta = abs(value - reference);
    float density = .12 + 1.2 * smoothstep(.024,.14,delta) + 10.*delta;
    float alpha = 1. - exp(-density * opticalStep * strength);
    float band = value * 4.;
    vec3 cold = mix(vec3(.12,.31,.97), vec3(.02,.76,1.), clamp(band,0.,1.));
    vec3 air = mix(cold, vec3(.10,.91,.72), clamp(band-1.,0.,1.));
    vec3 warm = mix(air, vec3(1.,.77,.17), clamp(band-2.,0.,1.));
    vec3 rgb = mix(warm, vec3(.98,.16,.10), clamp(band-3.,0.,1.));
    sum += (1.-sum.a)*alpha*vec4(rgb,1.);
    if(sum.a>.985) break;
  }
  if (sum.a <= 0.) discard;
  gl_FragColor = sRGBTransferEOTF(vec4(sum.rgb/sum.a,sum.a));
  #include <colorspace_fragment>
}`;

const resolution = 48;

/** Tabulate brackets once per axis. Clamp outside the extreme centres, never
 * extrapolate a temperature from a neighbouring wall. */
export function cloudAxis(widths: readonly number[], stride: number) {
  let span = 0;
  const centres = widths.map(w => (span += w) - w/2);
  if (!centres.length || widths.some(w => !(w > 0)) || !Number.isFinite(Math.fround(span))) throw Error("Check the room grid.");
  let i = 0;
  const lookup = Array.from({ length: resolution }, (_, n) => {
    const x = span*(n+.5)/resolution;
    while (i+1 < centres.length && (centres[i+1] ?? Infinity) <= x) i++;
    const left = centres[i] ?? 0, right = centres[i+1];
    const f = right === undefined ? 0 : Math.max(0,(x-left)/(right-left));
    return { a: i*stride, b: (right === undefined ? i : i+1)*stride, f };
  });
  return { span, lookup };
}

type Axis = ReturnType<typeof cloudAxis>;
function fill(out: Uint8Array, channel: number, values: readonly number[], x: Axis, y: Axis, z: Axis, low: number, high: number) {
  let cursor = channel;
  const scale = high === low ? 0 : 255/(high-low);
  for (const k of z.lookup) for (const j of y.lookup) {
    const a = j.a+k.a, b = j.b+k.a, c = j.a+k.b, d = j.b+k.b;
    for (const i of x.lookup) {
      const row = (offset: number) => (values[offset+i.a] ?? 0)*(1-i.f) + (values[offset+i.b] ?? 0)*i.f;
      const bottom = row(a)*(1-j.f) + row(b)*j.f;
      const top = row(c)*(1-j.f) + row(d)*j.f;
      const t = bottom*(1-k.f) + top*k.f;
      out[cursor] = scale ? Math.round((t-low)*scale) : 128;
      cursor += 2;
    }
  }
}

/** A single 216 KiB pair of display grids. The original solver cells remain
 * authoritative for probes. Time interpolation updates only one uniform. */
export class TemperatureCloud {
  readonly scene = new THREE.Scene();
  readonly bounds: THREE.Box3;
  readonly openings = new OpeningPlayback();
  readonly blend = { value: 0 };
  readonly strength = { value: 1 };
  private readonly mesh: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>;
  private readonly texture: THREE.Data3DTexture;
  private readonly axes: [Axis, Axis, Axis];
  private readonly bytes: Uint8Array;
  private readonly edges?: THREE.DataTexture;
  private index = -1;
  private patchIndex = -1;
  private readonly patches = boundaryLines();
  readonly low: number;
  readonly high: number;

  constructor(readonly series: TemperatureSeries) {
    const { originM, widths, frames, activeCells, footprintM } = series;
    const [x,y,z] = widths, [ox,oy,oz] = originM;
    const cells = widths.reduce((n,w) => n*w.length,1);
    if (!x || !y || !z || widths.length !== 3 || ox === undefined || oy === undefined || oz === undefined ||
        originM.length !== 3 || !originM.every(Number.isFinite) || frames.length < 2 || frames.length > 256 ||
        cells > 50000 || cells*frames.length > 500000) throw Error("Check the room and sample limits.");
    const [u,v,w] = this.axes = [cloudAxis(x,1),cloudAxis(y,x.length),cloudAxis(z,x.length*y.length)];
    if (activeCells && (!activeCells.length || activeCells.some((cell,i) =>
      !Number.isInteger(cell) || cell <= (activeCells[i-1] ?? -1) || cell >= cells))) throw Error("Check active cell order.");
    let low = Infinity, high = -Infinity, mean = 0, previous = -1;
    for (const frame of frames) {
      if (!Number.isFinite(frame.endS) || frame.endS <= previous || frame.temperaturesK.length !== (activeCells?.length ?? cells)) throw Error("Missing room frame.");
      previous = frame.endS;
      for (const t of frame.temperaturesK) {
        if (!Number.isFinite(t)) throw Error("Check room temperatures.");
        low = Math.min(low,t);
        high = Math.max(high,t);
      }
    }
    this.low = low;
    this.high = high;
    if (footprintM && !activeCells) throw Error("An angled field requires active cells.");
    const fractions = footprintM && clippedColumns(footprintM,x,y);
    const outline = footprintM?.map(([a,b]) => new THREE.Vector2(a/u.span,b/v.span));
    this.bytes = new Uint8Array(activeCells ? 4*cells : 2*resolution**3);
    let index = 0, next = 0, volume = 0;
    for (const dz of z) for (const dy of y) for (const dx of x) {
      if (!activeCells || activeCells[next] === index) {
        const fraction = fractions?.[index%(x.length*y.length)] ?? 1;
        if (!fraction) throw Error("Cell outside angled perimeter.");
        if (fraction < 1-1e-9) this.bytes[4*index+3] = 255;
        mean += (frames[0]?.temperaturesK[next++] ?? 0)*dx*dy*dz*fraction;
        volume += dx*dy*dz*fraction;
      }
      index++;
    }
    mean /= volume;
    const reference = high === low ? .5 : (mean-low)/(high-low);
    const dims: [number,number,number] = activeCells ? [x.length,y.length,z.length] : [resolution,resolution,resolution];
    if (activeCells) this.edges = fluidEdges(widths);
    const voxels = this.texture = new THREE.Data3DTexture(this.bytes,...dims);
    voxels.format = activeCells ? THREE.RGBAFormat : THREE.RGFormat;
    voxels.minFilter = voxels.magFilter = activeCells ? THREE.NearestFilter : THREE.LinearFilter;
    const span = new THREE.Vector3(u.span,v.span,w.span);
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide, transparent: true, toneMapped: false, depthTest: false, depthWrite: false, clipping: true,
      defines: activeCells ? { FLUID_CELLS: 1, ...(outline && { WALL_COUNT:outline.length }) } : {},
      uniforms: { voxels: { value: voxels }, pitch: { value: span.clone().divide(new THREE.Vector3(...dims)) },
        edges: { value: this.edges }, outline: { value: outline }, reference: { value: reference }, blend: this.blend, strength: this.strength },
      vertexShader: volumeVertex, fragmentShader: fragment,
    });
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(),material);
    this.mesh.scale.copy(span);
    this.mesh.rotation.x = -Math.PI/2;
    this.mesh.position.set(...kernelToScene(1000*(ox+u.span/2),1000*(oy+v.span/2),1000*(oz+w.span/2)));
    this.patches.lines.rotation.copy(this.mesh.rotation);
    this.patches.lines.position.set(...kernelToScene(1000*ox,1000*oy,1000*oz));
    this.scene.add(this.mesh,this.patches.lines);
    this.bounds = new THREE.Box3().setFromObject(this.mesh);
  }

  seek(seconds: number, strength = 1) {
    const frames = this.series.frames;
    const i = Math.max(0,Math.min(frames.length-2,frames.findLastIndex(f => f.endS <= seconds)));
    const a = frames[i], b = frames[i+1];
    this.mesh.visible = !!a && !!b && seconds >= a.endS && seconds <= b.endS;
    if (!this.mesh.visible || !a || !b) return false;
    if (this.index !== i) {
      const [x,y,z] = this.axes;
      if (this.series.activeCells) {
        writeFluid(this.bytes,this.series.activeCells,a.temperaturesK,b.temperaturesK,this.low,this.high);
      } else {
        fill(this.bytes,0,a.temperaturesK,x,y,z,this.low,this.high);
        fill(this.bytes,1,b.temperaturesK,x,y,z,this.low,this.high);
      }
      this.texture.needsUpdate = true;
      this.index = i;
    }
    const patchIndex = seconds === b.endS ? i+1 : i;
    if (patchIndex !== this.patchIndex) {
      this.patches.update(frames[patchIndex]?.terminals ?? [],this.mesh.scale);
      this.patchIndex = patchIndex;
    }
    this.blend.value = (seconds-a.endS)/(b.endS-a.endS);
    this.openings.seek(a.terminals ?? [],b.terminals ?? [],this.blend.value);
    this.strength.value = Math.min(4,Math.max(.1,strength));
    return true;
  }

  dispose() {
    this.openings.dispose();
    this.patches.dispose();
    this.edges?.dispose();
    this.texture.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.scene.clear();
  }
}
