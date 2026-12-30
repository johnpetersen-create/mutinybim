// SPDX-License-Identifier: Apache-2.0
// Mounted only inside the report portal, including the rules that isolate it for print.
export const reportStyles = `
.ep-report[data-slot] {
  inset:0; width:100%; height:100dvh; max-width:none; max-height:none; translate:none; transform:none;
  padding:0; border:0; border-radius:0; display:block; background:var(--mutiny-field); z-index:150;
  font-size:16px; line-height:1.4; font-variant-numeric:tabular-nums; overscroll-behavior:contain;
}
.ep-report svg { width:1.25em; height:1.25em; flex-shrink:0; stroke-width:1.65 }
.ep-report > button { top:14px; right:18px; width:32px; height:32px; font-size:18px }
.ep-header,.ep-actions,.ep-heading,.ep-chart-heading,.ep-legend,.ep-legend span,.ep-finding,.ep-metrics span {
  display:flex; align-items:center; gap:12px;
}
.ep-header { min-height:60px; background:var(--mutiny-field); padding:10px 76px 10px 2.4vw; border-bottom:1px solid var(--mutiny-border) }
.ep-header strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.ep-header > span { flex:none; margin-left:8px; padding-left:20px; border-left:1px solid var(--mutiny-control-border); color:var(--mutiny-muted) }
.ep-actions { margin-left:auto; border-right:1px solid var(--mutiny-control-border); padding-right:24px }
.ep-actions button { height:36px; gap:9px; font-size:15px; padding-inline:18px }
.ep-actions button:first-of-type:not(:hover) { background:var(--mutiny-field) }
.ep-actions button:last-child { font-weight:650 }
.ep-page { max-width:1480px; margin:auto; padding:clamp(24px,4vh,52px) 3vw; display:grid; gap:clamp(16px,2.5vh,28px); grid-template-columns:minmax(0,1fr) }
.ep-heading,.ep-chart-heading { justify-content:space-between }
.ep-heading { padding:0 6px 5px }
.ep-heading h2 { font:inherit; font-size:clamp(32px,3.8vw,56px); font-weight:800; letter-spacing:-.045em; line-height:1.15 }
.ep-heading p { font-size:clamp(16px,1.45vw,21px); margin-top:5px }
.ep-heading select { width:clamp(240px,25vw,360px); height:46px; font-size:17px; padding-left:14px }
.ep-print-title,.ep-print-months { display:none }
.ep-page [data-slot=card] { background:var(--mutiny-field); box-shadow:none; min-width:0; border-color:color-mix(in srgb,var(--mutiny-control-border) 32%,var(--mutiny-border)) }
.ep-page .ep-metrics { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:0; padding:clamp(15px,2vh,22px) 0 }
.ep-metrics > div { min-width:0; padding:0 2vw }
.ep-metrics > div + div { border-left:1px solid var(--mutiny-border) }
.ep-metrics span { font-size:clamp(14px,1.2vw,18px); color:var(--mutiny-muted); font-weight:500 }
.ep-metrics svg { color:var(--mutiny-text); width:1.5em; height:1.5em }
.ep-metrics strong { display:block; font-size:clamp(25px,2.65vw,40px); font-weight:780; letter-spacing:-.035em; line-height:1.2; margin:7px 0 0 .25em; overflow-wrap:anywhere }
.ep-metrics small,.ep-metrics strong.ep-missing { font-size:clamp(15px,1.5vw,23px); font-weight:600; letter-spacing:-.02em }
.ep-charts { display:grid; grid-template-columns:minmax(0,1.76fr) minmax(300px,1fr); gap:16px; min-height:clamp(342px,42vh,460px) }
.ep-charts h3 { font-size:clamp(18px,1.7vw,26px); font-weight:750; letter-spacing:-.025em }
.ep-charts [data-slot=card] { padding:clamp(16px,1.6vw,26px); gap:16px }
.ep-legend { gap:20px; font-size:clamp(13px,1.1vw,16px); color:var(--mutiny-muted) }
.ep-legend span { gap:8px }
.ep-legend i { width:1em; height:1em; border-radius:calc(var(--mutiny-radius)*.5) }
.ep-electric { background:var(--mutiny-text) }
.ep-gas { background:var(--mutiny-accent) }
.ep-plot { position:relative; display:flex; flex:1; gap:10px; font-size:clamp(12px,1vw,15px); color:var(--mutiny-muted); margin:16px 0 26px; min-height:220px }
.ep-axis { writing-mode:vertical-rl; transform:rotate(180deg); text-align:center }
.ep-ticks { display:flex; flex-direction:column; justify-content:space-between; align-items:flex-end; line-height:0 }
.ep-bars { position:relative; flex:1; display:flex; border-left:1px solid var(--mutiny-border); border-bottom:1px solid var(--mutiny-border) }
.ep-bars i { position:absolute; width:100%; border-bottom:1px dashed var(--mutiny-control-border); opacity:.45 }
.ep-bars button { display:flex; position:relative; flex:1; min-width:0; flex-direction:column; justify-content:flex-end; gap:0; padding:0; border:none; height:auto; border-radius:0; font:inherit; color:inherit }
.ep-bars button > span { width:74%; flex:none }
.ep-bars .ep-month { position:absolute; top:calc(100% + 7px); width:100% }
.ep-tooltip { position:absolute; top:-15px; right:0; max-width:100%; padding:8px 14px; border-radius:var(--mutiny-radius); background:var(--mutiny-text); color:var(--mutiny-surface); pointer-events:none }
.ep-uses > div { display:grid; grid-template-columns:auto 1fr auto; align-items:center; gap:14px; font-weight:550; font-size:clamp(14px,1.15vw,18px); flex:1 }
.ep-uses > div > span { min-width:5ch; text-align:right }
.ep-uses [data-slot=progress] { margin-top:5px; height:9px }
.ep-uses [data-slot=progress-indicator] { background:var(--mutiny-accent); border-radius:inherit }
.ep-uses p { color:var(--mutiny-muted); font-size:14px }
.ep-finding { border-radius:calc(var(--mutiny-radius)*1.5); background:var(--mutiny-accent-subtle); padding:12px 22px; gap:20px; font-size:clamp(15px,1.3vw,20px); font-weight:500 }
.ep-page .ep-basis { padding:0; gap:0 }
.ep-basis button { font-size:clamp(15px,1.3vw,20px); font-weight:700; padding:12px 20px; height:auto; justify-content:space-between }
.ep-basis > div { padding:4px 20px 18px; font-size:15px; color:var(--mutiny-muted); overflow-wrap:anywhere }
.ep-basis p + p { margin-top:8px }
@media screen {
  .ep-collapsed { display:none }
}
@media screen and (min-width:1001px) and (max-height:960px) {
  .ep-page { padding-block:24px; gap:17px }
  .ep-charts [data-slot=card] { gap:12px }
}
@media screen and (max-width:1000px) {
  .ep-charts { grid-template-columns:minmax(0,1fr) }
  .ep-uses { min-height:270px }
  .ep-header > span { display:none }
}
@media screen and (max-width:760px) {
  .ep-header { flex-wrap:wrap; padding:14px 4vw; gap:10px }
  .ep-header strong { max-width:calc(100% - 85px) }
  .ep-actions { margin:6px 0 0; border:none; padding:0; width:100%; gap:8px }
  .ep-actions button { font-size:13px; flex:1; gap:6px; padding-inline:6px }
  .ep-heading { flex-direction:column; align-items:start; padding:0 }
  .ep-heading select { width:100%; font-size:16px; height:40px }
  .ep-page { padding:20px 4vw }
  .ep-page .ep-metrics { grid-template-columns:repeat(2,minmax(0,1fr)); row-gap:20px }
  .ep-metrics > div { padding-inline:3vw }
  .ep-metrics > div:nth-child(odd) { border:none }
  .ep-metrics span { gap:6px; font-size:13px }
  .ep-metrics strong { font-size:clamp(19px,5.4vw,26px); margin-left:0 }
  .ep-metrics small { font-size:13px }
  .ep-chart-heading { flex-wrap:wrap; gap:6px }
  .ep-plot { margin:10px 0 21px; min-height:175px; font-size:clamp(9px,2.55vw,12px); gap:4px }
  .ep-plot .ep-month { letter-spacing:-.04em }
  .ep-tooltip { font-size:12px }
  .ep-finding { padding:12px; gap:10px }
}
@media print {
  @page { margin:10mm }
  html:has(.ep-report),body:has(.ep-report) { color-scheme:light !important; background:white !important }
  body:has(.ep-report) *:not(:has(.ep-report),.ep-report,.ep-report *) { display:none !important }
  :has(.ep-report) { display:block !important; position:static !important; overflow:visible !important; height:auto !important; width:auto !important; transform:none !important }
  :has(.ep-report) { background:white !important }
  .ep-report[data-slot] {
    --mutiny-field:white; --mutiny-surface:white; --mutiny-text:black; --mutiny-muted:black; --mutiny-accent:white;
    --mutiny-border:gray; --mutiny-control-border:gray; --mutiny-accent-subtle:white;
    position:static; height:auto; overflow:visible; font-size:12px; print-color-adjust:exact;
  }
  .ep-report > button,.ep-actions,.ep-heading select,.ep-tooltip,.ep-page [role=alert] { display:none }
  .ep-header { min-height:auto; padding:8px 0 }
  .ep-page { padding:12px 0; gap:10px }
  .ep-heading h2 { font-size:30px }
  .ep-heading p,.ep-charts h3 { font-size:15px }
  .ep-print-months { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:22px }
  .ep-print-months table { width:100%; font-size:11px; text-align:right }
  .ep-print-months th,.ep-print-months td { padding:3px; border-bottom:1px solid var(--mutiny-border) }
  .ep-print-months th:first-child { text-align:left }
  .ep-print-title { display:block; max-width:45%; overflow-wrap:anywhere; font-size:14px }
  .ep-page .ep-metrics { padding:12px 0 }
  .ep-metrics > div { padding:0 10px }
  .ep-metrics strong { font-size:18px; margin-left:0 }
  .ep-metrics span,.ep-metrics small,.ep-metrics strong.ep-missing { font-size:11px }
  .ep-charts { grid-template-columns:minmax(0,1.7fr) minmax(0,1fr); min-height:236px; gap:10px }
  .ep-charts [data-slot=card] { padding:12px; gap:10px }
  .ep-chart-heading { flex-wrap:wrap; gap:6px }
  .ep-legend,.ep-uses > div,.ep-uses p { font-size:11px }
  .ep-plot { gap:5px; font-size:10px; min-height:146px; margin:12px 0 21px }
  .ep-gas { background:repeating-linear-gradient(45deg,black 0 1px,white 1px 4px); outline:1px solid black }
  .ep-uses [data-slot=progress-indicator] { background:black }
  .ep-finding,.ep-basis button { padding:10px 14px; font-size:14px }
  .ep-basis button svg { display:none }
  .ep-basis > div { display:block; font-size:11px; padding:0 14px 10px }
  .ep-basis p + p { margin-top:4px }
  .ep-page > * { break-inside:avoid }
}
`
