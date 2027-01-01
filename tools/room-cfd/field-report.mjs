// SPDX-License-Identifier: Apache-2.0
// Trusted host only. The operator supplies the released, revision-bound
// projection, never a raw binding, solver path or customer model.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, Card, Field, Input, Label, NativeSelect, themeStyleSheet } from "@permitzip/bim-ui";
import { fieldLabel } from "./field-plane.mjs";
import { projectRoomField as projection } from "../../packages/bim-pack-thermal/src/room-field.ts";

const style = `
*{box-sizing:border-box}
body{margin:auto;max-width:1220px;padding:clamp(12px,3vw,34px);background:var(--mutiny-surface);color:var(--mutiny-text);font:14px/1.45 var(--mutiny-font-body);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
h1,h2,p{margin:0}h1{font:var(--mutiny-heading-weight) 26px var(--mutiny-font-heading)}
h2{font-size:16px}small,label,footer,.detail{color:var(--mutiny-muted);font-size:13px}
header,.row{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
header{justify-content:space-between;margin-bottom:18px}
main{display:grid;grid-template-columns:minmax(0,1fr) minmax(250px,28%);gap:16px}
[data-slot=card]{padding:16px;border:1px solid var(--mutiny-border);border-radius:calc(2 * var(--mutiny-radius));background:var(--mutiny-panel);min-width:0}
[data-slot=field]{display:grid;gap:4px;flex:1;min-width:125px}
button,select,input{font:inherit;min-width:0;min-height:38px}
button,select{padding:5px 10px;border-radius:var(--mutiny-radius);border:1px solid var(--mutiny-control-border);background:var(--mutiny-field);color:var(--mutiny-text)}
button{cursor:pointer}button[data-variant=default]{background:var(--mutiny-accent);color:var(--mutiny-accent-foreground);font-weight:600}
button:disabled{opacity:.6;cursor:auto}input{flex:1;accent-color:var(--mutiny-selection);margin:0}
hr{border:0;border-top:1px solid var(--mutiny-border);margin:16px 0}
output{display:block}#time{font-weight:600}#stage{width:100%;cursor:crosshair;display:block}
#legend{display:block;width:100%;height:10px;border-radius:var(--mutiny-radius);margin:6px 0}
.split{justify-content:space-between}#reading{font-size:19px;font-weight:600;margin:10px 0 6px}
#ports{display:grid;gap:9px;margin-top:12px}
#ports button{text-align:left;white-space:normal;overflow-wrap:anywhere}
footer{margin-top:16px}#plane,#quantity,#probe{width:100%}
@media(max-width:780px){main{grid-template-columns:minmax(0,1fr)}[data-slot=card]{padding:10px}}
`;

function controls(data) {
  const {modelId,spaceId,caseId,revision,frames,widths,occupied=[]} = data;
  const select = (id,title,options,value) => h(Field,null,h(Label,{htmlFor:id},title),
    h(NativeSelect,{id,defaultValue:value},options.map(([v,text]) => h("option",{value:v,key:v},text))));
  const range = (id,min,max,value) => h(Input,{id,type:"range",min,max,defaultValue:value});
  const row = (...children) => h("div",{className:"row"},...children);
  const split = (...children) => h("div",{className:"row split"},...children);
  const out = id => h("output",{id,"aria-live":"off"});
  const first = frames[0].endS, last = frames.at(-1).endS;

  return renderToStaticMarkup(h("div",null,
    h("header",null,h("div",null,h("small",null,"MUTINYBIM  /  ROOM STUDY"),h("h1",null,"Airflow and temperature")),
      h("div",null,h("strong",null,modelId,"  /  ",spaceId),h("p",null,"Case ",caseId," · Revision ",revision))),
    h("main",null,
      h(Card,null,
        row(select("plane","Section",[[1,"XZ · Front"],[0,"YZ · Side"],[2,"XY · Plan"]],1),
          select("quantity","Color",[[0,"Air temperature"],[1,"Air speed"]],0),
          h(Field,null,h(Label,{htmlFor:"slice"},out("offset")),range("slice",0,widths[1].length-1,0))),
        h("canvas",{id:"stage",tabIndex:0,"aria-label":"Room section. Click or use arrow keys to inspect a cell."}),
        split(out("low"),out("legendTitle"),out("high")),h("canvas",{id:"legend",width:256,height:1}),
        h("hr"),split(h(Label,{htmlFor:"frame"},"Solved frames"),out("time")),
        row(h(Button,{id:"play"},"Play"),range("frame",0,frames.length-1,0),
          h(NativeSelect,{id:"rate","aria-label":"Playback speed",defaultValue:1},
            [0.25,1,4,10].map(v => h("option",{value:v,key:v},v+"×")))),
        split(h("small",null,fieldLabel(first)+" s"),h("small",null,frames.length+" saved · "+widths.map(a => a.length).join(" × ")+" cells"),h("small",null,fieldLabel(last)+" s"))),
      h(Card,null,
        h("h2",null,"Cell inspector"),h("p",{className:"detail"},"Click or use arrow keys in the section. White dots mark occupied points in this layer."),
        select("probe","Location",[["","Section cell"],...occupied.map((p,i) => [i,p.id])],""),
        out("reading"),out("vector"),out("location"),
        h("hr"),h("h2",null,"Boundary conditions"),out("outdoor"),
        h("p",{className:"detail",id:"portHint"},"Select a port to cut through its center."),
        h("div",{id:"ports"},...Array.from({length:Math.max(...frames.map(f => f.terminals?.length ?? 0))},
          (_,i) => h(Button,{key:i,variant:"outline",hidden:true}))))),
    h("footer",null,"Review copy at the recorded revision. Check source freshness before use. ",
      "Colors interpolate between cell centers on a fixed scale. Readings use the selected cell. Playback blends solved fields in time. ",
      "Arrows follow in-plane velocity only. Speed includes all three components. Boundary values apply to the interval ending at the indicated solved frame.")));
}

export function renderFieldReport(input) {
  const data = projection(input);
  const source = name => readFileSync(new URL(name,import.meta.url),"utf8").replaceAll("\r\n","\n");
  const module = source("field-plane.mjs")+"\n"+source("field-player.mjs")+"\nplayFields(fieldMesh, fieldLabel);";
  const css = themeStyleSheet()+style;
  const allow = text => "'sha384-"+createHash("sha384").update(text).digest("base64")+"'";
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; script-src "+allow(module)+"; style-src "+allow(css);
  const json = JSON.stringify(data).replaceAll("<","\\u003c");
  return `<!doctype html><html lang="en" data-mutiny-scheme="system"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MutinyBIM · Airflow and temperature</title><style>${css}</style></head>
<body>${controls(data)}<script type="application/json" id="fields">${json}</script>
<script type="module">${module}</script></body></html>`;
}
