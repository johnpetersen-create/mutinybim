// SPDX-License-Identifier: Apache-2.0
// Inlined together with field-plane.mjs by renderFieldReport. This page
// contains only a static copy of the fields released by the operator.
function playFields(makeMesh, format) {
  const el = id => document.getElementById(id);
  const write = (id,text) => { el(id).textContent = text; };
  const data = JSON.parse(el("fields").textContent);
  const mesh = makeMesh(data);
  const {times,span,centres} = mesh;
  const {frames,occupied=[]} = data;
  const stage = el("stage"), ctx = stage.getContext("2d");
  const plane = el("plane"), slice = el("slice"), probe = el("probe");
  const frame = el("frame"), play = el("play");
  const buttons = [...el("ports").children];
  const legend = el("legend").getContext("2d",{willReadFrequently:true});
  const scale = [Infinity,-Infinity,0];
  for (const f of frames) {
    for (let i=0;i<f.temperaturesK.length;i++) {
      const c = f.temperaturesK[i]-273.15;
      scale[0] = Math.min(scale[0],c);
      scale[1] = Math.max(scale[1],c);
      scale[2] = Math.max(scale[2],Math.hypot(...f.velocitiesMps[i]));
    }
  }
  let time = times[0], field = mesh.at(time), position = span.map(x => x/2);
  let section, plot, steps, dots, min, max, palette, lastBoundary;
  let animation, lastTick;
  const axis = d => "XYZ"[d];
  const speedMode = () => el("quantity").value==="1";
  const token = name => getComputedStyle(document.documentElement).getPropertyValue("--mutiny-"+name).trim();

  function colors() {
    const speed = speedMode();
    min = speed ? 0 : scale[0];
    max = speed ? scale[2] : scale[1];
    const gradient = legend.createLinearGradient(0,0,256,0);
    const names = speed ? ["paper","viewer-axis-z"] : ["viewer-axis-z","paper","viewer-axis-x"];
    names.forEach((name,i) => gradient.addColorStop(i/(names.length-1),token(name)));
    legend.fillStyle = gradient;
    legend.fillRect(0,0,256,1);
    palette = legend.getImageData(0,0,256,1).data;
    if (min===max) {
      legend.fillStyle = token("paper");
      legend.fillRect(0,0,256,1);
    }
    write("low",format(min));
    write("high",format(max));
    write("legendTitle",speed ? "Speed · m/s" : "Air temperature · °C");
    ctx.font = "12px "+token("font-body");
    ctx.fillStyle = token("text");
    ctx.lineJoin = "round";
    ctx.textAlign = "center";
    ctx.strokeStyle = token("paper-text");
  }

  // Precompute the physical cell lookup per raster column and row, including
  // grading at the wall. Keep work bounded when the display is very large.
  function geometry() {
    const {w,h,u,v} = section;
    const width = Math.max(220,Math.floor(stage.getBoundingClientRect().width));
    const ratio = Math.min(2,window.devicePixelRatio || 1);
    const ppm = Math.min((width-40)/w,445/h);
    const left = (width-w*ppm)/2, top = 28;
    stage.width = Math.round(width*ratio);
    stage.height = Math.round((h*ppm+66)*ratio);
    ctx.scale(ratio,ratio);
    colors();
    plot = {
      x:m => left+m*ppm, y:m => top+(h-m)*ppm, left,top,ppm,width,height:h*ppm+66,
    };
    const clip = new Path2D();
    for (const ring of section.outlines()) {
      clip.moveTo(plot.x(ring[0][0]),plot.y(ring[0][1]));
      for (const [x,y] of ring.slice(1)) clip.lineTo(plot.x(x),plot.y(y));
      clip.closePath();
    }
    plot.clip = clip;
    const surface = document.createElement("canvas");
    const nx = surface.width = Math.max(1,Math.min(384,Math.ceil(w*ppm)));
    const ny = surface.height = Math.max(1,Math.min(240,Math.ceil(h*ppm)));
    const buffer = surface.getContext("2d");
    const image = buffer.createImageData(nx,ny);
    const xs = Array.from({length:nx},(_,i) => section.across(w*(i+0.5)/nx));
    const ys = Array.from({length:ny},(_,i) => section.up(h*(1-(i+0.5)/ny)));
    // Clip a diagonal only when the section moves. Cache the compact
    // sample offsets so animation cost stays independent of wall count.
    const offsets = data.footprintM && new Int32Array(nx*ny);
    if (offsets) {
      let k = 0;
      for (const y of ys) for (const x of xs) {
        const i = section.bilinear(x,y,n=>n);
        offsets[k++] = Number.isFinite(i) ? i : -1;
      }
    }
    steps = {xs,ys,surface,buffer,image,offsets};
    ctx.clearRect(0,0,width,plot.height);
    ctx.fillText(axis(u)+" · "+format(data.originM[u])+" to "+format(data.originM[u]+w)+" m",width/2,plot.height-10);
    ctx.fillText(axis(v)+" · "+format(data.originM[v])+" to "+format(data.originM[v]+h)+" m ↑",width/2,14);
  }

  function drawField() {
    const {xs,ys,surface,buffer,image,offsets} = steps;
    // A cell can contribute to thousands of raster samples. Evaluate its
    // scalar once per draw, even for a very coarse grid.
    const scalar = speedMode() ? field.speed : field.celsius;
    const values = steps.values ??= new Float64Array(field.frame.temperaturesK.length);
    values.fill(NaN);
    const sample = i => Number.isNaN(values[i]) ? (values[i] = scalar(i)) : values[i];
    let k = 0;
    for (const y of ys) for (const x of xs) {
      const i = offsets?.[k/4];
      const value = i===undefined ? section.bilinear(x,y,sample) : i<0 ? NaN : sample(i);
      if (!Number.isFinite(value)) { image.data[k+3]=0; k+=4; continue; }
      const t = max===min ? (speedMode() ? 0 : 0.5) : (value-min)/(max-min);
      const p = 4*Math.round(255*Math.max(0,Math.min(1,t)));
      image.data[k++] = palette[p];
      image.data[k++] = palette[p+1];
      image.data[k++] = palette[p+2];
      image.data[k++] = 255;
    }
    buffer.putImageData(image,0,0);
    // Include the previous terminal strokes and probe halos beyond the wall.
    const w = section.w*plot.ppm, h = section.h*plot.ppm;
    ctx.clearRect(plot.left-9,plot.top-9,w+18,h+18);
    ctx.imageSmoothingEnabled = !data.activeCells;
    ctx.save();
    ctx.clip(plot.clip);
    ctx.drawImage(surface,plot.left,plot.top,w,h);
    ctx.restore();
  }

  function reseed() {
    const {w,h} = section;
    const n = Math.max(40,Math.min(460,Math.round(w*h*plot.ppm**2/620)));
    dots = Array.from({length:n},(_,i) => [w*((i*0.754877666+0.5)%1),h*((i*0.569840296+0.5)%1),(i%17)*0.11]);
  }

  function drawDots(dt) {
    const start = mesh.at(time-dt<times[0] ? times[0] : time-dt);
    const mid = mesh.at(time-dt/2<times[0] ? times[0] : time-dt/2);
    const {x,y,ppm} = plot;
    ctx.save();
    ctx.clip(plot.clip);
    ctx.beginPath();
    for (const dot of dots) {
      let [a,b,age] = dot;
      if (dt && !data.activeCells) {
        const next = age<2 && section.advance(start,mid,a,b,dt);
        if (next) [a,b] = next;
        else { a = Math.random()*section.w; b = Math.random()*section.h; age = 0; }
        dot[0] = a; dot[1] = b; dot[2] = age+dt;
      }
      // A short projected velocity arrow at the current marker, never a
      // claim that air stays in this plane between two solved instants.
      const i = section.across(a), j = section.up(b);
      const component = d => section.bilinear(i,j,k => field.velocity(k,d));
      const du = component(section.u), dv = -component(section.v);
      const mag = Math.hypot(du,dv);
      if (!Number.isFinite(mag) || mag<1e-6) continue;
      const l = Math.min(16,4+mag*ppm*0.4);
      const dx = du/mag, dy = dv/mag;
      const px = x(a), py = y(b);
      ctx.moveTo(px-l*dx,py-l*dy);
      ctx.lineTo(px,py);
      ctx.lineTo(px-2.5*dx-2*dy,py-2.5*dy+2*dx);
      ctx.moveTo(px,py);
      ctx.lineTo(px-2.5*dx+2*dy,py-2.5*dy-2*dx);
    }
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }

  function drawPorts() {
    const {x,y} = plot;
    ctx.lineWidth = 1.5;
    ctx.stroke(plot.clip);
    const {terminals=[],outdoorFlowKgS:oa} = field.frame;
    if (lastBoundary!==field.frame) {
      write("outdoor",oa===undefined ? "" : "Outdoor air · "+format(oa)+" kg/s");
      write("portHint",terminals.length ? "Select a port to cut through its center." : "No terminal data for this frame.");
      buttons.forEach((button,i) => {
        const port = terminals[i];
        button.hidden = !port;
        if (!port) return;
        const {id,kind,patch,openingId,band,fraction,flowM3s,temperatureK} = port;
        const sense = flowM3s===0 ? "idle" : kind==="supply" ? "in" : "out";
        const caption = openingId ? [openingId,band,sense].filter(Boolean).join(" · ") : id+" · "+kind;
        const location = port.wallM ? "wall opening" : patch;
        button.textContent = caption+" · "+location+" · "+format(flowM3s*1000)+" L/s"+
          (temperatureK===undefined || !flowM3s ? "" : " · "+format(temperatureK-273.15)+" °C")+
          (fraction===undefined ? "" : " · "+format(fraction*100)+"% open");
        button.onclick = () => {
          const d = "xyz".indexOf(patch[0]);
          if (port.wallM) {
            const [a,b] = port.wallM;
            position = [(a[0]+b[0])/2,(a[1]+b[1])/2,(port.fromM[1]+port.toM[1])/2];
            plane.value = 2;
          } else {
            position = port.fromM.map((m,j) => (m+port.toM[j])/2);
            position.splice(d,0,patch.endsWith("Max") ? centres[d].at(-1) : centres[d][0]);
            plane.value = d===1 ? 0 : 1;
          }
          probe.value = "";
          cut();
        };
      });
      lastBoundary = field.frame;
    }
    for (const port of terminals) {
      const ends = section.intersection(port);
      if (!ends) continue;
      const [[ax,ay],[bx,by]] = ends;
      ctx.beginPath();
      ctx.moveTo(x(ax),y(ay)); ctx.lineTo(x(bx),y(by));
      ctx.lineWidth = 7; ctx.stroke();
      ctx.save();
      ctx.strokeStyle = token(port.flowM3s===0 ? "paper-muted" : port.kind==="supply" ? "accent" : "paper");
      ctx.lineWidth = 4; ctx.stroke();
      ctx.restore();
    }
  }

  function inspect() {
    const {u,v} = section;
    const i = mesh.index(position);
    const coordinates = mesh.absolute(position).map(format).join(", ");
    write("location","XYZ · "+coordinates+" m");
    if (i<0) {
      write("vector","");
      write("reading","Outside the solved air volume");
      return;
    }
    write("vector","U · "+[0,1,2].map(d => format(field.velocity(i,d))).join(", ")+" m/s");
    write("reading",field.celsius(i).toFixed(2)+" °C · "+format(field.speed(i))+" m/s");
    const x = plot.x(position[u]), y = plot.y(position[v]);
    ctx.save();
    // Project points only within the selected cell layer.
    ctx.lineWidth = 1;
    for (const p of occupied) {
      const a = mesh.local(p.positionM);
      if (mesh.cell(+plane.value,a[+plane.value])!==+slice.value) continue;
      ctx.beginPath();
      ctx.arc(plot.x(a[u]),plot.y(a[v]),3.5,0,2*Math.PI);
      ctx.fillStyle = token("paper"); ctx.fill(); ctx.stroke();
    }
    ctx.beginPath(); ctx.arc(x,y,6,0,2*Math.PI);
    ctx.lineWidth = 5; ctx.stroke();
    ctx.strokeStyle = token("accent"); ctx.lineWidth = 2; ctx.stroke();
    ctx.restore();
  }

  function draw(dt=0) {
    field = mesh.at(time);
    frame.value = field.a===field.b ? field.a : field.a+(time-times[field.a])/(times[field.b]-times[field.a]);
    const caption = field.a===field.b ? "Solved" : "Interpolated · "+format(times[field.a])+"–"+format(times[field.b])+" s";
    write("time",caption+" · "+time.toFixed(2)+" s");
    drawField();
    drawDots(dt);
    drawPorts();
    inspect();
  }
  function cut() {
    const d = +plane.value;
    slice.max = centres[d].length-1;
    slice.value = mesh.cell(d,position[d]);
    section = mesh.section(d,+slice.value,data.footprintM ? position[d] : undefined);
    write("offset",axis(d)+" = "+format(section.sliceM+data.originM[d])+" m");
    geometry(); reseed(); draw();
  }
  function pause() {
    cancelAnimationFrame(animation);
    animation = undefined;
    play.textContent = "Play";
  }
  function tick(now) {
    const previous = time;
    const next = times[field.a+1] ?? times.at(-1);
    const elapsed = Math.max(0,Math.min(0.1,(now-lastTick)/1000));
    time = Math.min(next,time+elapsed*Number(el("rate").value));
    lastTick = now;
    draw(time-previous);
    if (time===times.at(-1)) pause();
    else animation = requestAnimationFrame(tick);
  }
  play.onclick = () => {
    if (animation!==undefined) return pause();
    if (time===times.at(-1)) { time = times[0]; reseed(); draw(); }
    lastTick = performance.now();
    play.textContent = "Pause";
    animation = requestAnimationFrame(tick);
  };
  function seek(i) {
    pause();
    time = times[Math.max(0,Math.min(times.length-1,i))];
    reseed(); draw();
  }
  frame.step = "any";
  frame.oninput = () => seek(Math.round(+frame.value));
  frame.onkeydown = event => {
    const step = {ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[event.key];
    if (step) { event.preventDefault(); seek(step<0 ? field.b-1 : field.a+1); }
  };
  slice.oninput = () => { probe.value = ""; position[+plane.value] = centres[+plane.value][+slice.value]; cut(); };
  plane.onchange = cut;
  el("quantity").onchange = () => { colors(); draw(); };
  probe.onchange = () => {
    if (probe.value!=="") position = mesh.local(occupied[+probe.value].positionM);
    cut();
  };
  stage.onclick = e => {
    const r = stage.getBoundingClientRect();
    const x = (e.clientX-r.left-plot.left)/plot.ppm;
    const y = section.h-(e.clientY-r.top-plot.top)/plot.ppm;
    if (x>=0 && y>=0 && x<section.w && y<section.h) {
      probe.value = ""; position = section.point(x,y); draw();
    }
  };
  stage.onkeydown = event => {
    const move = {ArrowLeft:[section.u,-1],ArrowRight:[section.u,1],ArrowUp:[section.v,1],ArrowDown:[section.v,-1]}[event.key];
    if (!move) return;
    event.preventDefault();
    const [axis,step] = move;
    const i = mesh.cell(axis,position[axis]);
    const value = centres[axis][i+step];
    if (value!==undefined) {
      probe.value = ""; position[axis] = value; draw();
    }
  };
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change",cut);
  window.addEventListener("resize",cut);
  document.addEventListener("visibilitychange",() => { if (document.hidden) pause(); });
  cut();
}
