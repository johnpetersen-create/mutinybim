// SPDX-License-Identifier: Apache-2.0
import { planGridCells, planOutlineProblem, pointInPolygon2D } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { z } from "zod";

const id = z.string().min(1).max(256).refine(s => !/[\p{Cc}\p{Bidi_Control}]/u.test(s));
const vector = z.tuple([z.number(),z.number(),z.number()]);
const point = z.tuple([z.number().nonnegative(),z.number().nonnegative()]);
const terminal = z.strictObject({
  id,kind:z.enum(["supply","return","exhaust"]),patch:z.enum(["xMin","xMax","yMin","yMax","zMin","zMax"]),fromM:point,toM:point,
  wallM:z.tuple([point,point]).optional(),
  flowM3s:z.number().nonnegative(),temperatureK:z.number().optional(),
  travel:z.number().min(0).max(1).optional(),openingId:id.optional(),band:z.enum(["low","high"]).optional(),fraction:z.number().min(0).max(1).optional(),
});
const axis = z.array(z.number().positive()).min(1).max(50000);
const report = z.strictObject({
  modelId:id,spaceId:id,caseId:id,revision:z.int().nonnegative(),
  originM:vector,widths:z.tuple([axis,axis,axis]),
  footprintM:z.array(point).min(3).max(64).optional(),
  activeCells:z.array(z.int().nonnegative()).min(1).max(50000).optional(),
  occupied:z.array(z.strictObject({id,positionM:vector})).max(128).optional(),
  frames:z.array(z.strictObject({
    endS:z.number().nonnegative(),temperaturesK:z.unknown(),velocitiesMps:z.unknown(),
    terminals:z.array(terminal).max(64).optional(),outdoorFlowKgS:z.number().nonnegative().optional(),
  })).min(2).max(256),
});

// An opening on a clipped wall is located by its two jambs. Its true
// width can exceed either projected span, including on a corner bevel.
function checkFittedBand(p: z.infer<typeof terminal>, span: readonly number[]) {
  if (!p.wallM || !p.openingId || !p.band || p.fraction === undefined) {
    throw Error("Match each fitted opening to its wall and pressure bands.");
  }
  const [a,b] = p.wallM;
  const dx = b[0]-a[0], dy = b[1]-a[1];
  const width = Math.hypot(dx,dy);
  const patch = Math.abs(dy)+width*1e-9 >= Math.abs(dx) ? (dy>0 ? "xMax" : "xMin") : (dx<0 ? "yMax" : "yMin");
  if (width <= 1e-7 || p.patch !== patch || p.fromM[0] !== 0 || Math.abs(p.toM[0]-width)>1e-7 ||
      p.wallM.some(pt => pt.some((v,d) => v>(span[d] ?? 0)+1e-7)) ||
      p.toM[1]<=p.fromM[1] || p.toM[1]>(span[2] ?? 0)+1e-7 ||
      (p.fraction > 0 && p.travel === undefined)) throw Error("Check the fitted opening width, location and travel.");
}

