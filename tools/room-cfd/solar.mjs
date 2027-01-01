// SPDX-License-Identifier: Apache-2.0
// Meter EnergyPlus solar terms independently from the sensible airflow.
// Only native convection at a closed pane becomes a local CFD source.
import { z } from "zod";
import { patches, faceAxis } from "./room-faces.mjs";

const watts = z.number().min(-1e6).max(1e6);
const exposure = z.number().nonnegative();
const fraction = z.number().min(0).max(1);
const pane = z.strictObject({
  id:z.string().min(1).max(128),host:z.string().min(1),areaM2:z.number().positive(),
  incidentW:exposure,sunlit:fraction,transmittedW:exposure,temperatureK:z.number().min(240).max(370),toAirW:watts,
});
const surface = z.strictObject({
  opaqueAreaM2:z.number().positive(),absorbedW:exposure,incidentW:exposure.optional(),sunlit:fraction.optional(),
});
export const solarReport = z.strictObject({
  incidentW:exposure,transmittedW:exposure,windowW:watts,faces:z.record(z.string(),surface),windows:z.array(pane).max(12),
});

const sum = (rows,key) => rows.reduce((s,r)=>s+(r[key] ?? 0),0);
const same = (a,b)=>Math.abs(a-b)<1e-7;
const sun = wall=>wall.outside_boundary_condition==="Outdoors" && wall.sun_exposure==="SunExposed";
const walls = "BuildingSurface:Detailed", inserts = "FenestrationSurface:Detailed";
function windows(doc,zone) {
  return Object.entries(doc[inserts] ?? {}).filter(([,row])=>doc[walls][row.building_surface_name].zone_name===zone);
}
function area(row) {
  const edge = (a,b)=>Math.hypot(...["x","y","z"].map(k=>row["vertex_"+a+"_"+k+"_coordinate"]-row["vertex_"+b+"_"+k+"_coordinate"]));
  return edge(1,2)*edge(2,3);
}

export function reviewSolar(model,liveHVAC) {
  const zone = liveHVAC?.zone;
  const distribution = Object.values(model.Building)[0].solar_distribution;
  if (!liveHVAC?.airLoops?.length || !["FullExterior","FullInteriorAndExterior"].includes(distribution) ||
      !Object.values(model[walls]).some(w=>w.zone_name===zone && sun(w))) {
    throw Error("Solar exchange needs detailed air loops and a sun-exposed exterior surface.");
  }
  const glass = windows(model,zone);
  for (const [,w] of glass) {
    const wall = model[walls][w.building_surface_name];
    if (!sun(wall) || wall.surface_type!=="Wall" || w.surface_type!=="Window" || (w.multiplier ?? 1)!==1 ||
        w.outside_boundary_condition_object || w.frame_and_divider_name || !(area(w)>0)) {
      throw Error("Retain only closed exterior windows on exposed walls.");
    }
  }
  return {zone,distribution,shadeCount:Object.keys(model["Shading:Building:Detailed"] ?? {}).length,
    windowCount:glass.length,scope:"Check the sun position, glazing construction and exterior shading. "+
      "Only exterior windows closed for the entire study retain native glazing. Other inserts use equivalent opaque walls."};
}

// The compiler writes window corners in world metres to four decimal
// places. Check positions as well as area to distinguish identical panes.
function matchesPane(glass,opening,{originM,dimensionsM}) {
  const patch = patches.indexOf(opening.patch);
  const axis = faceAxis(patch);
  const plane = (patch%2)*dimensionsM[axis];
  const jambs = opening.wallM ?? [opening.fromM,opening.toM].map(([v])=>axis===0 ? [plane,v] : [v,plane]);
  const native = [1,2,3,4].map(i=>["x","y","z"].map(k=>glass["vertex_"+i+"_"+k+"_coordinate"]));
  for (const [x,y] of jambs) for (const [,z] of [opening.fromM,opening.toM]) {
    const match = native.findIndex(p=>[x,y,z].every((v,i)=>Math.abs(v+originM[i]-p[i])<=0.000050001));
    if (match<0) return false;
    native.splice(match,1);
  }
  return true;
}

function clearArea(opening) {
  return (opening.toM[0]-opening.fromM[0])*(opening.toM[1]-opening.fromM[1]);
}

// A plate belongs to an actual compiler surface and both adjacent port strips.
// Avoid matching by window name, wall direction or ordering.
export function bindSolar(openings,hvacReview,model,liveHVAC,mesh) {
  const native = new Map(windows(model,liveHVAC.zone));
  const bindings = hvacReview.solarWindows;
  if (bindings?.length!==native.size || new Set(bindings.map(x=>x.elementId)).size!==native.size) {
    throw Error("Review all native glass and aperture identities.");
  }
  for (const {id,elementId} of bindings) {
    const opening = openings?.find(row=>row.elementId===elementId);
    const glass = native.get(id);
    if (!glass || !opening || opening.openingType!=="window" || opening.adjacency.kind!=="outside" ||
        opening.schedule.some(t=>t.fraction!==0 || t.travel) ||
        !matchesPane(glass,opening,mesh)) {
      throw Error("Match closed window identities, areas and schedules to the reviewed room.");
    }
    opening.solarWindowId = id;
    opening.solarAreaM2 = area(glass);
    native.delete(id);
  }
}

