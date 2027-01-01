// SPDX-License-Identifier: Apache-2.0
// OpenFOAM Foundation 14 User Guide §5.1, polyMesh. Remove non-air
// cells before assembling owner/neighbour faces. Numbering is the compact
// subsequence of x-fastest grid indices used by probes and released fields.
import { activeCellIds, angledFootprint, domainColumns } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";
import { domainCounts, domainSpans, roomExchangeGrid } from "../../packages/bim-pack-thermal/src/airflow/room-exchange-grid.ts";
import { patches } from "./room-faces.mjs";
import { apertureBands } from "./dynamic-openings.mjs";
import { compilePorts } from "./terminal-ports.mjs";

function plateEdges(terminals,fit,openings) {
  const edges = [[],[],[]];
  for (const o of openings ?? []) {
    if (!o.wallM) throw Error("Rebuild the fitted opening from the room geometry.");
    for (const [x,y] of o.wallM) {
      edges[0].push(x);
      edges[1].push(y);
    }
    const bottom = o.fromM[1], top = o.toM[1];
    edges[2].push(bottom,(bottom+top)/2,top);
  }
  if (fit) for (const t of terminals ?? []) {
    const axes = [0,1,2].filter(d => "xyz"[d]!==t.patch[0]);
    for (const d of [0,1]) edges[axes[d]].push(t.fromM[d],t.toM[d]);
  }
  return edges;
}

export function domainCore(domain,maxCellM,terminals,fit,openings) {
  return domainCounts(domain.cutsM,maxCellM,plateEdges(terminals,fit,openings));
}

export function wallRatio(layers,operating) {
  // Bound total expansion on a fitted operating room. Compounding
  // adjacent-cell growth in both directions makes tiny edge cells with
  // little room for a live jet. Six layers still refine the first cell.
  return operating ? (layers===4 ? 2.25 : 1.5)**(1/(layers-1)) : layers===4 ? 2 : 1.6;
}

// Keep every compulsory plane. Reserve wall layers out of each end cell,
// independent of its neighbours. Interior corners use the requested core spacing.
function gradedAxis(spans,layers,operating) {
  const widths = spans.flatMap(({length,cells})=>Array(cells).fill(length/cells));
  if (!layers) return widths;
  const ratio = wallRatio(layers,operating);
  function wall(i) {
    const t = Math.min(operating ? 0.24 : 0.12,widths[i]/2);
    widths[i] -= t;
    return Array.from({length:layers},(_,k)=>t*ratio**k*(ratio-1)/(ratio**layers-1));
  }
  const left = wall(0), right = wall(widths.length-1);
  return [...left,...widths,...right.reverse()];
}

function list(name,kind,values) {
  return "FoamFile { version 2.0; format ascii; class "+kind+"; object "+name+"; }\n"+
    values.length+"\n(\n"+values.join("\n")+"\n)\n";
}

// Identity tolerance in metres for an intersection computed from opposite
// sides of a grid line. Keep physical coordinates in the point table.
const pointKey = p => p.map(v=>Math.round(v*1e9)).join(",");

// Two clipped columns can meet at a single vertex of the room. Only a
// complete, oppositely wound edge can carry flux between adjacent prisms.
function columnSides(columns) {
  const byEdge = new Map();
  return columns.map((column,index)=>{
    if (!column) return [];
    const {polygonM} = column;
    return polygonM.map((a,i)=>{
      const b = polygonM[(i+1)%polygonM.length];
      const dx = b[0]-a[0], dy = b[1]-a[1];
      const side = Math.abs(dx)<1e-9 ? Number(dy>0) : Math.abs(dy)<1e-9 ? 2+Number(dx<0) : 6;
      const length = Math.hypot(dx,dy);
      const p = pointKey(a), q = pointKey(b);
      if (length<1e-9 || p===q || byEdge.has(p+"/"+q)) throw Error("Check degenerate cells near a wall edge.");
      const face = {edge:[a,b],side,length,mid:[a[0]+dx/2,a[1]+dy/2]};
      const other = byEdge.get(q+"/"+p);
      if (other) {
        face.adjacent = other.index;
        other.face.adjacent = index;
      }
      byEdge.set(p+"/"+q,{face,index});
      return face;
    });
  });
}

