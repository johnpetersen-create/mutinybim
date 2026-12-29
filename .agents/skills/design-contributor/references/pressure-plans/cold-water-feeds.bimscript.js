// Read-only. Compare nearby cold-water inlets that appear to share a fixture wall.
// A pair on different headers is a review question. Never infer a design violation.
import { defineScript, schedule, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["level","space","room","part","part_type","run_segment","run_fitting","mep_system","service_link"] },
  parameters: {
    spacing: { type: "quantity", kind: "length", unit: "mm", label: "Maximum adjacent fixture spacing", default: units.mm(1500), min: units.mm(1), max: units.mm(5000) },
    traceBallStops: { type: "boolean", label: "Trace through ordinary ball stops, retaining them in the report", default: true },
    exempt: { type: "text", label: "Dedicated fixture or type IDs, comma separated", default: "", maxLength: 400 },
    offset: { type: "number", integer: true, label: "Pairs to skip", default: 0, min: 0, max: 1000000 }
  },
  run(ctx, { spacing, traceBallStops, exempt, offset }) {
    const limit = units.in_(spacing, "mm");
    const keep = new Set(exempt.split(",").map(id => id.trim()).filter(Boolean));
    const get = id => ctx.model.find(id);
    const cold = new Set(ctx.model.ofKind("mep_system").filter(s => s.systemKind === "domestic_cold_water").map(s => s.id));
    const assets = schedule.assetRegister(ctx, { categories: ["plumbing_fixture"] });
    const summary = { systems: cold.size, connectedInlets: 0, openColdPorts: 0, excluded: 0, noRoom: 0,
      unresolved: 0, traced: 0, differentHeaders: 0, sameHeader: 0, sharedTakeoff: 0, parentReview: 0 };
    const rows = new Map(), pairs = [], headerCache = new Map();
    const fixtureIds = new Set(assets.rows.map(r=>r.elementId));
    const returnsTo = (ref,id,port) => ref?.elementId===id && ref.port===port;
    const compatible = (el,run) => el?.domain==="pipe" && el.systemId===run.systemId && el.levelId===run.levelId;
    const isEnd = p=>p==="start" || p==="end";
    function outletOK(tee,host) {
      if (!compatible(tee,host) || tee.kind!=="run_fitting" || tee.fittingType!=="tee" ||
          tee.host?.segmentId!==host.id || tee.ports.length!==1) return false;
      const opening=tee.ports[0], out=opening.link;
      if (!out) return false;
      const leg=get(out.elementId);
      return compatible(leg,host) && leg.kind==="run_segment" && isEnd(out.port) &&
        returnsTo(leg.links[out.port],tee.id,opening.id);
    }
    function hostedOn(run) {
      let stops=0, sideTees=0;
      for (const id of run.branches) {
        const f=get(id);
        if (!compatible(f,run) || f.kind!=="run_fitting" || f.host?.segmentId!==run.id) return;
        if (outletOK(f,run)) sideTees++;
        else if (traceBallStops && f.fittingType==="accessory" && f.family==="pipe.valve.ball") stops++;
        else return;
      }
      return {stops,sideTees};
    }
    // End-to-end only. Never take a side outlet as the upstream continuation.
    function walk(basis,prev,ref,seen) {
      let stops=0, sideTees=0;
      for (let n=0; ref && n<32; n++) {
        const el=get(ref.elementId);
        if (!el || seen.has(el.id)) return;
        seen.add(el.id);
        if (el.kind==="part") {
          if (fixtureIds.has(el.id) && el.levelId===basis.levelId && !el.planned &&
              returnsTo(el.links?.[ref.port],prev.elementId,prev.port)) return {terminal:el.id};
          return;
        }
        if (!compatible(el,basis)) return;
        if (el.kind==="run_segment") {
          if (!isEnd(ref.port) || !returnsTo(el.links[ref.port],prev.elementId,prev.port)) return;
          const branches=hostedOn(el);
          if (!branches) return;
          stops+=branches.stops;
          sideTees+=branches.sideTees;
          const far=ref.port==="start"?"end":"start";
          prev={elementId:el.id,port:far};
          ref=el.links[far];
        } else if (el.kind==="run_fitting") {
          if (!returnsTo(el.ports.find(p=>p.id===ref.port)?.link,prev.elementId,prev.port)) return;
          if (el.host) {
            const header=get(el.host.segmentId);
            if (header?.kind!=="run_segment" || !header.branches.includes(el.id) || !outletOK(el,header) ||
                Math.abs(header.start.z-header.end.z)>0.01 || seen.has(header.id)) return;
            return {tap:el.id,header:header.id,stops,sideTees};
          }
          if (el.fittingType==="cap" && el.ports.length===1) return {terminal:el.id};
          if (!["elbow","transition"].includes(el.fittingType) || el.ports.length!==2) return;
          const far=el.ports.find(p=>p.id!==ref.port);
          if (!far) return;
          prev={elementId:el.id,port:far.id};
          ref=far.link;
        } else return;
      }
    }
    // A common local takeoff needs a single parent tee and a known termination.
    // An open end, device, dangling tee, cycle or second parent is inconclusive.
    function parentOf(id) {
      if (headerCache.has(id)) return headerCache.get(id);
      const h=get(id), seen=new Set([id]);
      const ends=["start","end"].map(port => walk(h,{elementId:id,port},h.links[port],seen));
      const parents=ends.filter(e=>e?.tap);
      const terminal=ends.find(e=>e?.terminal)?.terminal;
      const result=hostedOn(h) && parents.length===1 && terminal && !seen.has(parents[0].header)
        ? {tap:parents[0].tap,terminal} : null;
      headerCache.set(id,result);
      return result;
    }
    for (const row of assets.rows) {
      const part=get(row.elementId);
      if (part?.kind!=="part" || part.planned) continue;
      const declared=get(part.typeId)?.definition?.connectors || [];
      const ports=new Set(declared.filter(c=>c.systemKind==="domestic_cold_water" && c.flowDirection!=="out").map(c=>c.id));
      for (const [id,ref] of Object.entries(part.links||{})) {
        if (!ref || !cold.has(get(ref.elementId)?.systemId)) continue;
        const connector=declared.find(c=>c.id===id);
        if (connector?.flowDirection==="out") continue;
        if (connector?.systemKind && connector.systemKind!=="domestic_cold_water") { summary.unresolved++; continue; }
        ports.add(id);
      }
      for (const port of ports) {
        const ref=part.links?.[port];
        if (!ref) { summary.openColdPorts++; continue; }
        const seg=get(ref.elementId);
        if (seg?.kind!=="run_segment" || !cold.has(seg.systemId) || seg.levelId!==part.levelId) {
          summary.unresolved++; continue;
        }
        summary.connectedInlets++;
        if (keep.has(part.id) || keep.has(part.typeId)) { summary.excluded++; continue; }
        const room=row.space?.value?.id;
        if (!room) { summary.noRoom++; continue; }
        const path=walk(seg,{elementId:part.id,port},ref,new Set([part.id]));
        if (!path?.tap) { summary.unresolved++; continue; }
        const result={fixture:part.id,mark:part.mark,...path};
        summary.traced++;
        const group=JSON.stringify([seg.systemId,part.levelId,room]);
        const groupRows=rows.get(group)||[];
        groupRows.push({part,result,room});
        rows.set(group,groupRows);
      }
    }
    // Sweep each room separately. Facing and normal offsets only approximate
    // the fixture wall. A conflicting explicit wall host always excludes a pair.
    let total=0, pageChars=0, pageFull=false;
    for (const list of rows.values()) {
      list.sort((a,b)=>a.part.position.x-b.part.position.x || a.part.position.y-b.part.position.y);
      for (let i=0;i<list.length;i++) for(let j=i+1;j<list.length;j++) {
        const a=list[i], b=list[j], p=a.part, q=b.part;
        const x=q.position.x-p.position.x, y=q.position.y-p.position.y;
        if (x>limit) break;
        const gap=Math.hypot(x,y), theta=p.rotationDeg*Math.PI/180;
        if (gap<=0 || gap>limit || p.id===q.id || Math.cos(theta-q.rotationDeg*Math.PI/180)<0.999 ||
            Math.abs(y*Math.cos(theta)-x*Math.sin(theta))>200) continue;
        if ((p.host?.kind==="wall_face" || q.host?.kind==="wall_face") &&
            (p.host?.kind!=="wall_face" || q.host?.kind!=="wall_face" || p.host.elementId!==q.host.elementId || p.host.side!==q.host.side)) continue;
        const same=a.result.header===b.result.header;
        if (same) summary.sameHeader++; else summary.differentHeaders++;
        const pa=parentOf(a.result.header), pb=parentOf(b.result.header);
        let commonTakeoff=null;
        if (pa && pb && pa.tap===pb.tap) commonTakeoff=pa.tap;
        else if (pa && pa.tap===b.result.tap && pa.terminal===q.id) commonTakeoff=pa.tap;
        else if (pb && pb.tap===a.result.tap && pb.terminal===p.id) commonTakeoff=pb.tap;
        const parentReview=!commonTakeoff && (!pa || !pb);
        if (commonTakeoff) summary.sharedTakeoff++;
        if (parentReview) summary.parentReview++;
        const takeoff=commonTakeoff ? "shared takeoff" : same ? "separate taps on one header" : "different header paths";
        if (total++<offset || pageFull) continue;
        const pair={space:a.room,spacingMm:Math.round(gap),
          relation:same?"same header segment":"different header segments",takeoff,commonTakeoff,parentReview,a:a.result,b:b.result};
        // Keep pages under the report budget, including non-ASCII marks.
        const cost=JSON.stringify(pair).replace(/[^\x00-\x7F]/g,"xxx").length+1;
        if (pairs.length===12 || (pairs.length>0 && pageChars+cost>12500)) { pageFull=true; continue; }
        pairs.push(pair);
        pageChars+=cost;
      }
    }
    ctx.report("Cold feed coverage", {...summary, pairs:total,nextOffset:pageFull ? offset+pairs.length:null});
    ctx.report("Adjacent cold supplies", pairs);
    ctx.report("Scope","A common takeoff identifies one traced parent tee. Separate local taps can share an upstream supply. Inspect unresolved ends, actual walls, individual shutoffs, product requirements, capacity and pressure before making changes.");
  }
});
