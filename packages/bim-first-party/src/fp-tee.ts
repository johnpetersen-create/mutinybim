import { anchorTargetOf, isReadonlyArray, loadAnchorOf, canonicalJson, commandSchema, elementsOfKind, isLiveElement, partTypeDefinitionSchema, contentDigestOfSync, parseContentDigest, utf8Bytes, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

type Model = Pick<ModelState,"elements">;
type Connected = Pick<ModelState,"elements" | "connections">;
const familyName = "FP tee loss study";
const markerPrefix = "fp-tee-study-";
const markerId = (id:string) => markerPrefix + id;
const markerKey = "fp.study.tee";
const params: PartTypeDefinition["instanceParams"] = [
  {name:"fp_tee_system",label:"Wet system",kind:"text",required:true},
  {name:"fp_tee_id",label:"Hosted tee",kind:"text",required:true},
  {name:"fp_tee_geometry",label:"Tee geometry digest",kind:"text",required:true},
  {name:"fp_tee_source",label:"Coefficient source",kind:"text",required:true},
  {name:"fp_tee_main",label:"Main K (outgoing velocity)",kind:"number",required:true},
  {name:"fp_tee_branch",label:"Branch K (outgoing velocity)",kind:"number",required:true}
];

function target(model:Model,id:string) {
  const tee=model.elements[id];
  if (!isLiveElement(tee) || tee.id!==id || tee.kind!=="run_fitting" || tee.fittingType!=="tee" ||
      !tee.host || tee.domain!=="pipe" || tee.coefficientOverride) throw Error("Invalid tee loss target " + id);
  const host=model.elements[tee.host.segmentId];
  const sys=model.elements[tee.systemId];
  const level=model.elements[tee.levelId];
  if (!isLiveElement(host) || host.id!==tee.host.segmentId || host.kind!=="run_segment" || host.domain!=="pipe" ||
      host.systemId!==tee.systemId ||
      !isLiveElement(sys) || sys.id!==tee.systemId || sys.kind!=="mep_system" || sys.domain!=="pipe" || sys.systemKind!=="fire_protection_wet" ||
      !isLiveElement(level) || level.kind!=="level" || level.id!==tee.levelId) throw Error("Missing tee host, system or level");
  if (host.levelId!==tee.levelId) throw Error("Tee host level mismatch " + id);
  const port=tee.ports[0];
  if (host.size.shape!=="pipe" || !host.branches.includes(tee.id) || tee.ports.length!==1 ||
      !port || port.link?.port!=="start") throw Error("Expected one connected hosted tee port");
  const side=model.elements[port.link.elementId];
  if (!isLiveElement(side) || side.kind!=="run_segment" || side.id!==port.link.elementId ||
      side.domain!=="pipe" || side.systemId!==tee.systemId || side.levelId!==tee.levelId ||
      side.links.start?.elementId!==tee.id || side.links.start.port!==port.id)
    throw Error("Invalid hosted tee branch " + id);
  const geometry=contentDigestOfSync(utf8Bytes(canonicalJson({id,system:tee.systemId,level:tee.levelId,angle:tee.angleDeg ?? null,
    branch:{size:side.size,start:side.start,end:side.end},family:tee.family,params:tee.params,
    host:tee.host,ports:tee.ports,position:tee.position,size:host.size,start:host.start,end:host.end})));
  return {tee,geometry,offsetMm:tee.position.z};
}

function coefficient(value:unknown) {
  if (typeof value!=="number" || !Number.isFinite(value) || value<0 || value>100) throw Error("Invalid tee K");
  return value;
}
function citation(value:unknown) {
  if (typeof value!=="string" || value.length>512 || !value.trim() || value!==value.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))
    throw Error("Missing tee source");
  return value;
}

