// SPDX-License-Identifier: Apache-2.0
// Match the opaque EnergyPlus shell by geometry, never by surface name or
// enumeration order. The zone uses world metres. Solver cells are local.
const near = (a,b) => Math.abs(a-b)<1e-7;
const same = (p,q) => p.every((x,d)=>near(x,q[d]));
const ring = points => points.map((p,i)=>[p,points[(i+1)%points.length]]);
const signed = points => ring(points).reduce((s,[p,q])=>s+p[0]*q[1]-p[1]*q[0],0)/2;
function check(ok) {
  if (!ok) throw Error("Match every room wall, floor and roof to the EnergyPlus footprint and outward winding.");
}
// Measure distance along an oriented wall. This preserves Euclidean area on
// a bevel and distinguishes the inner and outer sides of a reentrant corner.
function line(a,b) {
  const dx = b[0]-a[0], dy = b[1]-a[1];
  const length = Math.hypot(dx,dy);
  check(length>1e-7);
  const along = p=>((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length;
  const on = p=>near(((p[0]-a[0])*dy-(p[1]-a[1])*dx)/length,0);
  return {length,on,along};
}
function simplify(points) {
  return points.filter((p,i)=>{
    const a = points[(i+points.length-1)%points.length], b = points[(i+1)%points.length];
    const m = line(a,b);
    return !m.on(p) || m.along(p)<=0 || m.along(p)>=m.length;
  });
}
function centroid(points,area) {
  return [0,1].map(d=>ring(points).reduce((s,[p,q])=>
    s+(p[d]+q[d])*(p[0]*q[1]-p[1]*q[0]),0)/(6*area));
}
export function domainFaces(model,domain,dimensionsM,target,originM) {
  // A shared air loop retains its whole building. Resolve the compiler's
  // selected zone before measuring extents, even for identical rooms.
  const zones = Object.keys(model.Zone ?? {});
  const zone = target ?? zones[0];
  const allRows = Object.entries(model["BuildingSurface:Detailed"] ?? {});
  if (target!==undefined || model.Zone) {
    const unique = names=>new Set(names.map(n=>n.trim().toUpperCase())).size===names.length;
    if ((!target && zones.length!==1) || !zones.includes(zone) || !unique(zones) ||
        !unique(allRows.map(([name])=>name)) || allRows.some(([,f])=>!Object.hasOwn(model.Zone,f.zone_name))) {
      throw Error("Match each fitted surface to a unique compiled zone.");
    }
  }
  const rows = zone===undefined ? allRows : allRows.filter(([,f])=>f.zone_name===zone);
  check(rows.length>=5 && rows.length<=258);
  const points = rows.map(([,f])=>f.vertices.map(v=>["x","y","z"].map(d=>v["vertex_"+d+"_coordinate"])));
  check(points.every(list=>list.length>=3 && list.length<=256 && list.every(p=>p.every(Number.isFinite))));
  const all = points.flat();
  const origin = dimensionsM.map((_,d)=>Math.min(...all.map(p=>p[d])));
  if (target!==undefined && (!originM || !same(origin,originM))) {
    throw Error("The selected air loop zone does not match the room's model coordinates.");
  }
  check(dimensionsM.every((s,d)=>near(s,Math.max(...all.map(p=>p[d]))-origin[d])));
  const h = dimensionsM[2];
  const footprint = domain.footprintM;
  const floor = simplify(footprint);
  const area = signed(floor);
  check(Math.abs(area)>1e-8);
  const sides = [];
  const faces = {};
  const walls = ring(area>0 ? footprint : [...footprint].reverse()).map(([p,q])=>line(p,q));
  const covered = walls.map(()=>[]);
  rows.forEach(([id],i)=>{
    const poly = points[i].map(p=>p.map((x,d)=>x-origin[d]));
    const key = "face"+i;
    const z = poly[0][2];
    if (poly.every(p=>near(p[2],z))) {
      const xy = simplify(poly.map(([x,y])=>[x,y]));
      const a = signed(xy);
      const top = a>0;
      const expected = (a*area>0 ? floor : [...floor].reverse());
      check(near(z,top?h:0) && xy.length===expected.length &&
        expected.some((_,k)=>xy.every((p,j)=>same(p,expected[(j+k)%expected.length]))));
      const normal = top ? 5 : 4;
      check(!sides.some(s=>s.normal===normal));
      sides.push({key,normal,plane:z});
      faces[key] = {id,areaM2:Math.abs(a),centreM:[...centroid(xy,a),z]};
      return;
    }
    check(poly.length===4);
    const edge = ring(poly).find(([p,q])=>near(p[2],0) && near(q[2],0));
    check(edge);
    const [a,b] = edge;
    const j = poly.indexOf(a);
    check(same(poly[(j+2)%4],[b[0],b[1],h]) && same(poly[(j+3)%4],[a[0],a[1],h]));
    const axis = near(a[0],b[0]) ? 0 : near(a[1],b[1]) ? 1 : -1;
    const normal = axis<0 ? 6 : 2*axis+Number(axis===0 ? b[1]>a[1] : a[0]>b[0]);
    const k = walls.findIndex(w=>w.on(a) && w.on(b) && w.along(b)>w.along(a) &&
      w.along(a)>=-1e-7 && w.along(b)<=w.length+1e-7);
    check(k>=0);
    covered[k].push([walls[k].along(a),walls[k].along(b),a.slice(0,2)]);
    const wall = line(a,b);
    sides.push({key,normal,wall});
    faces[key] = {id,areaM2:wall.length*h,centreM:[(a[0]+b[0])/2,(a[1]+b[1])/2,h/2]};
  });
  check(sides.some(s=>s.normal===4) && sides.some(s=>s.normal===5));
  const seams = [];
  walls.forEach((wall,i)=>{
    let end = 0;
    for (const [lo,hi,start] of covered[i].sort((a,b)=>a[0]-b[0])) {
      check(near(lo,end));
      if (end>0) seams.push(start);
      end = hi;
    }
    check(near(end,wall.length));
  });
  function locate(p,normal,edge) {
    const matches = sides.filter(({normal:n,plane,wall})=>n===normal && (!wall ? near(p[2],plane) :
      wall.on(p) && wall.along(p)>0 && wall.along(p)<wall.length &&
      (!edge || (edge.every(wall.on) && wall.along(edge[0])>=-1e-7 &&
        wall.along(edge[1])<=wall.length+1e-7 && wall.along(edge[1])>wall.along(edge[0])))));
    check(matches.length<=1);
    return matches[0]?.key;
  }
  // EnergyPlus may subdivide a full-height wall after BIM extraction.
  // Retain the verified joints, without shifting a single air cell.
  function splitEdge([a,b]) {
    const edge = line(a,b);
    const inside = seams.filter(p=>edge.on(p) && edge.along(p)>1e-7 && edge.along(p)<edge.length-1e-7);
    return inside.sort((p,q)=>edge.along(p)-edge.along(q));
  }
  return {faces,locate,zone,...(seams.length && {splitEdge})};
}
