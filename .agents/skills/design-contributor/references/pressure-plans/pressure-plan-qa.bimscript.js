// Pressure plan QA • report-only BIMScript. Run as a preview on a named branch.
import { defineScript, branches, documents, parts } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {"all":true},
  parameters: {
    expectedBranch: {type:"text", label:"Required hosted branch ID", default:"", maxLength:120},
    plan: {type:"text", label:"Required floor plan ID or exact name", default:"", maxLength:200},
    referenceSheet: {type:"text", label:"Control sheet number or ID", default:"", maxLength:120},
    equipmentTypes: {type:"text", label:"Fixture-category equipment type IDs, comma separated", default:"", maxLength:400},
    heaterIds: {type:"text", label:"Optional heater IDs for this plan, comma separated", default:"", maxLength:400},
    supportRules: {type:"text", label:"Project support criteria, JSON array in mm", default:"[]", maxLength:400},
    wallChecks: {type:"text", label:"Confirmed native wall assignments, JSON array in mm", default:"[]", maxLength:400},
    projectionGapMm: {type:"number", label:"Parallel centerline review gap on paper in mm", default:1.5, min:0, max:50},
    wallScope: {type:"choice", label:"Wall review for visible piping", choices:[{value:"drops",label:"Vertical runs"},{value:"all",label:"All visible runs"}], default:"drops"},
    minimumSize: {type:"text", label:"Minimum water tag height in paper mm", default:"3.5", maxLength:10},
    offset: {type:"text", label:"Skip this many examples per finding", default:"0", maxLength:10}
  },
  run(ctx, v) {
    const m = ctx.model, b = branches.current(ctx);
    const stop = reason => ctx.report("Stopped", {reason, branch:b?.id ?? null});
    if (!b?.id || b.id === 'main' || b.id !== v.expectedBranch.trim()) return stop("Use the intended hosted branch ID. Main and mismatches are excluded.");
    const min = Number(v.minimumSize), offset = Number(v.offset);
    if (!(min > 0 && min <= 20) || !Number.isInteger(offset) || offset < 0) return stop("Check the paper height and offset.");
    const nonempty = x => typeof x === "string" && x.trim().length > 0;
    const known = (obj,keys) => obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).every(k => keys.includes(k));
    const mm = x => Number.isFinite(x) && x >= 0;
    const positive = x => mm(x) && x > 0;
    let rules, assignments;
    try { rules = JSON.parse(v.supportRules || "[]"); assignments = JSON.parse(v.wallChecks || "[]"); }
    catch { return stop("Use JSON arrays for supportRules and wallChecks."); }
    if (!Array.isArray(rules) || !rules.every(a =>
      known(a,["service","material","maxNominalMm","minLengthMm","maxSpanMm","maxEndMm","toleranceMm","source"]) &&
      ["CW","HW","HWR","all"].includes(a.service) && nonempty(a.source) &&
      (a.material === undefined || nonempty(a.material)) && (a.maxNominalMm === undefined || positive(a.maxNominalMm)) &&
      (a.minLengthMm === undefined || mm(a.minLengthMm)) && positive(a.maxSpanMm) && mm(a.maxEndMm) && mm(a.toleranceMm)))
      return stop("Check supportRules. Each row needs service, source, maxSpanMm > 0, maxEndMm and toleranceMm in mm.");
    if (!Array.isArray(assignments) || !assignments.every(a =>
      known(a,["runId","wallId","offsetMm","toleranceMm","source"]) && nonempty(a.runId) && nonempty(a.wallId) &&
      nonempty(a.source) && Number.isFinite(a.offsetMm) && mm(a.toleranceMm)) ||
      new Set(assignments.map(a=>a.runId)).size !== assignments.length)
      return stop("Supply one wallChecks row per run with runId, wallId, source, signed offsetMm and nonnegative toleranceMm.");
    const ref = v.referenceSheet.trim(), plan = v.plan.trim();
    const views = m.ofKind("view").filter(w => w.viewType === "floor_plan" && (w.id === plan || w.name === plan));
    if (!plan || views.length !== 1) return stop("Supply one unique floor plan from this branch.");
    const view = views[0], sheets = m.ofKind("sheet");
    const control = sheets.filter(s => ref && (s.id === ref || s.number === ref));
    if (ref && control.length !== 1) return stop("Control sheet absent or ambiguous on this branch.");
    const placements = m.ofKind("viewport").filter(p => p.viewId === view.id);
    if (placements.length > 1) return stop("Multiple sheet placements need separate scale reviews.");
    const vp = placements[0], sheet = vp && sheets.find(s => s.id === vp.sheetId);
    if (sheet && sheet.id === control[0]?.id) return stop("Choose an independent control sheet.");
    const settings = documents.viewSettings(ctx,view.id);
    const visibility = documents.planVisibility(ctx,view.id);
    const visible = new Set(visibility.elements.filter(e => e.drawn).map(e => e.id));
    const printedTags = new Set(visibility.tags.filter(t => t.drawn).map(t => t.itemId));
    const alerts = [], findings = {};
    let sampleBudget = 5000;
    const round = n => Math.round(n*100)/100;
    const flag = (key, id) => {
      if (!findings[key]) findings[key] = {count:0, examples:[]};
      const f = findings[key];
      if (f.count >= offset && f.examples.length < 3) {
        const sample = String(id).slice(0,92);
        const cost = JSON.stringify(sample).replace(/[^\x00-\x7F]/g,"xxx").length+1;
        if (sampleBudget >= cost) { f.examples.push(sample); sampleBudget-=cost; }
      }
      f.count++;
    };
    const block = s => s?.props?.titleBlockRow
      ? {row:s.props.titleBlockRow.id, revision:s.props.titleBlockRow.revision}
      : {builtIn:s?.props?.titleBlock ?? "implicit default"};
    if (!sheet) alerts.push("No resolved sheet placement. Paper checks use the plan scale.");
    if (!control.length) alerts.push("Title block comparison omitted. Supply an approved project sheet.");
    if (sheet && control.length && JSON.stringify(block(sheet)) !== JSON.stringify(block(control[0])))
      alerts.push("Title block or revision differs from the control.");
    if (sheet && control.length) {
      const fields = sheet.props?.fields ?? {};
      for (const [key,value] of Object.entries(control[0].props?.fields ?? {})) {
        if (!value) continue;
        if (!fields[key]) flag("controlFieldsMissing",key);
        else if (/project|owner|client|address/i.test(key) && fields[key] !== value) flag("projectFieldDifferences",key);
      }
    }
    ctx.report("Scope",{branch:b.id, revision:b.revision, view:view.id, level:settings.level, group:settings.browserGroup,
      discipline:settings.discipline, sheet:sheet?.number ?? null, titleBlock:sheet ? block(sheet) : null,
      control:control[0]?.number ?? null, controlBlock:control.length ? block(control[0]) : null});
    const codes = {domestic_cold_water:"CW", domestic_hot_water:"HW", domestic_hot_water_return:"HWR"};
    const systems = new Map(m.ofKind("mep_system").filter(s => s.domain === "pipe" && typeof codes[s.systemKind]==="string").map(s => [s.id,s]));
    const runs = m.ofKind("run_segment").filter(r => systems.has(r.systemId));
    const fittings = m.ofKind("run_fitting").filter(f => systems.has(f.systemId));
    const pipes = new Map([...runs,...fittings].map(e => [e.id,e]));
    const service = r => codes[systems.get(r.systemId).systemKind];
    const counts = () => ({CW:0,HW:0,HWR:0});
    // Check the entire branch even when this is a cropped or upper plan.
    const required = counts(), matched = counts(), equipmentPorts = counts(), equipmentMatched = counts();
    const asEquipment = new Set((v.equipmentTypes ?? "").split(",").map(k => k.trim()).filter(Boolean));
    const foundTypes = new Set(), fixtureTypes = new Set();
    const heaterIds = new Set((v.heaterIds || "").split(",").map(id => id.trim()).filter(Boolean));
    const heaters = [], fixturesOnPlan = [];
    let fixtures = 0, visibleFixtures = 0, plannedFixtures = 0, reclassified = 0;
    for (const p of m.ofKind("part")) {
      const type = m.find(p.typeId);
      if (type?.kind !== "part_type") { flag("missingPartTypes",p.id); continue; }
      const categoryFixture = type.definition.category === "plumbing_fixture";
      const heater = heaterIds.has(p.id) || !!(p.values?.heater_kind ?? type.definition.typeValues?.heater_kind);
      const fixture = categoryFixture && !asEquipment.has(type.id) && !heater;
      if (p.planned !== undefined) { if (fixture) plannedFixtures++; continue; }
      if (heater && (heaterIds.size ? heaterIds.has(p.id) : visible.has(p.id))) heaters.push(p);
      if (categoryFixture && !fixture) { foundTypes.add(type.id); reclassified++; }
      const ports = type.definition.connectors.filter(c => typeof codes[c.systemKind]==="string");
      if (fixture) {
        fixtures++;
        fixtureTypes.add(type.id);
        if (visible.has(p.id)) {
          visibleFixtures++;
          fixturesOnPlan.push({id:p.id,mark:String(p.mark || type.definition.typeMark || "").trim()});
        }
        if (!ports.length) flag("fixturesWithoutSupplyPorts",p.id);
      }
      for (const port of ports) {
        const code = codes[port.systemKind], key = p.id + "/" + port.id;
        (fixture ? required : equipmentPorts)[code]++;
        const link = parts.connectorAt(ctx,p.id,port.id).joinedTo;
        if (!link) { flag(fixture ? "openFixturePorts" : "openOtherPorts",key); continue; }
        const pipe = pipes.get(link.elementId);
        if (!pipe || service(pipe) !== code) { flag("unexpectedJoinedService",key); continue; }
        const back = pipe.kind === "run_segment" ? pipe.links[link.port] : pipe.ports.find(q => q.id === link.port)?.link;
        if (back?.elementId !== p.id || back.port !== port.id) { flag("nonreciprocalPortLinks",key); continue; }
        (fixture ? matched : equipmentMatched)[code]++;
      }
    }
    for (const id of asEquipment) if (!foundTypes.has(id)) flag("unusedEquipmentTypeOverride",id);
    ctx.report("Branch ports",{fixtures,visibleFixtures,plannedFixtures,required,matched,equipmentPorts,equipmentMatched,
      reclassified, fixtureTypeCount:fixtureTypes.size, fixtureTypeSample:[...fixtureTypes].slice(offset,offset+8).map(id => id.slice(0,100))});
    if (!fixtures || !Object.values(required).some(Boolean)) alerts.push("No placed fixture water ports found. Confirm fixture categories and scope.");
    const template = settings.viewTemplateId ? m.find(settings.viewTemplateId) : null;
    const prop = (group,key) => (settings.lockedGroups.includes(group) ? template?.props?.[key] : undefined) ?? view.props?.[key];
    const ov = settings.categoryOverrides;
    const shown = k => ov[k]?.visible ?? !settings.hiddenCategories.includes(k);
    const draft = prop("category_overrides","hiddenDraftingCategories") ?? [];
    const auto = shown("tags") && (ov["drafting:tags"]?.visible ?? !draft.includes("tags"));
    const autoRun = auto && shown("run_labels"), autoMarks = auto && shown("part_marks");
    const scale = vp?.scale ?? settings.scale, sym = prop("detail_level","symbolScale") ?? 1;
    const inline = prop("detail_level","showLineCodes") !== false;
    if (vp && settings.scale !== vp.scale) alerts.push("Viewport and plan scales differ. Check the printed sheet.");
    if (autoRun || autoMarks) alerts.push("Automatic run labels or part marks enabled. Compare the print with the hosted tags.");
    if (!shown("explicit_tags")) alerts.push("Explicit tags hidden.");
    if (!scale) alerts.push("No scale. Paper distance checks skipped.");
    ctx.report("Display",{planScale:settings.scale, viewportScale:vp?.scale ?? null, detail:settings.detailLevel ?? "medium",
      range:visibility.range, symbolScale:sym, separateStacks:settings.offsetStackedRuns, stackGapPaperMm:settings.stackedRunSpacingMm,
      runLabels:autoRun, partMarks:autoMarks, hideRepetitiveDevices:prop("annotations","hideDeviceMarks") === true,
      explicitTags:shown("explicit_tags"), inlineCodes:inline, template:settings.viewTemplateId});
    const styles = documents.tagStyles(ctx);
    const defaultPipe = styles.find(s => s.defaultFor?.includes("pipe"));
    const texts = m.ofKind("organization").filter(o => o.entry?.type === "text_style");
    const defaultText = texts.find(o => o.entry.defaultFor.includes("tag"))?.entry;
    const planItems = m.ofKind("drawing_item").filter(i => i.ownerId === view.id && i.tag && !i.deleted);
    const tags = planItems.filter(i => pipes.has(i.tag.elementId));
    const stylesById = new Map(styles.map(s => [s.id,s]));
    const labels = documents.planLabels(ctx,view.id);
    const markTags = new Set(), drawnText = new Map();
    for (const label of labels.labels) {
      const word = label.text.trim().toUpperCase();
      drawnText.set(word,(drawnText.get(word) || 0)+1);
    }
    for (const item of planItems) {
      const t = item.tag;
      if (!printedTags.has(item.id)) continue;
      const style = stylesById.get(t.styleId);
      const fields = style ? (style.columns?.length ? style.columns : style.lines) : t.fields;
      if ((!t.styleId && t.template === "mark") ||
          (fields||[]).some(field => /^(?:\{)?(?:(?:part|fixture)\.)?mark(?:\})?$/i.test(field.trim())))
        markTags.add(t.elementId);
    }
    const markCounts = new Map();
    for (const f of fixturesOnPlan) if (f.mark) {
      const key = f.mark.toUpperCase();
      markCounts.set(key,(markCounts.get(key)||0)+1);
    }
    const markTotals = {visible:fixturesOnPlan.length,hosted:0,possibleAuto:0,missingMark:0,manualReview:0};
    for (const f of fixturesOnPlan) {
      const key = f.mark.toUpperCase();
      if (!key) { flag("fixtureMarkMissing",f.id); markTotals.missingMark++; continue; }
      const printed = drawnText.get(key)||0;
      if (markTags.has(f.id) && printed >= markCounts.get(key)) markTotals.hosted++;
      else if (!markTags.has(f.id) && autoMarks && printed === 1 && markCounts.get(key) === 1) {
        flag("fixtureAutoMarkVerifyHost",f.id); markTotals.possibleAuto++;
      } else {
        flag(markTags.has(f.id) ? "fixtureMarkTextUnconfirmed" : "fixtureMarkTagMissing",f.id);
        markTotals.manualReview++;
      }
    }
    ctx.report("Fixture marks",markTotals);
    const labelled = new Set(), taggedServices = counts(), shownRuns = counts(), branchRuns = counts();
    for (const item of tags) {
      const t = item.tag, pipe = pipes.get(t.elementId);
      if (!printedTags.has(item.id) || !visible.has(pipe.id)) { flag("suppressedWaterTags",item.id); continue; }
      const style = t.styleId ? stylesById.get(t.styleId) :
        (t.template === "auto" || t.template === "pipe_size" ? defaultPipe : undefined);
      if (t.styleId && !style) flag("missingTagStyles",item.id);
      const fields = style ? (style.columns?.length ? style.columns : style.lines).join(" ") :
        t.template === "fields" ? (t.fields ?? []).join(" ") : "";
      const size = /\bpipe\.size(?:_full)?\b/.test(fields);
      const system = /\b(?:pipe\.system(?:_code)?|system_code)\b/.test(fields);
      if (size && system) {
        taggedServices[service(pipe)]++;
        labelled.add(pipe.id);
      } else flag("checkSizeAndServiceFields",item.id);
      const text = style?.textStyleId ? texts.find(o => o.id === style.textStyleId)?.entry : defaultText;
      const height = style ? (style.textStyleId && text ? text.textSizeMm : style.textSizeMm) :
        t.textSizeMm ?? text?.textSizeMm ?? 2.4;
      const mask = t.mask ?? style?.mask ?? (text?.background === "opaque");
      const leader = t.leaderOverride ?? style?.leader ?? t.leader;
      if (!mask || !leader || !(height >= min)) flag("checkMaskLeaderOrHeight",item.id);
      if (leader && pipe.kind === "run_segment" && scale) {
        const span = Math.hypot(pipe.end.x - pipe.start.x,pipe.end.y - pipe.start.y) / scale;
        const at = t.anchorT ?? 0.5;
        if (span * Math.min(at,1-at) < 1.5 * sym) flag("leaderNearEndOrVertical",item.id);
      }
    }
    const verticals = [], parallel = [[],[]], singles = counts();
    for (const r of runs) {
      const code = service(r), s = systems.get(r.systemId);
      branchRuns[code]++;
      if (!visible.has(r.id)) continue;
      shownRuns[code]++;
      const serviceStyle = ov["service:" + s.systemKind], pipeStyle = ov.pipe;
      const cls = r.classId ? ov[r.classId] : undefined;
      const limit = cls?.singleLineBelowMm ?? serviceStyle?.singleLineBelowMm ?? pipeStyle?.singleLineBelowMm;
      const detail = cls?.detailLevel ?? serviceStyle?.detailLevel ?? pipeStyle?.detailLevel ?? settings.detailLevel ?? "medium";
      const width = r.size.nominalMm ?? r.size.diameter ?? r.size.width;
      const single = limit == null ? detail !== "fine" : limit > 0 && width < limit;
      if (!positive(width) || r.flex) flag("pipeStyleNeedsReview",r.id);
      if (cls?.visible === false || (cls?.visible == null && serviceStyle?.visible === false)) flag("serviceVisibilityMismatch",r.id);
      if (single) singles[code]++; else flag("possibleDoubleLines",r.id);
      const length = Math.hypot(r.end.x - r.start.x,r.end.y - r.start.y);
      const serviceCode = s.graphics?.lineCode ?? code;
      if (scale && length >= 0.01 && !r.flex) {
        const alongX = Math.abs(r.end.y-r.start.y)<0.01;
        if (alongX || Math.abs(r.end.x-r.start.x)<0.01) {
          const axis=alongX?"x":"y";
          parallel[alongX?0:1].push({id:r.id,code,ord:r.start[alongX?"y":"x"],
            lo:Math.min(r.start[axis],r.end[axis]),hi:Math.max(r.start[axis],r.end[axis])});
        }
      }
      if (length < 0.01 && Math.abs(r.end.z - r.start.z) > 0.01) {
        verticals.push(r);
        const ends = [r.links.start,r.links.end].map(link => link && pipes.get(link.elementId));
        const symbols = ends.filter(f => f?.kind === "run_fitting" && visible.has(f.id) &&
          ["elbow","tap","tee","wye"].includes(f.fittingType) && f.ports.some(p => Math.abs(p.direction.z) > 0.9));
        if (symbols.length === 2) flag("bothEndsProjected",r.id);
        if (!symbols.length) flag("checkVerticalSymbol",r.id);
      } else if (!labelled.has(r.id) && (!inline || !serviceCode || !single ||
                 (scale && length / scale < 14.8 + 1.8 * serviceCode.length))) {
        flag("noDirectTagAndInlineCodeAtRisk",r.id);
      }
    }
    for (const code of Object.keys(shownRuns)) {
      if (shownRuns[code] && !taggedServices[code]) alerts.push(code + " has no visible size and service tag.");
      if (branchRuns[code] && !shownRuns[code]) alerts.push(code + " exists on the branch but is absent from this view. Verify scope.");
    }
    if (!Object.values(shownRuns).some(Boolean)) alerts.push("No domestic pipe segments visible.");
    if (scale) {
      // Centerline projections before any view-only displacement of a stacked run.
      for (const group of parallel) {
        group.sort((a,b)=>a.ord-b.ord);
        for (let i=0;i<group.length;i++) {
          const a=group[i];
          for (let j=i+1;j<group.length && group[j].ord-a.ord <= v.projectionGapMm*scale;j++) {
            const b=group[j];
            if (Math.min(a.hi,b.hi)-Math.max(a.lo,b.lo)>0.01)
              flag("parallelProjectionReview",a.code+" "+a.id+" / "+b.code+" "+b.id+" "+round((b.ord-a.ord)/scale)+" mm");
          }
        }
      }
      const radius = 3 * sym * scale;
      verticals.sort((a,b) => a.start.x - b.start.x);
      for (let i=0; i<verticals.length; i++) {
        const a = verticals[i];
        for (let j=i+1; j<verticals.length && verticals[j].start.x-a.start.x<radius; j++) {
          const c = verticals[j];
          if (Math.hypot(a.start.x-c.start.x,a.start.y-c.start.y)<radius)
            flag("nearbyVerticals",a.id+" / "+c.id);
        }
      }
    }
    const overrides = Object.keys(ov).filter(k => k !== "pipe" && !k.startsWith("service:") &&
       (ov[k]?.singleLineBelowMm != null || ov[k]?.detailLevel != null));
    if (overrides.length) alerts.push("Check class overrides before accepting single-line estimates.");
    ctx.report("Water graphics",{branchRuns,shownRuns,estimatedSingleLine:singles,verticals:verticals.length,
      hostedPipeTags:tags.length, visibleSizeAndService:taggedServices, projectionGapPaperMm:v.projectionGapMm, minimumTagPaperMm:min});
    for (const pair of labels.overlaps) flag("planTextOverlap",pair.a+" / "+pair.b);
    const exactCodes = [...new Set([...systems.values()].map(s => s.graphics?.lineCode ?? codes[s.systemKind]).filter(Boolean))];
    ctx.report("Plan text",{scale:labels.scale, labels:labels.labels.length,
      exactCodeStrings:exactCodes.slice(0,8).map(code => [code, labels.labels.filter(l => l.text.trim() === code).length])});
    // Check the installed equipment's two service legs, including the first horizontal.
    // Run z is relative to its own level. The plan's effective range is absolute.
    const levels = new Map(m.ofKind("level").map(l=>[l.id,l]));
    const xy = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
    const outside = p => view.props?.cropView !== false && xy(view.cropMin) && xy(view.cropMax) &&
      (p.x < view.cropMin.x || p.y < view.cropMin.y || p.x > view.cropMax.x || p.y > view.cropMax.y);
    const range = visibility.range;
    const clipped = (id,run) => {
      const base = levels.get(run.levelId)?.elevationMm;
      if (!Number.isFinite(base) || !range) flag("heaterRangeUnknown",id);
      else {
        const lo = base+Math.min(run.start.z,run.end.z), hi = base+Math.max(run.start.z,run.end.z);
        if (settings.viewRange?.viewTopRef !== "unlimited" && Number.isFinite(range.highMm) && hi > range.highMm) {
          const key = lo > range.highMm ? "heaterAboveTop" : "heaterCrossesTop";
          flag(key,id+" +"+round(hi-range.highMm)+" mm");
        }
        if (Number.isFinite(range.lowMm) && lo < range.lowMm)
          flag(hi < range.lowMm ? "heaterBelowBottom" : "heaterCrossesBottom",id);
      }
      if (outside(run.start) || outside(run.end)) flag("heaterRunCropReview",id);
      if (!visible.has(run.id)) flag("heaterRunNotDrawn",id);
    };
    let traced = 0;
    for (const id of heaterIds) if (!heaters.some(p=>p.id===id)) flag("heaterNotFoundOrUnplaced",id);
    for (const p of heaters) {
      if (!visible.has(p.id)) flag("heaterNotDrawn",p.id);
      if (outside(p.position)) flag("heaterOutsideCrop",p.id);
      if (view.props?.cropView !== false && !(xy(view.cropMin) && xy(view.cropMax))) flag("heaterCropUnknown",p.id);
      const ports = m.find(p.typeId).definition.connectors;
      for (const code of ["CW","HW"]) {
        const expected = ports.filter(q=>codes[q.systemKind] === code);
        if (!expected.length) flag("heaterMissingPort",p.id+" "+code);
        for (const port of expected) {
          const key = p.id+" "+code;
          let link = parts.connectorAt(ctx,p.id,port.id).joinedTo;
          const walked = new Set();
          let horizontal = false;
          while (link && !walked.has(link.elementId) && walked.size < 12) {
            const cur = pipes.get(link.elementId);
            if (!cur || service(cur) !== code) break;
            walked.add(cur.id);
            if (cur.kind === "run_segment") {
              clipped(key+" "+cur.id,cur);
              if (Math.hypot(cur.end.x-cur.start.x,cur.end.y-cur.start.y) >= 0.01) {
                horizontal = true; traced++; break;
              }
              link = cur.links[link.port === "start" ? "end" : "start"];
            } else {
              const others = cur.ports.filter(q=>q.id !== link.port && q.link);
              if (others.length !== 1 || cur.host) break;
              link = others[0].link;
            }
          }
          if (!horizontal) flag("heaterPathNeedsTrace",key+" "+port.id);
        }
      }
    }
    ctx.report("Heater plan",{selected:heaters.length,tracedToFirstHorizontal:traced,
      selection:heaterIds.size ? "specified instances" : "visible equipment with heater_kind",
      modelRangeMm:range,projection:"Centerlines only. Inspect the fitting, insulation and service envelopes."});
    if (!heaters.length) alerts.push("No heater checked. To find hidden equipment, supply heaterIds on its intended plan.");
    // The native support link does not establish location or structural attachment.
    const hosted = new Map(), supports = {linked:0, horizontal:0, checked:0, validStations:0,
      longestGapMm:null, longestEndMm:null, structuralVerificationRequired:true,
      structureVerifiedByScript:false, sourceRows:rules.length};
    for (const p of m.ofKind("part")) {
      if (!p.supportedRunId || p.planned !== undefined || !pipes.has(p.supportedRunId)) continue;
      if (!hosted.has(p.supportedRunId)) hosted.set(p.supportedRunId,[]);
      hosted.get(p.supportedRunId).push(p);
      supports.linked++;
    }
    for (const r of runs) {
      const a=r.start,b=r.end, dx=b.x-a.x,dy=b.y-a.y, length=Math.hypot(dx,dy);
      if (r.flex || length < 0.01 || Math.abs(a.z-b.z)>0.01) {
        flag("nonHorizontalOrFlexSupportReview",r.id); continue;
      }
      supports.horizontal++;
      const rule = rules.find(row => (row.service === "all" || row.service === service(r)) &&
        (row.material === undefined || row.material === r.size.material) &&
        (row.maxNominalMm === undefined || r.size.nominalMm <= row.maxNominalMm));
      if (!rule) { flag("supportCriteriaMissing",r.id); continue; }
      if (length < (rule.minLengthMm||0)) { flag("shortRunSupportReview",r.id); continue; }
      supports.checked++;
      const stations = [];
      for (const p of hosted.get(r.id) || []) {
        if (r.levelId !== p.levelId || !xy(p.position) || !Number.isFinite(p.offsetMm)) {
          flag("supportLocationUnknown",p.id); continue;
        }
        const x=p.position.x-a.x,y=p.position.y-a.y;
        const station=(dx*x+dy*y)/length;
        const miss=Math.hypot((dx*y-dy*x)/length,p.offsetMm-a.z);
        if (station < 0 || station > length || miss > rule.toleranceMm) {
          flag("supportOffHost",p.id+" "+r.id); continue;
        }
        stations.push(station);
      }
      if (!stations.length) { flag("noValidPipeSupport",r.id+" "+round(length)+" mm"); continue; }
      supports.validStations+=stations.length;
      stations.sort((x,y)=>x-y);
      const endGap=Math.max(stations[0],length-stations[stations.length-1]);
      supports.longestEndMm=round(Math.max(supports.longestEndMm || 0,endGap));
      if (endGap > rule.maxEndMm+1e-6) flag("supportEndGap",r.id+" "+round(endGap)+" > "+rule.maxEndMm+" mm");
      for (let i=1;i<stations.length;i++) {
        const gap=stations[i]-stations[i-1];
        if (gap<0.01) flag("coincidentSupports",r.id+" at "+round(stations[i])+" mm");
        supports.longestGapMm=round(Math.max(supports.longestGapMm || 0,gap));
        if (gap>rule.maxSpanMm+1e-6) flag("supportSpanGap",r.id+" "+round(gap)+" > "+rule.maxSpanMm+" mm");
      }
    }
    ctx.report("Branch pipe supports",{...supports,criteria:rules});
    alerts.push("Verify structure, loads and attachments separately. Support spacing uses individual straight horizontal segments.");
    // Only compare against explicitly assigned straight walls. Nearest geometry is not design evidence.
    const requestedWalls=new Map(assignments.map(a=>[a.runId,a]));
    const wallResult={examined:0,inTolerance:0,outOfTolerance:0,manual:0};
    for (const r of runs) {
      const a=requestedWalls.get(r.id);
      if (!a && (!visible.has(r.id) || (v.wallScope !== "all" && Math.hypot(r.end.x-r.start.x,r.end.y-r.start.y)>=0.01))) continue;
      wallResult.examined++;
      const w=a && m.find(a.wallId);
      const level=levels.get(r.levelId);
      const wallLevel=w?.placement?.levelId ?? w?.levelId;
      const sameLevel=level && w && (wallLevel ? wallLevel===r.levelId : w.partition?.level===level.name);
      const straight=!w?.placement || (w.placement.kind==="line" && w.placement.lateral==="center");
      if (w?.kind!=="wall" || !sameLevel || !straight || w.bodyProfile || r.flex ||
          !xy(w.start) || !xy(w.end) || (Math.hypot(w.end.x-w.start.x,w.end.y-w.start.y)<0.01)) {
        flag("wallEvidenceRequired",r.id); wallResult.manual++; continue;
      }
      const dx=w.end.x-w.start.x,dy=w.end.y-w.start.y,len=Math.hypot(dx,dy);
      const coordinates=[r.start,r.end].map(p=>({
        station:((p.x-w.start.x)*dx+(p.y-w.start.y)*dy)/len,
        offset:((p.y-w.start.y)*dx-(p.x-w.start.x)*dy)/len
      }));
      if (coordinates.some(c=>c.station < -0.01 || c.station > len+0.01)) {
        flag("outsideWallExtent",r.id+" "+w.id); wallResult.manual++; continue;
      }
      const error=Math.max(...coordinates.map(c=>Math.abs(c.offset-a.offsetMm)));
      if (error>a.toleranceMm+1e-6) {
        flag("wallAlignmentDeviation",r.id+" "+w.id+" "+round(error)+" mm"); wallResult.outOfTolerance++;
      } else wallResult.inTolerance++;
    }
    for (const a of assignments) if (pipes.get(a.runId)?.kind!=="run_segment") flag("wallRunUnresolved",a.runId);
    ctx.report("Wall alignment",{...wallResult,assignments,scope:v.wallScope,
      basis:"Signed plan offset from a named native wall centerline. Independently confirm the cited evidence, wall faces and wall height."});
    if (sheet) {
      const layout = documents.inspectSheetLayout(ctx,sheet.id);
      for (const pair of layout.overlaps) flag("sheetFrameOverlap",pair.a+" / "+pair.b);
      for (const item of layout.outOfBounds) flag("outsideSheetArea",item.id+" "+item.reason);
      ctx.report("Paper",layout.paper);
    }
    ctx.report("Review",{alerts,offset,findings});
  }
});
