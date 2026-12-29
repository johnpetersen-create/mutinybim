import {
  applyMat4, inFrame, isPartModel3, mountedGeometry, PART_MOUNTS, partBaseMm, resolveDim, resolvePartModel, type ModelState,
  type PartInstance, type PartModel3, type PartTypeDefinition, type ResolvedPrimitive, type Vec3,
} from "@permitzip/bim-kernel";
import type { Convex } from "@permitzip/bim-lint";
import { partPieces } from "@permitzip/bim-lint";

/** The model of a part with bodies and joints, when nothing about how it is placed or what hangs on it goes unread. */
export function savedMechanism(m: ModelState, part: PartInstance, def: PartTypeDefinition, includeFixed = false): PartModel3 | null {
  const model=def.model;
  if (!model || !isPartModel3(model) || !model.features.length || (!includeFixed && !model.bodies.length) ||
    def.geometry.length || part.host!==undefined || part.planned!==undefined || part.planeId!==undefined ||
    part.mount!==undefined && !PART_MOUNTS.includes(part.mount) ||
    part.intakes || def.connectors.some(c=>c.intake) || part.curbMm!==undefined && part.curbMm!==0) return null;
  return [part.position.x,part.position.y,part.rotationDeg,partBaseMm(m,part)].every(Number.isFinite) ? model : null;
}

/** Four corners that all turn the same way. A collapsed or crossed outline isn't the solid that gets drawn. */
export function isConvexQuad(loop: readonly (readonly [number, number])[]): boolean {
  let winding = 0;
  return loop.length===4 && loop.every((a, i) => {
    const b = loop[(i+1)%4], c = loop[(i+2)%4];
    if (!b || !c) return false;
    const turn = (b[0]-a[0])*(c[1]-b[1]) - (b[1]-a[1])*(c[0]-b[0]);
    if (!Number.isFinite(turn) || Math.abs(turn)<=1e-6 || (winding && Math.sign(turn)!==winding)) return false;
    winding = Math.sign(turn);
    return true;
  });
}

type SketchCircle = Extract<PartModel3["sketches"][number]["entities"][number], { kind: "circle" }>;
type ParkedOutline = { kind: "rectangle" | "quad" } | { kind: "circle"; sketch: string; entity: SketchCircle };
interface ParkedEnvelope { readonly pieces: readonly Convex[]; readonly reason: string }

function parkedSourceOutlines(model: PartModel3): Map<string,ParkedOutline> | null {
  const outlines=new Map<string,ParkedOutline>();
  for(const feature of model.features){
    if(feature.kind!=="extrude" || feature.operation!=="join" || feature.visibility || outlines.has(feature.id)) return null;
    const profile=model.profiles.find(p=>p.id===feature.profile);
    if(!profile || profile.holes?.length) return null;
    const sketch=model.sketches.find(s=>s.id===profile.sketch);
    if(!sketch) return null;
    const ids=profile.outer.edges;
    if(new Set(ids).size!==ids.length) return null;
    const entities=ids.map(id=>sketch.entities.find(e=>e.id===id));
    const first=entities[0];
    if(entities.length===1 && first?.kind==="rectangle") outlines.set(feature.id,{kind:"rectangle"});
    else if(entities.length===4 && entities.every(e=>e?.kind==="line")) outlines.set(feature.id,{kind:"quad"});
    else if(entities.length===1 && first?.kind==="circle") outlines.set(feature.id,{kind:"circle",sketch:sketch.id,entity:first});
    else return null;
  }
  return outlines;
}

/** The eight corners of a closed analytic disk extrusion's enclosing box.
 * The same native plane and saved rigid pose map them into the part frame. */
function circleEnvelopeCorners(frame: Parameters<typeof inFrame>[0], transform: Parameters<typeof applyMat4>[0], center: {u:number;v:number}, radius:number, start:number, end:number): readonly {local:Vec3;posed:Vec3}[] | null {
  if(![center.u,center.v,radius,start,end].every(Number.isFinite) || radius<=1e-6 || !(end-start>1e-6)) return null;
  const corners:{local:Vec3;posed:Vec3}[]=[];
  for(const u of [center.u-radius,center.u+radius]) for(const v of [center.v-radius,center.v+radius]) for(const w of [start,end]) {
    const local=inFrame(frame,u,v,w), posed=applyMat4(transform,local);
    if(!local.every(Number.isFinite) || !posed.every(Number.isFinite)) return null;
    corners.push({local,posed});
  }
  return corners;
}