// A non-connected study part stores the pair. A native single-path override cannot define both paths.
export function fpTeeCommand(model:Model,id:string,mainK:number,branchK:number,source:string) {
  const {tee,geometry,offsetMm}=target(model,id);
  const partType: PartTypeDefinition={familyName,typeName:"Outgoing velocity",category:"generic",
    source:{kind:"script",key:markerKey,version:"1"},typeParams:[],typeValues:{},instanceParams:params.map(field=>({...field})),connectors:[],tagFields:["mark"],
    geometry:[{kind:"cylinder",center:[0,0,0],axis:"z",radius:10,height:1}],
    symbol:[{kind:"circle",center:[0,0],radius:10}]};
  return {type:"place_part",partId:markerId(id),typeId:markerId(id)+"-type",partType,mark:"K-"+id,
    levelId:tee.levelId,position:{x:tee.position.x,y:tee.position.y},offsetMm,
    values:{fp_tee_system:tee.systemId,fp_tee_id:id,fp_tee_geometry:geometry,fp_tee_source:citation(source),
      fp_tee_main:coefficient(mainK),fp_tee_branch:coefficient(branchK)}};
}

// A study marker has no ports. Check all incoming references in one pass per hydraulic read.
function requireUnwired(model: Connected, ids: readonly string[]) {
  if (!ids.length) return;
  const forbidden = new Set(ids.flatMap(id => [id, id + "-type"]));
  const check = (target: string | undefined | null) => {
    if (target && forbidden.has(target)) throw Error("TEE_BINDING Invalid connection evidence for " + target);
  };
  const connections = model.connections;
  if (!isReadonlyArray(connections)) throw Error("TEE_BINDING Missing connection evidence");
  for (const c of connections) {
    if (!c?.a?.elementId || !c.b?.elementId || !c.a.end || !c.b.end) throw Error("TEE_BINDING Invalid connection evidence");
    check(c.a.elementId);
    check(c.b.elementId);
  }
  for (const e of elementsOfKind(model.elements, "part", "run_segment", "run_fitting", "mep_system", "service_link", "load_point")) {
    if (!isLiveElement(e)) continue;
    if (e.kind === "load_point") {
      check(anchorTargetOf(loadAnchorOf(e)));
      check(e.attachedPartId);
      check(e.joinedTo?.elementId);
    } else if (e.kind === "service_link") {
      check(e.source.elementId);
      for (const member of e.members) check(member.elementId);
      e.realizedBy?.forEach(check);
    } else if (e.kind === "run_fitting") {
      check(e.host?.segmentId);
      for (const port of e.ports) check(port.link?.elementId);
    } else if (e.kind === "mep_system") {
      check(e.entryId);
    } else {
      for (const ref of Object.values(e.links ?? {})) check(ref?.elementId);
      if (e.kind === "run_segment") e.branches.forEach(check);
      else {
        e.feeds?.forEach(check);
        Object.values(e.served ?? {}).forEach(check);
        check(e.supportedRunId);
      }
    }
  }
}

// The snapshot envelope preserves saved records. Empty marker relationship
// containers must actually have their native shapes, never falsy scalars or an
// array in place of a link map. A study part is not support hardware either.
function emptyMarkerMap(value:unknown) {
  if (value === undefined) return true;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Reflect.ownKeys(value).length === 0;
}

export function readTee(model: Connected, teeId: string) {
  const marker = markerOf(model, teeId);
  if (marker) requireUnwired(model, [marker.id]);
  return marker;
}

/** Validate the stored study independently of whether its branch still exists. */
function storedStudy(model: Connected, teeId: string) {
  const id=markerId(teeId);
  const p=model.elements[id];
  if (!p) {
    if (isLiveElement(model.elements[id+"-type"])) throw Error("Orphaned tee study type " + teeId);
    return null;
  }
  if (!isLiveElement(p) || p.id!==id || p.kind!=="part" || p.typeId!==id+"-type" ||
      p.planned!==undefined || p.host!==undefined || p.straightSlider!==undefined ||
      p.supportedRunId!==undefined || !emptyMarkerMap(p.links) || !emptyMarkerMap(p.served) ||
      (p.feeds!==undefined && (!Array.isArray(p.feeds) || p.feeds.length!==0)) ||
      !Number.isFinite(p.rotationDeg) ||
      !commandSchema.safeParse({type:"place_part",partId:p.id,typeId:p.typeId,levelId:p.levelId,
        position:p.position,offsetMm:p.offsetMm,rotationDeg:p.rotationDeg,mark:p.mark,values:p.values}).success)
    throw Error("TEE_BINDING Inactive or connected tee study");
  const t=model.elements[p.typeId];
  const v=p.values;
  if (!isLiveElement(t) || t.kind!=="part_type" || t.id!==p.typeId ||
      !partTypeDefinitionSchema.safeParse(t.definition).success)
    throw Error("TEE_TYPE Invalid tee study definition");
  if (t.definition.familyName!==familyName || t.definition.category!=="generic" ||
      t.definition.source.kind!=="script" || t.definition.source.key!==markerKey || t.definition.source.version!=="1" ||
      t.definition.connectors.length || canonicalJson(t.definition.instanceParams)!==canonicalJson(params) ||
      t.definition.typeParams.length || Object.keys(t.definition.typeValues).length ||
      Object.keys(v).length!==params.length || params.some(f=>!Object.hasOwn(v,f.name)) ||
      v.fp_tee_id!==teeId || typeof v.fp_tee_geometry!=="string" || parseContentDigest(v.fp_tee_geometry)?.alg!=="sha512")
    throw Error("Stale or mismatched tee study " + teeId);
  return { part: p, study: {id:p.id,mainK:coefficient(v.fp_tee_main),branchK:coefficient(v.fp_tee_branch),source:citation(v.fp_tee_source)} };
}