// Bound before scanning the dense fields. Copy only primitive vectors so no
// solver or host metadata can be embedded by object serialization.
export function projectRoomField(input: unknown) {
  const result = report.safeParse(input);
  if (!result.success) throw Error("Check the room field report and its identifiers.");
  const data = result.data;
  const dense = data.widths.reduce((n,w) => n*w.length,1);
  if (dense>50000 || dense*data.frames.length>500000) throw Error("Room field report exceeds the sample limit.");
  const count = data.activeCells?.length ?? dense;
  if (data.activeCells && (data.widths.some(w=>w.length>256) ||
      data.activeCells.some((cell,i,list)=>cell>=dense || cell<=(list[i-1] ?? -1)))) throw Error("Check fluid cell order.");
  const span = data.widths.map(widths => widths.reduce((a,b) => a+b,0));
  if (span.some((s,d) => !Number.isFinite(s+(data.originM[d] ?? NaN)) || s+(data.originM[d] ?? NaN)<=(data.originM[d] ?? NaN))) {
    throw Error("Invalid room extent.");
  }
  for (const p of data.occupied ?? []) {
    if (p.positionM.some((x,d) => x<=(data.originM[d] ?? NaN) || x>=(data.originM[d] ?? NaN)+(span[d] ?? NaN))) throw Error("Point outside room.");
  }
  // Both pressure bands describe one physical leaf. Require a complete clock
  // and stable patch extents even when an opening reverses flow or closes.
  const motion = new Map<string,string>();
  const frames = data.frames.map((f,i) => {
    if (i && f.endS<=(data.frames[i-1]?.endS ?? Infinity)) throw Error("Check field time order.");
    const {temperaturesK,velocitiesMps} = f;
    if (!Array.isArray(temperaturesK) || !Array.isArray(velocitiesMps) || temperaturesK.length!==count || velocitiesMps.length!==count) throw Error("Missing room cells.");
    const temperatures = Array.from(temperaturesK,(k: unknown) => {
      if (typeof k!=="number" || !Number.isFinite(k) || k<260 || k>340) throw Error("Invalid room temperature.");
      return k;
    });
    const velocities = Array.from(velocitiesMps,(v: unknown): [number,number,number] => {
      if (!Array.isArray(v) || v.length!==3 || ![v[0],v[1],v[2]].every((x: unknown) => typeof x==="number" && Number.isFinite(x) && Math.abs(x)<=1e4)) throw Error("Invalid room velocity.");
      return [Number(v[0]),Number(v[1]),Number(v[2])];
    });
    for (const p of f.terminals ?? []) {
      if (data.activeCells && (p.openingId !== undefined || p.band !== undefined || p.travel !== undefined || p.wallM)) {
        checkFittedBand(p,span);
        continue;
      }
      if (p.wallM) throw Error("A wall segment requires a fitted field.");
      const dims = span.filter((_,d) => d!=="xyz".indexOf(p.patch.charAt(0)));
      if (p.toM.some((x,d) => x<=(p.fromM[d] ?? NaN) || x>(dims[d] ?? NaN)+1e-8)) throw Error("Terminal outside room.");
    }
    const driven = new Set((f.terminals ?? []).filter(p => p.travel !== undefined || p.wallM).map(p => p.openingId));
    if (driven.size > 12 || (i && driven.size !== motion.size)) throw Error("Check opening travel across frames.");
    for (const openingId of driven) {
      const bands = f.terminals?.filter(p => p.openingId === openingId);
      const low = bands?.find(p => p.band === "low");
      const high = bands?.find(p => p.band === "high");
      if (!openingId || bands?.length !== 2 || !low || !high || (!low.wallM && low.travel === undefined) || low.travel !== high.travel ||
          JSON.stringify(low.wallM) !== JSON.stringify(high.wallM) ||
          low.fraction === undefined || low.fraction !== high.fraction || (low.travel === 0 && low.fraction > 0) ||
          low.patch[0] === "z" || low.patch !== high.patch || low.fromM[0] !== high.fromM[0] ||
          low.toM[0] !== high.toM[0] || low.toM[1] !== high.fromM[1] ||
          Math.abs(low.toM[1] - (low.fromM[1] + high.toM[1])/2) > 1e-7) throw Error("Check the two bands of each moving opening.");
      const extent = JSON.stringify([low.patch,low.fromM,low.toM,high.toM,low.wallM,low.travel !== undefined]);
      if (i && motion.get(openingId) !== extent) throw Error("Opening changed across frames.");
      motion.set(openingId,extent);
    }
    return {...f, temperaturesK:temperatures, velocitiesMps:velocities};
  });
  const field = {...data,frames};
  if (field.footprintM || (field.activeCells && field.occupied?.length)) checkedPoints(field);
  return field;
}

export type RoomField = ReturnType<typeof projectRoomField>;
export const ROOM_FIELD_FILE_LIMIT = 64000000;
export const roomFieldRelease = z.strictObject({
  format: z.literal("mutiny-room-field-v1"), binding: z.string().min(1).max(256), playback: z.unknown(),
});

/** The file is an operator-provided local snapshot. Its binding detects
 * mistakes, not authorship. Never use it to authorize a run or an edit. */
export function readRoomField(input: unknown, bind: (field: RoomField) => string): RoomField {
  const envelope = roomFieldRelease.parse(input);
  const field = projectRoomField(envelope.playback);
  if (bind(field) !== envelope.binding) throw Error("Room geometry changed. Ask for a new run.");
  return field;
}

