// Scoped to the in-editor review tab. Keep the canvas on the same row as its evidence.
export const guideStyles = `
.rg-root,.rg-entry{--rg-bg:hsl(var(--background,0 0% 100%));--rg-fg:hsl(var(--foreground,198 19% 13%));--rg-rule:hsl(var(--border,190 9% 87%));--rg-dim:hsl(var(--muted-foreground,207 11% 37%));--rg-quiet:hsl(var(--muted,195 14% 95%));--rg-key:hsl(var(--primary,66 84% 55%));background:var(--rg-bg);color:var(--rg-fg);font-size:14px;line-height:1.5;container-type:inline-size;min-width:0}
.rg-root{flex:1;min-height:0;display:flex;flex-direction:column;isolation:isolate}
.rg-root + [data-guide-return]{display:none}
.rg-entry{border-bottom:1px solid var(--rg-rule);padding:5px 12px}
.rg-root *,.rg-entry *{box-sizing:border-box}
.rg-root button,.rg-entry button{font:inherit;font-size:13px;font-weight:550;cursor:pointer;display:inline-flex;gap:6px;align-items:center;justify-content:center;color:inherit;background:transparent;border:1px solid transparent;border-radius:6px;min-height:30px;padding:4px 8px;white-space:normal;line-height:1.3}
.rg-entry button,.rg-root .rg-nav button{border-color:var(--rg-rule)}
.rg-root button:hover,.rg-entry button:hover{background:var(--rg-quiet)}
.rg-root button:focus-visible,.rg-entry button:focus-visible{outline:2px solid #287ace;outline-offset:-2px}
.rg-root button svg,.rg-entry button svg{width:16px;height:16px;flex-shrink:0}
.rg-root .rg-grow{flex:1}
.rg-header,.rg-key,.rg-tools,.rg-tabs,.rg-swipe,.rg-nav{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px 12px;border-bottom:1px solid var(--rg-rule)}
.rg-header{gap:14px;padding:9px 16px}
.rg-header strong{font-size:16px;letter-spacing:-.025em}
.rg-header span,.rg-key{font-size:12px;color:var(--rg-dim)}
.rg-root .rg-header .rg-badge{background:var(--rg-quiet);font-variant-numeric:tabular-nums;padding-inline:12px;border:1px solid var(--rg-rule)}
.rg-body{display:grid;grid-template-columns:196px minmax(0,1fr) clamp(300px,26%,378px);flex:1;min-height:0;grid-template-rows:minmax(0,1fr)}
.rg-stops{padding:20px 10px;overflow:auto;border-right:1px solid var(--rg-rule)}
.rg-root small{font-size:11px;letter-spacing:.09em;text-transform:uppercase;font-weight:700;color:var(--rg-dim)}
.rg-stops small{display:block;margin:0 9px 14px}
.rg-root .rg-stops button{width:100%;padding:11px 9px;justify-content:flex-start;text-align:left;margin-bottom:4px;gap:9px}
.rg-root .rg-stops button[aria-current]{background:color-mix(in srgb,var(--rg-key) 19%,var(--rg-bg));box-shadow:inset 3px 0 #a7bb16}
.rg-stops b{display:grid;place-items:center;border-radius:50%;width:22px;height:22px;flex:none;font-size:12px;background:var(--rg-quiet)}
.rg-stops button[aria-current] b{background:#1c2629;color:#fff}
.rg-root .rg-stops button:last-child{border-top:1px solid var(--rg-rule);border-radius:0;margin-top:12px;padding-block:17px}
.rg-center,.rg-view,.rg-aside{display:flex;flex-direction:column;min-width:0;min-height:0}
.rg-view{flex:1}
.rg-picker{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:6px;padding:6px 10px;background:var(--rg-quiet);border-bottom:1px solid var(--rg-rule)}
.rg-picker select{width:100%;min-width:0;text-overflow:ellipsis}
.rg-root .rg-picker button:disabled{opacity:.4;cursor:default}
.rg-tabs{background:var(--rg-quiet);padding:6px 10px 0;gap:3px;flex-wrap:nowrap;overflow-x:auto;flex:none}
.rg-root .rg-tabs button{white-space:nowrap;flex:none}
.rg-root .rg-tabs button{border-radius:5px 5px 0 0;font-size:12px;padding:6px 11px;color:var(--rg-dim)}
.rg-root .rg-tabs button[aria-pressed=true]{background:var(--rg-bg);color:var(--rg-fg);box-shadow:0 1px var(--rg-bg)}
.rg-switch{display:flex;background:var(--rg-quiet);border-radius:7px;padding:2px}
.rg-root .rg-switch button[aria-pressed=true]{background:var(--rg-bg);box-shadow:0 1px 3px #13202a30}
.rg-root .rg-tools button{font-size:12px;gap:4px;min-height:26px;padding:4px 7px}
.rg-swipe{font-size:12px}.rg-swipe input{flex:1;accent-color:#607400}
.rg-canvas{position:relative;flex:1;min-height:0;overflow:hidden;touch-action:none;cursor:grab;background:var(--rg-quiet)}
.rg-canvas:active{cursor:grabbing}
.rg-sheet{background:white;box-shadow:0 1px 5px #161e2426;pointer-events:none}
.rg-sheet img[hidden]{display:none}
.rg-sheet img,.rg-sheet svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.rg-line{position:absolute;top:0;bottom:0;width:2px;background:#25353b;pointer-events:none;box-shadow:0 0 0 1px white}
.rg-key{border:0;border-top:1px solid var(--rg-rule);min-height:42px;padding-block:5px;gap:3px}
.rg-key span{margin-right:auto}
.rg-root .rg-key button{font-size:12px;padding:4px 6px;border:1px solid var(--rg-rule)}
.rg-key i{width:13px;height:4px;border-radius:3px}
.rg-key button[aria-pressed=false]{text-decoration:line-through;opacity:.7}
.rg-aside{border-left:1px solid var(--rg-rule)}
.rg-scroll{padding:22px;overflow:auto;flex:1;min-height:0;overflow-wrap:anywhere}
.rg-scroll h2{font-size:22px;line-height:1.22;letter-spacing:-.035em;margin:10px 0 14px;font-weight:700}
.rg-scroll h3{font-size:14px;margin:20px 0 5px;font-weight:680}
.rg-scroll p{margin:0 0 12px;color:var(--rg-dim);line-height:1.55}
.rg-scope{margin:0 0 16px;font-size:13px;font-weight:600;border-left:3px solid #94a50f;padding:6px 10px;background:color-mix(in srgb,var(--rg-key) 10%,var(--rg-bg))}
.rg-question{border-left:3px solid #d7a128;background:color-mix(in srgb,#deb554 11%,var(--rg-bg));margin:20px 0;padding:12px 14px;font-size:13px}
.rg-question h3{margin:0 0 4px;font-size:13px}
.rg-scroll details{border-top:1px solid var(--rg-rule);padding-top:12px;margin-top:18px;font-size:13px}
.rg-scroll summary{cursor:pointer;font-weight:600;margin-bottom:10px}
.rg-nav{border:0;border-top:1px solid var(--rg-rule);padding:14px}
.rg-root .rg-nav button{min-height:38px}
.rg-root .rg-nav .rg-next{flex:1;color:hsl(var(--primary-foreground,81 56% 8%));background:var(--rg-key);font-weight:650}
.rg-root .rg-nav .rg-next:has(span){min-width:0}
.rg-root .rg-nav .rg-next span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.rg-root .rg-nav .rg-next:hover{filter:brightness(.96)}
@media (max-width:740px),(max-height:540px){
.rg-root{position:fixed;inset:0;z-index:50}
}
@container (max-width:1050px){
.rg-body{grid-template-columns:minmax(0,1fr) 304px;grid-template-rows:auto minmax(0,1fr)}
.rg-stops{grid-column:1/-1;display:flex;border-bottom:1px solid var(--rg-rule);padding:4px 6px;gap:4px}
.rg-stops small{display:none}
.rg-root .rg-stops button,.rg-root .rg-stops button:last-child{width:auto;margin:0;white-space:nowrap;border:0;padding:6px 8px}
.rg-scroll{padding:15px}
}
@container (max-width:740px){
.rg-body{display:flex;flex-direction:column}
.rg-center{height:47%;flex:none}
.rg-aside{flex:1;border-left:0;border-top:1px solid var(--rg-rule)}
.rg-header{gap:4px;padding:5px 8px}.rg-header strong{font-size:14px;flex:1}.rg-header span{display:none}
.rg-root .rg-header .rg-badge{font-size:12px;padding:3px 5px}
.rg-tabs,.rg-tools,.rg-key,.rg-stops{flex-wrap:nowrap;overflow:auto;flex:none;gap:2px;padding:3px 6px}
.rg-root .rg-tools button,.rg-root .rg-tabs button,.rg-root .rg-key button,.rg-key span{white-space:nowrap;flex:none;font-size:11px}
.rg-root .rg-key{min-height:32px}
.rg-root .rg-tools button{padding-inline:5px}
.rg-tools button span{display:none}
.rg-nav{padding:7px 12px}.rg-scroll h2{font-size:19px;margin:4px 0 8px}
}
`