/**
 * The complete, saved pose of native straight-sided and round extrusions,
 * using the same pose resolver, including its fixed body, as partBodyMeshes.
 * This is neither a travel envelope nor a clash witness.
 *
 * Restrict the source profiles, not just the resolved program: curves also
 * appear there as straight chords. A rectangle or convex four-line loop is
 * bounded by its end corners. A circle instead uses its solved centre and
 * authored radius: the square enclosing the analytic disk, carried through
 * the same rigid body pose, contains the round solid even between drawn
 * vertices. Union with the resolver's drawn bounds and retain the Float32 pad.
 */
export function moveParkedModeledPart(m: ModelState, part: PartInstance, def: PartTypeDefinition): ParkedEnvelope | null {
  const model=savedMechanism(m,part,def);
  if (!model) return null;
  const base=partBaseMm(m,part);
  const outlines=parkedSourceOutlines(model);
  if(!outlines) return null;

  const pose=resolvePartModel(model,d=>resolveDim(def,part.values,d),{detail:"fine"});
  if(pose.issues.length || pose.unloaded?.length || pose.skins?.length || !pose.bodies || pose.featureBounds.length!==outlines.size) return null;
  const covered=new Set<string>();
  const analyticCorners=new Map<string,readonly Vec3[]>();
  let scale=Math.max(1,Math.abs(part.position.x),Math.abs(part.position.y),Math.abs(base));
  const include=(vs:readonly number[])=>{
    for(const v of vs) scale=Math.max(scale,Math.abs(v));
  };
  for(const body of pose.bodies){
    include(body.transform);
    for(const step of body.program.steps){
      const op=step.op, outline=outlines.get(step.id);
      if(!outline || covered.has(step.id) || step.operation!=="join" || step.transform ||
        op.kind!=="extrude" || !(op.end-op.start>1e-6) || op.loops.length!==1) return null;
      include([...op.frame.origin,op.start,op.end]);
      const loop=op.loops[0];
      if(!loop || loop.some(p=>!p.every(Number.isFinite))) return null;
      for(const p of loop) include(p);
      if(outline.kind==="circle") {
        // featureBounds is based on the sampled loop. A chord at an extreme
        // need not reach the analytic circle, especially after a body rotates.
        const center=pose.sketches.get(outline.sketch)?.solution.points.get(outline.entity.center);
        let radius:number;
        try { radius=resolveDim(def,part.values,outline.entity.radius); } catch { return null; }
        if(!center || ![center.u,center.v,radius].every(Number.isFinite) || radius<=1e-6 || loop.length<3) return null;
        include([center.u,center.v,radius]);
        const corners=circleEnvelopeCorners(op.frame,body.transform,center,radius,op.start,op.end);
        if(!corners) return null;
        for(const {local,posed} of corners) { include(local); include(posed); }
        analyticCorners.set(step.id,corners.map(c=>c.posed));
      } else if (!isConvexQuad(loop)) return null;
      covered.add(step.id);
    }
  }
  if(covered.size!==outlines.size) return null;
  // Covers conversion of the posed native Float32 buffer into scene metres
  // (again Float32), world relocation and projection roundoff. Include source
  // dimensions and body translations: large terms can cancel in final world
  // positions but still contribute to rounding before placement.
  for(const b of pose.featureBounds) { include(b.min); include(b.max); }
  const pad=1e-5+scale*2**-18;
  if(!Number.isFinite(pad)) return null;
  const boundsIds=new Set<string>();
  const boxes:ResolvedPrimitive[]=[];
  for(const b of pose.featureBounds){
    if(!covered.has(b.id) || boundsIds.has(b.id)) return null;
    boundsIds.add(b.id);
    const points=[b.min,b.max,...(analyticCorners.get(b.id)??[])];
    const [x,y,z]=[Math.min(...points.map(p=>p[0])),Math.min(...points.map(p=>p[1])),Math.min(...points.map(p=>p[2]))] as const;
    const dx=Math.max(...points.map(p=>p[0]))-x,dy=Math.max(...points.map(p=>p[1]))-y,dz=Math.max(...points.map(p=>p[2]))-z;
    if (!(dx>1e-6 && dy>1e-6 && dz>1e-6)) return null;
    const center:Vec3=[x+dx/2,y+dy/2,z+dz/2];
    const size:Vec3=[dx+2*pad,dy+2*pad,dz+2*pad];
    if(!center.every(Number.isFinite) || !size.every(Number.isFinite)) return null;
    boxes.push({kind:"box",center,size});
  }
  const pieces=partPieces(part,mountedGeometry(boxes,part.mount),base);
  const reason=[...outlines.values()].every(p=>p.kind==="rectangle")
    ? "saved-modeled-rectangular-extrusion-envelope" : "saved-modeled-convex-extrusion-envelope";
  return pieces.length===boxes.length ? {pieces,reason} : null;
}