// Split only exterior faces. Use the same points on each horizontal
// face to keep the prism watertight. The Courant estimate still sees
// the depth of the whole cell, even when a port crosses a seam.
function partitionWalls(sides,splitEdge) {
  return sides.map(row=>row.flatMap(face=>{
    if (face.adjacent!==undefined) return [face];
    const cuts = splitEdge(face.edge);
    if (!cuts.length) return [face];
    const points = [face.edge[0],...cuts,face.edge[1]];
    return points.slice(1).map((b,i)=>{
      const a = points[i];
      return {side:face.side,edge:[a,b],fullLength:face.length,
        length:Math.hypot(b[0]-a[0],b[1]-a[1]),mid:[(a[0]+b[0])/2,(a[1]+b[1])/2]};
    });
  }));
}

function meshWriter(names) {
  const points = [], lookup = new Map(), internal = [];
  const boundary = new Map(names.map(name=>[name,[]]));
  function add(corners,own,other) {
    const vertices = corners.map(p=>{
      const key = pointKey(p);
      if (!lookup.has(key)) {
        lookup.set(key,points.length);
        points.push("("+p.join(" ")+")");
      }
      return lookup.get(key);
    });
    const face = {text:vertices.length+"("+vertices.join(" ")+")",own,other};
    if (typeof other==="number") internal.push(face);
    else boundary.get(other).push(face);
  }
  function finish() {
    internal.sort((a,b)=>a.own-b.own || a.other-b.other);
    const descriptors = [], neighbours = internal.map(f=>f.other);
    for (const [name,group] of boundary) {
      if (!group.length) continue;
      const type = name.startsWith("port") ? "patch" : "wall";
      descriptors.push(name+" { type "+type+"; nFaces "+group.length+"; startFace "+internal.length+"; }");
      for (const face of group) internal.push(face);
    }
    return {points:list("points","vectorField",points),faces:list("faces","faceList",internal.map(f=>f.text)),
      owner:list("owner","labelList",internal.map(f=>f.own)),neighbour:list("neighbour","labelList",neighbours),
      boundary:list("boundary","polyBoundaryMesh",descriptors)};
  }
  return {add,finish};
}

// A fitted aperture owns only complete faces on its actual wall. A band
// along a recess can share the same nominal patch and sill as an outer
// window. Require the whole edge, its winding, and both layer elevations.
function containsBand(p,edge,z0,z1) {
  if (!edge || z0<p.fromM[1]-1e-8 || z1>p.toM[1]+1e-8) return false;
  const [[x,y]] = p.wallM, [nx,ny] = p.normal;
  const along = ([u,v])=>(v-y)*nx-(u-x)*ny;
  if (!edge.every(([u,v])=>Math.abs((u-x)*nx+(v-y)*ny)<1e-8)) return false;
  const start = along(edge[0]), end = along(edge[1]);
  return start>=-1e-8 && end<=p.toM[0]+1e-8 && end>start;
}