export function checkSolar(model,liveHVAC,withSolar,run) {
  const native = withSolar && windows(model,liveHVAC.zone);
  for (const {solar:s,faces} of run.steps) {
    if (!!s!==!!withSolar) throw Error("Solar mode changed.");
    if (!s) continue;
    solarReport.parse(s);
    const values = Object.values(s.faces);
    if (Object.keys(faces).length!==values.length || s.windows.length!==native.length ||
        !same(s.transmittedW,sum(s.windows,"transmittedW")) || !same(s.windowW,sum(s.windows,"toAirW")) ||
        !same(s.incidentW,sum(values,"incidentW")+sum(s.windows,"incidentW"))) throw Error("Incomplete solar budget.");
    for (const [i,[id,w]] of native.entries()) {
      const p = s.windows[i];
      if (p.id!==id || faces[p.host]?.id!==w.building_surface_name || !same(area(w),p.areaM2) ||
          p.transmittedW>p.incidentW+1e-6) throw Error("Window identity or solar transmission changed.");
    }
    for (const [key,f] of Object.entries(faces)) {
      const exposed = sun(model[walls][f.id]);
      const host = s.faces[key];
      const net = f.areaM2-sum(s.windows.filter(p=>p.host===key),"areaM2");
      if (!host || !same(net,host.opaqueAreaM2) || !same(f.opaqueAreaM2 ?? f.areaM2,net) ||
          exposed!==(host.incidentW!==undefined) || exposed!==(host.sunlit!==undefined)) {
        throw Error("Check opaque and glazed solar areas.");
      }
    }
  }
}

// Foundation 14 patchCells selects the adjacent cells on the generated
// mesh. heatSource distributes the signed power by their actual volumes.
// The ports themselves must be sealed, with independently metered zero flux.
export function solarSources(solar,openings,ports) {
  const retained = openings?.filter(o=>o.solarWindowId) ?? [];
  if (!solar && !retained.length) return "";
  const {windows,windowW} = solarReport.parse(solar);
  if (!same(windowW,sum(windows,"toAirW")) || windows.length!==retained.length ||
      new Set(windows.map(w=>w.id)).size!==windows.length) throw Error("Check the complete closed glass budget.");
  return windows.map((w,i)=>{
    const opening = retained.find(o=>o.solarWindowId===w.id);
    const strips = ports.filter(p=>p.band && p.elementId===opening?.elementId);
    if (!opening || strips.length!==2 || !same(w.areaM2,opening.solarAreaM2) ||
        !same(clearArea(opening),sum(strips,"areaM2")) || strips[0].name===strips[1].name ||
        strips[0].band!=="low" || strips[1].band!=="high" ||
        strips.some(p=>p.flowM3s!==0 || !/^port[0-9]+$/.test(p.name))) {
      throw Error("Only closed and fully metered glass can supply window convection.");
    }
    const names = strips.map(p=>p.name).join(" ");
    return "\nglazing"+i+" { type heatSource; cellZone { type patchCells; patches ("+names+"); } Q "+w.toAirW+"; }";
  }).join("");
}

function compare(a,b) {
  if (!a && !b) return [];
  if (!a || !b || !same(a.windowW,sum(a.windows,"toAirW")) || !same(b.windowW,sum(b.windows,"toAirW")) ||
      a.windows.length!==b.windows.length || a.windows.some((p,i)=>
    p.id!==b.windows[i].id || p.host!==b.windows[i].host || p.areaM2!==b.windows[i].areaM2)) {
    throw Error("Window set changed across solar trials.");
  }
  return a.windows.map((p,i)=>[p,b.windows[i]]);
}

export function solarConverged(applied,measured) {
  return compare(applied,measured).reduce((s,[a,b])=>s+Math.abs(a.toAirW-b.toAirW),0)<=0.05;
}

export function solarSensitivity(first,second) {
  const a = first.solar, b = second.solar;
  const glass = compare(a,b);
  const relative = (x,y)=>Math.abs(x-y)/Math.max(0.05,Math.abs(y));
  let fraction = 0, temperatureK = 0;
  for (const [p,q] of glass) {
    if (p.incidentW!==q.incidentW || p.transmittedW!==q.transmittedW || p.sunlit!==q.sunlit) throw Error("Window exposure changed.");
    fraction = Math.max(fraction,relative(p.toAirW,q.toAirW));
    temperatureK = Math.max(temperatureK,Math.abs(p.temperatureK-q.temperatureK));
  }
  for (const [k,p] of Object.entries(a?.faces ?? {})) {
    const q = b.faces[k];
    if (p.opaqueAreaM2!==q.opaqueAreaM2 || p.incidentW!==q.incidentW || p.sunlit!==q.sunlit) throw Error("Host exposure changed.");
    fraction = Math.max(fraction,relative(p.absorbedW,q.absorbedW));
  }
  return {fraction,temperatureK};
}

export function solarSummary(steps) {
  if (!steps.some(s=>s.envelope.solar)) return;
  let peakIncidentW = 0, peakTransmittedW = 0, transmittedJ = 0;
  for (const {envelope,appliedSolar,durationS} of steps) {
    const s = solarReport.parse(envelope.solar);
    if (!solarConverged(appliedSolar,s)) throw Error("Incomplete window heat exchange.");
    peakIncidentW = Math.max(peakIncidentW,s.incidentW);
    peakTransmittedW = Math.max(peakTransmittedW,s.transmittedW);
    transmittedJ += s.transmittedW*durationS;
  }
  return {peakIncidentW,peakTransmittedW,transmittedJ};
}