function markerOf(model: Connected, teeId: string) {
  const stored = storedStudy(model, teeId);
  if (!stored) return null;
  const { part, study } = stored;
  const { tee, geometry, offsetMm } = target(model, teeId);
  if (tee.levelId !== part.levelId || part.position.x !== tee.position.x || part.position.y !== tee.position.y ||
      part.offsetMm !== offsetMm || part.values.fp_tee_geometry !== geometry || part.values.fp_tee_system !== tee.systemId)
    throw Error("Stale or mismatched tee study " + teeId);
  return study;
}

export function validateTeeMarkers(model:Connected,systemId:string) {
  const markers = new Map<string, NonNullable<ReturnType<typeof markerOf>>>();
  const unwired: string[] = [];
  // A type left behind without a live marker is not equivalent to deliberate omission.
  for (const t of elementsOfKind(model.elements,"part_type")) {
    if (!isLiveElement(t)) continue;
    const source=t.definition.source;
    if (t.definition.familyName!==familyName && !(source.kind==="script" && source.key===markerKey) && !t.id.startsWith(markerPrefix)) continue;
    if (!t.id.startsWith(markerPrefix) || !t.id.endsWith("-type")) throw Error("Ambiguous tee study type");
    const teeId=t.id.slice(markerPrefix.length,-5);
    const tee=model.elements[teeId];
    if (tee?.kind==="run_fitting" && tee.systemId!==systemId) continue;
    if (!teeId || model.elements[t.id]!==t || !isLiveElement(model.elements[markerId(teeId)]))
      throw Error("Orphaned or misidentified tee study type " + teeId);
  }
  for (const p of elementsOfKind(model.elements,"part")) {
    const t=model.elements[p.typeId];
    if (!p.id.startsWith(markerPrefix) && !(t?.kind==="part_type" && t.definition.familyName===familyName) &&
        !Object.keys(p.values ?? {}).some(k=>k.startsWith("fp_tee_"))) continue;
    const id=p.values.fp_tee_id;
    if (typeof id!=="string" || !id || p.id!==markerId(id) || model.elements[p.id]!==p) throw Error("Ambiguous tee study");
    const tee=model.elements[id];
    if (tee?.kind==="run_fitting" && tee.systemId!==systemId && p.values.fp_tee_system===tee.systemId) continue;
    // Branch removal leaves its unconnected study behind. Only a valid marker
    // owned by another live wet system can be set aside. A live fitting still
    // controls its own identity, and orphan markers must remain unconnected.
    if (!tee && p.values.fp_tee_system !== systemId) {
      const owner = p.values.fp_tee_system;
      const sys = typeof owner === "string" ? model.elements[owner] : undefined;
      const level = model.elements[p.levelId];
      if (isLiveElement(sys) && sys.kind === "mep_system" && sys.id === owner &&
          sys.domain === "pipe" && sys.systemKind === "fire_protection_wet" &&
          isLiveElement(level) && level.kind === "level" && level.id === p.levelId && storedStudy(model, id)) {
        unwired.push(p.id);
        continue;
      }
    }
    const marker = markerOf(model, id);
    if (!marker) throw Error("Missing tee study " + id);
    markers.set(id, marker);
    unwired.push(marker.id);
  }
  requireUnwired(model, unwired);
  return markers;
}
