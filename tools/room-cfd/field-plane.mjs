// SPDX-License-Identifier: Apache-2.0
// Shared by the probe resolver and standalone report. A wall itself is not
// a solved air point, even when it cuts a cell containing a valid sample.
export function insideFootprint([x,y],polygon) {
  let inside = false;
  for (let i=0;i<polygon.length;i++) {
    const [ax,ay] = polygon[i], [bx,by] = polygon[(i+1)%polygon.length];
    const dx = bx-ax, dy = by-ay;
    if (Math.abs((x-ax)*dy-(y-ay)*dx)<=1e-9*Math.hypot(dx,dy) &&
        x>=Math.min(ax,bx)-1e-9 && x<=Math.max(ax,bx)+1e-9 &&
        y>=Math.min(ay,by)-1e-9 && y<=Math.max(ay,by)+1e-9) return false;
    if ((ay>y)!==(by>y) && x<ax+dx*(y-ay)/dy) inside = !inside;
  }
  return inside;
}

// Shared between numerical tests and the offline report. Time in seconds,
// distance in metres. One graded block, X fastest, then Y, then Z.
export function fieldMesh({widths,originM,frames,activeCells,footprintM}) {
  const stride = [1,widths[0].length,widths[0].length*widths[1].length];
  const centres = [], edges = [], span = [];
  for (const axis of widths) {
    const e = [0];
    centres.push(axis.map(w => {
      e.push(e.at(-1)+w);
      return e.at(-1)-w/2;
    }));
    edges.push(e);
    span.push(e.at(-1));
  }

  // First entry strictly greater than value.
  function upper(values,value) {
    let lo = 0, hi = values.length;
    while (lo<hi) {
      const mid = (lo+hi)>>1;
      if (values[mid]>value) hi = mid;
      else lo = mid+1;
    }
    return lo;
  }
  const times = frames.map(f => f.endS);
  const cell = (axis,m) => Math.min(centres[axis].length-1,Math.max(0,upper(edges[axis],m+1e-12)-1));
  const ids = activeCells && new Map(activeCells.map((key,i)=>[key,i]));
  const index = point => {
    if (footprintM && !insideFootprint(point,footprintM)) return -1;
    const key = point.reduce((i,m,d) => i+stride[d]*cell(d,m),0);
    return ids ? ids.get(key) ?? -1 : key;
  };
  const local = positionM => positionM.map((p,d) => p-originM[d]);
  const absolute = point => point.map((p,d) => p+originM[d]);

  function at(seconds) {
    if (!(seconds>=times[0] && seconds<=times.at(-1))) throw Error("Outside the solved window.");
    const a = upper(times,seconds)-1;
    const b = seconds===times[a] ? a : a+1;
    const fraction = b===a ? 0 : (seconds-times[a])/(times[b]-times[a]);
    const p = frames[a], q = frames[b];
    const lerp = (x,y) => x+(y-x)*fraction;
    const velocity = (i,d) => lerp(p.velocitiesMps[i][d],q.velocitiesMps[i][d]);
    const celsius = i => lerp(p.temperaturesK[i],q.temperaturesK[i])-273.15;
    const speed = i => Math.hypot(velocity(i,0),velocity(i,1),velocity(i,2));
    // Boundary conditions are held over the interval ending at q.
    return {a,b,frame:q,velocity,celsius,speed};
  }

  // Bracket the physical point with neighbouring cell centres. Clamp the
  // half-cells at the walls rather than inventing values beyond the data.
  function bracket(axis,x) {
    if (ids) return [cell(axis,x),0,0,x];
    const list = centres[axis], j = upper(list,x);
    if (!j || j===list.length) return [j ? j-1 : 0,0,0];
    return [j-1,stride[axis],(x-list[j-1])/(list[j]-list[j-1])];
  }

  function section(normal,layer,offsetM) {
    const [u,v] = [0,1,2].filter(d => d!==normal);
    const w = span[u], h = span[v], base = layer*stride[normal];
    const sliceM = offsetM ?? centres[normal][layer];
    // A vertical section through a recess may touch several separate air regions.
    // Pair crossing coordinates in increasing order using half-open edges.
    function outlines() {
      if (!footprintM) return [[[0,0],[w,0],[w,h],[0,h]]];
      if (normal===2) return [footprintM];
      const hits = [];
      for (const [i,p] of footprintM.entries()) {
        const q = footprintM[(i+1)%footprintM.length];
        if ((p[normal]>sliceM)===(q[normal]>sliceM)) continue;
        hits.push(p[u]+(sliceM-p[normal])*(q[u]-p[u])/(q[normal]-p[normal]));
      }
      hits.sort((a,b)=>a-b);
      const paths = [];
      for (let i=1;i<hits.length;i+=2) {
        const a = hits[i-1], b = hits[i];
        if (b>a) paths.push([[a,0],[b,0],[b,h],[a,h]]);
      }
      return paths;
    }
    const point = (x,y) => {
      const p = [];
      p[u] = x; p[v] = y; p[normal] = sliceM;
      return p;
    };
    const inside = (x,y) => x>=0 && y>=0 && x<w && y<h;
    const across = x => bracket(u,x), up = y => bracket(v,y);
    function bilinear([i,dx,s,x],[j,dy,t,y],sample) {
      if (footprintM && !insideFootprint(point(x,y),footprintM)) return NaN;
      const k = base+i*stride[u]+j*stride[v];
      if (ids) return ids.has(k) ? sample(ids.get(k)) : NaN;
      return (1-t)*((1-s)*sample(k)+s*sample(k+dx)) + t*((1-s)*sample(k+dy)+s*sample(k+dy+dx));
    }
    function projected(field,x,y) {
      const i = across(x), j = up(y);
      return [u,v].map(d => bilinear(i,j,k => field.velocity(k,d)));
    }
    // A 2D visual cue only. Ignore out-of-plane velocity and stop at an
    // edge instead of wrapping into the opposite wall.
    function advance(first,mid,x,y,dt) {
      if (ids) return; // No path interpolation through unsolved space.
      const [a,b] = projected(first,x,y);
      const mx = x+a*dt/2, my = y+b*dt/2;
      if (!inside(mx,my)) return;
      const [c,d] = projected(mid,mx,my);
      const nx = x+c*dt, ny = y+d*dt;
      if (inside(nx,ny)) return [nx,ny];
    }
    function intersection(port) {
      if (port.wallM) {
        const [a,b] = port.wallM;
        const bottom = port.fromM[1], top = port.toM[1];
        if (normal===2) return sliceM>=bottom && sliceM<top ? port.wallM : undefined;
        if ((a[normal]>sliceM)===(b[normal]>sliceM)) return;
        const offset = a[u]+(sliceM-a[normal])*(b[u]-a[u])/(b[normal]-a[normal]);
        return [[offset,bottom],[offset,top]];
      }
      const axis = "xyz".indexOf(port.patch[0]);
      if (axis===normal) return;
      const [one] = [0,1,2].filter(d => d!==axis);
      const k = one===normal ? 0 : 1;
      if (sliceM<port.fromM[k] || sliceM>=port.toM[k]) return;
      const plane = port.patch.endsWith("Max") ? span[axis] : 0;
      const line = values => axis===u ? [plane,values[1-k]] : [values[1-k],plane];
      return [line(port.fromM),line(port.toM)];
    }
    return {u,v,w,h,sliceM,outlines,point,across,up,bilinear,advance,intersection};
  }

  return {span,centres,edges,times,index,cell,local,absolute,section,at};
}

// The time labels and offline playback use the same precision. Very small flows
// must remain distinguishable from a stopped supply. Keep raw data intact.
export function fieldLabel(value) {
  const small = Math.abs(value)<0.001;
  return String(Number(small ? value.toPrecision(2) : value.toFixed(4)));
}