export function domainGrid(domain,dimensionsM,maxCellM,layers,terminals,fit,mapping,write=false,openings,box) {
  if (Boolean(domain.splitBox)!==Boolean(box)) throw Error("Match the wall partitions to the approved box grid.");
  const core = box ? box.widths.map(row=>row.length-2*layers) : domainCore(domain,maxCellM,terminals,fit,openings);
  const budget = roomExchangeGrid(dimensionsM,core,layers);
  if ("refused" in budget) throw Error(budget.refused);
  const {counts,cells} = budget;
  const widths = box?.widths ?? domainSpans(domain.cutsM,maxCellM,plateEdges(terminals,fit,openings)).map(axis=>gradedAxis(axis,layers,fit && terminals?.length));
  const edges = widths.map((axis,d)=>{
    const xs = [0];
    for (const w of axis) xs.push(xs.at(-1)+w);
    if (Math.abs(xs.at(-1)-dimensionsM[d])>1e-7) throw Error("Check the domain extents.");
    return xs;
  });
  const ports = box?.ports ?? compilePorts(terminals,dimensionsM,widths,apertureBands(openings ?? []));
  const columns = domainColumns(domain,widths);
  const baseSides = columnSides(columns);
  const sides = mapping.splitEdge ? partitionWalls(baseSides,mapping.splitEdge) : baseSides;
  const activeCells = activeCellIds(domain,widths,columns);
  if (box && (activeCells.length!==budget.cells || activeCells.some((id,i)=>i!==id))) {
    throw Error("A subdivided box must keep every air cell in dense order.");
  }
  const full = domain.obstructions.length ? activeCellIds({...domain,obstructions:[]},widths,columns) : activeCells;
  if (activeCells.length<2) throw Error("No connected air volume.");
  const labels = new Int32Array(cells).fill(-2); // -2 outside, -1 insulated solid
  for (const i of full) labels[i] = -1;
  activeCells.forEach((i,j)=>{ labels[i] = j; });
  const names = Object.keys(mapping.faces);
  const areas = Object.fromEntries(names.map(k=>[k,mapping.faces[k].areaM2]));
  const gross = Object.fromEntries(names.map(k=>[k,0]));
  const solidAreas = {...gross}, portAreas = ports.map(()=>0);
  const writer = write && meshWriter([...names,"obstacle",...ports.map(p=>p.name)]);
  const layer = counts[0]*counts[1];
  const volumes = [], centres = [];
  let obstacleArea = 0;
  for (const id of full) {
    const owner = labels[id];
    const index = id%layer, k = Math.floor(id/layer);
    const {centreM,areaM2} = columns[index];
    const z0 = edges[2][k], z1 = edges[2][k+1], z = (z0+z1)/2;
    if (owner>=0) {
      volumes.push(areaM2*widths[2][k]);
      centres.push(z);
    }
    function face(side,neighbour,area,centre,edge,fullArea=area) {
      let target = neighbour;
      if (neighbour>=0) {
        if (owner<0 || owner>=neighbour) return;
      } else if (neighbour===-1) {
        if (owner<0) return;
        obstacleArea += area;
        target = "obstacle";
      } else {
        const wall = mapping.locate(centre,side,edge);
        if (!Object.hasOwn(gross,wall)) throw Error("Unmatched envelope face.");
        gross[wall] += area;
        if (owner<0) return;
        let port = -1;
        for (const [i,p] of ports.entries()) {
          const matches = p.wallM ? containsBand(p,edge,z0,z1) :
            p.patch===patches[side] && centre.every((v,d)=>v>p.lo[d] && v<p.hi[d]);
          if (!matches) continue;
          if (port>=0) throw Error("Overlapping opening or terminal faces.");
          port = i;
          p.normalDepthM = Math.min(p.normalDepthM ?? Infinity,volumes[owner]/fullArea);
        }
        if (port<0) {
          solidAreas[wall] += area;
          target = wall;
        } else {
          portAreas[port] += area;
          target = ports[port].name;
        }
      }
      if (!writer) return;
      // CCW base points face up. Wind bottom and vertical faces outwards.
      const corners = edge
        ? [[...edge[0],z0],[...edge[1],z0],[...edge[1],z1],[...edge[0],z1]]
        : sides[index].map(s=>[...s.edge[0],centre[2]]);
      writer.add(side===4 ? corners.reverse() : corners,owner,target);
    }
    for (const {side,length,mid,edge,adjacent,fullLength=length} of sides[index]) {
      face(side,adjacent===undefined ? -2 : labels[k*layer+adjacent],length*widths[2][k],[...mid,z],edge,fullLength*widths[2][k]);
    }
    face(4,labels[id-layer] ?? -2,areaM2,[...centreM,z0]);
    face(5,labels[id+layer] ?? -2,areaM2,[...centreM,z1]);
  }
  if (ports.some((p,i)=>Math.abs(portAreas[i]-p.areaM2)>1e-7*p.areaM2)) {
    throw Error("A terminal or opening is outside the room, partially covered or blocked by an obstruction.");
  }
  if (names.some(k=>!(solidAreas[k]>0 && Math.abs(gross[k]-areas[k])<=1e-7*areas[k]))) {
    throw Error("Check covered surfaces and align every wall edge with the mesh.");
  }
  if (obstacleArea) solidAreas.obstacle = obstacleArea;
  return {widths,counts,ports,activeCells,volumes,centres,areas,solidAreas,columns,
    ...(angledFootprint(domain) && {footprintM:domain.footprintM}),
    airVolumeM3:volumes.reduce((a,b)=>a+b,0),...(writer && {files:writer.finish()})};
}