type Triple = [number,number,number];
type Frame = RoomField["frames"][number];

/** Physical coordinates on the solver's nonuniform X-fastest mesh. Display
 * at most ten distinct cells per axis. Probes always read the full grid. */
function checkedPoints(field: z.infer<typeof report>) {
  const axes = field.widths.map((widths,d) => {
    const origin = field.originM[d] ?? 0;
    let edge = 0;
    const centres = widths.map(w => (edge += w) - w/2);
    const span = edge;
    const ends = centres.map((x,i) => x + (widths[i] ?? 0)/2);
    const cell = (x: number) => {
      const i = ends.findIndex(end => end > x + 1e-12);
      return i < 0 ? widths.length-1 : i;
    };
    const selected = new Set(Array.from({length:10},(_,i) => cell(span*(i+0.5)/10)));
    return { span, origin, cell, centres, selected, edgesMm:[0,...ends.map(m => convert(m,"m","mm"))] };
  });
  const [x,y,z] = axes;
  if (!x || !y || !z) throw Error("Missing room axes.");
  const ids = field.activeCells && new Map(field.activeCells.map((key,i) => [key,i]));
  const outline = field.footprintM?.map(([a,b]) => ({ x:convert(a,"m","mm"), y:convert(b,"m","mm") }));
  const layer = x.centres.length*y.centres.length;
  if (outline && (!ids || planOutlineProblem(outline))) throw Error("Check the clipped field outline and active cells.");
  const columns = outline && planGridCells(outline,x.edgesMm,y.edgesMm);
  if (columns && field.activeCells?.some(key => !columns[key % layer])) {
    throw Error("A field cell lies outside the room outline.");
  }
  const index = (i: number,j: number,k: number) => {
    const key = i + x.centres.length*(j + y.centres.length*k);
    return ids ? ids.get(key) ?? -1 : key;
  };
  const samples: { centerMm: Triple; cell: number }[] = [];
  for (const k of z.selected) for (const j of y.selected) for (const i of x.selected) {
    if (index(i,j,k)<0) continue;
    const centre = columns?.[i+x.centres.length*j]?.centroid;
    samples.push({ centerMm: [1000*x.origin+(centre?.x ?? 1000*(x.centres[i] ?? 0)),
      1000*y.origin+(centre?.y ?? 1000*(y.centres[j] ?? 0)),
      1000*(z.origin+(z.centres[k] ?? 0))], cell: index(i,j,k) });
  }
  const probes = (field.occupied ?? []).map(({id,positionM:p}) => {
    const a = p[0]-x.origin, b = p[1]-y.origin;
    if (outline && !pointInPolygon2D(convert(a,"m","mm"),convert(b,"m","mm"),outline)) {
      throw Error("Move the probe inside the angled room.");
    }
    return { id, positionM:p, cell:index(x.cell(a),y.cell(b),z.cell(p[2]-z.origin)) };
  });
  if (probes.some(p => p.cell<0)) throw Error("Move the probe into the solved air volume.");
  return { probes, samples, lengthMm: 75*Math.min(x.span,y.span,z.span) };
}

export function roomFieldGrid(field: RoomField) {
  const { probes, samples, lengthMm } = checkedPoints(field);
  let low = Infinity, high = -Infinity, peak = 0;
  for (const frame of field.frames) {
    for (const t of frame.temperaturesK) { low = Math.min(low,t); high = Math.max(high,t); }
    for (const v of frame.velocitiesMps) peak = Math.max(peak,Math.hypot(...v));
  }

  function arrows(frame: Frame, temperature: boolean) {
    return samples.flatMap(({centerMm,cell}) => {
      const direction = frame.velocitiesMps[cell], t = frame.temperaturesK[cell];
      if (!direction || t === undefined) return [];
      const fraction = temperature ? (high===low ? 0.5 : (t-low)/(high-low)) : (peak ? Math.hypot(...direction)/peak : 0);
      const color = "hsl(" + Math.round(220-216*fraction) + ", 85%, 47%)";
      return [{ centerMm, direction, lengthMm, color }];
    });
  }
  return { probes, arrows, low, high, peak };
}
