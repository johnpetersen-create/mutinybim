import { z } from "zod";

// Mirror the flat, indexed triangle subset produced by bim-kernel's writeGlb.
// A link grants the host permission to share geometry, never to load remote assets,
// execute a codec, create a node hierarchy, or allocate unbounded geometry.
export const LIMIT = 48 * 1024 * 1024;
const JSON_LIMIT = 12 * 1024 * 1024;
const MAX_PARTS = 12000;
const index = z.int().nonnegative();
const name = z.string().max(512);
const factor = z.number().min(0).max(1);
const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const extension = "KHR_materials_emissive_strength";

// Bound the tables before walking them. Validate one row at a time so a bad
// document fails on its first error without accumulating a list of issues.
const table = (limit) => z.custom((v) => Array.isArray(v) && v.length > 0 && v.length <= limit);
const manifest = z.strictObject({
  asset: z.strictObject({ version: z.literal("2.0"), generator: name.optional() }),
  extensionsUsed: z.tuple([z.literal(extension)]).optional(),
  scene: z.literal(0),
  scenes: z.tuple([z.strictObject({ name: name.optional(), nodes: table(MAX_PARTS) })]),
  nodes: table(MAX_PARTS),
  meshes: table(MAX_PARTS),
  accessors: table(3 * MAX_PARTS),
  bufferViews: table(3 * MAX_PARTS),
  buffers: z.tuple([z.strictObject({ byteLength: index })]),
  materials: table(MAX_PARTS),
});
const material = z.strictObject({
  name: name.optional(),
  pbrMetallicRoughness: z.strictObject({
    baseColorFactor: z.tuple([factor, factor, factor, factor]),
    metallicFactor: factor,
    roughnessFactor: factor,
  }),
  emissiveFactor: z.tuple([factor, factor, factor]).optional(),
  extensions: z
    .strictObject({
      [extension]: z.strictObject({ emissiveStrength: z.number().positive().max(1e6) }),
    })
    .optional(),
  doubleSided: z.boolean().optional(),
  alphaMode: z.enum(["OPAQUE", "BLEND"]).optional(),
});
const node = z.strictObject({
  name: name.optional(),
  mesh: index,
  extras: z.strictObject({ mutinybimId: name, kind: name }).optional(),
});
const mesh = z.strictObject({ name: name.optional(), primitives: table(MAX_PARTS) });
const primitive = z.strictObject({
  attributes: z.strictObject({ POSITION: index, NORMAL: index }),
  indices: index,
  material: index,
  mode: z.literal(4),
});
const accessor = z.strictObject({
  bufferView: index,
  count: z.int().positive().max(6000000),
  componentType: z.literal([5123, 5125, 5126]),
  type: z.enum(["SCALAR", "VEC3"]),
  min: vec3.optional(),
  max: vec3.optional(),
});
const bufferView = z.strictObject({
  buffer: z.literal(0),
  byteOffset: index,
  byteLength: index,
  target: z.literal([34962, 34963]),
});

function refuse() {
  throw new Error("Choose a self-contained geometry-only GLB exported from Mutiny, up to 48 MB.");
}

function read(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) refuse();
  return result.data;
}

export function inspectBuilding(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength > LIMIT || buffer.byteLength < 32) refuse();
  const view = new DataView(buffer);
  const u = (at) => view.getUint32(at, true);
  const jsonSize = u(12);
  const start = 28 + jsonSize;
  if (
    u(0) !== 0x46546c67 ||
    u(4) !== 2 ||
    u(8) !== buffer.byteLength ||
    u(16) !== 0x4e4f534a ||
    jsonSize % 4 ||
    jsonSize > JSON_LIMIT ||
    start > buffer.byteLength ||
    u(start - 4) !== 0x004e4942 ||
    u(start - 8) % 4 ||
    start + u(start - 8) !== buffer.byteLength
  )
    refuse();
  let value;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buffer, 20, jsonSize)),
    );
  } catch {
    refuse();
  }
  const doc = read(manifest, value);
  const size = doc.buffers[0].byteLength;
  if (
    size !== buffer.byteLength - start ||
    doc.scenes[0].nodes.length !== doc.nodes.length ||
    doc.meshes.length !== doc.nodes.length ||
    doc.accessors.length !== doc.bufferViews.length
  )
    refuse();
  for (const row of doc.materials) read(material, row);

  // The writer emits each accessor and its view exactly once in draw order.
  // Requiring that order bounds both work and decoded bytes by the file itself.
  let next = 0,
    offset = 0,
    indices = 0;
  function take(id, isIndex = false) {
    if (id !== next) refuse();
    const a = read(accessor, doc.accessors[id]);
    const span = read(bufferView, doc.bufferViews[id]);
    const width = a.componentType === 5123 ? 2 : 4;
    if (
      a.bufferView !== next++ ||
      span.byteOffset !== offset ||
      offset + span.byteLength > size ||
      span.byteLength !== a.count * width * (isIndex ? 1 : 3) ||
      (isIndex
        ? a.type !== "SCALAR" || a.componentType === 5126 || span.target !== 34963
        : a.type !== "VEC3" || a.componentType !== 5126 || span.target !== 34962)
    )
      refuse();
    const at = start + offset;
    offset += Math.ceil(span.byteLength / 4) * 4;
    if (isIndex) {
      indices += a.count;
      if (indices > 6000000 || a.count % 3) refuse();
      return width === 2 ? new Uint16Array(buffer, at, a.count) : new Uint32Array(buffer, at, a.count);
    }
    const values = new Float32Array(buffer, at, a.count * 3);
    for (const v of values) if (!Number.isFinite(v) || Math.abs(v) > 1e7) refuse();
    return values;
  }
  for (let i = 0; i < doc.nodes.length; i++) {
    if (doc.scenes[0].nodes[i] !== i || read(node, doc.nodes[i]).mesh !== i) refuse();
    for (const row of read(mesh, doc.meshes[i]).primitives) {
      const part = read(primitive, row);
      if (part.material >= doc.materials.length) refuse();
      const positions = take(part.attributes.POSITION);
      if (take(part.attributes.NORMAL).length !== positions.length) refuse();
      const vertices = positions.length / 3;
      for (const vertex of take(part.indices, true)) if (vertex >= vertices) refuse();
    }
  }
  if (next !== doc.accessors.length || offset !== size) refuse();
  return buffer;
}

// A new channel per transfer avoids blocking the pose and chat channel.
// A guest accepts files only from the peer the server has designated for this stage.
export function publishFile(pc, stage, bytes, active, onError) {
  const channel = pc.createDataChannel(stage);
  channel.bufferedAmountLowThreshold = 64 * 1024;
  let offset = 0;
  function push() {
    if (!active()) {
      channel.close();
      return;
    }
    try {
      while (
        channel.readyState === "open" &&
        channel.bufferedAmount < 256 * 1024 &&
        offset < bytes.byteLength
      ) {
        const end = Math.min(offset + 16000, bytes.byteLength);
        channel.send(bytes.slice(offset, end));
        offset = end;
      }
      if (offset === bytes.byteLength) {
        channel.send("done");
        channel.onbufferedamountlow = null;
      }
    } catch {
      channel.close();
      onError();
    }
  }
  let ready = false;
  channel.onmessage = (e) => {
    if (ready || e.data !== "ready") return;
    ready = true;
    channel.send(String(bytes.byteLength));
    push();
  };
  channel.onbufferedamountlow = () => {
    if (ready) push();
  };
  channel.onerror = onError;
}
export function receiveFile(channel, active, onFile, onError) {
  let bytes,
    offset = 0,
    finished = false;
  function finish(error) {
    if (finished) return;
    finished = true;
    channel.onmessage = channel.onclose = channel.onerror = channel.onopen = null;
    bytes = undefined;
    channel.close();
    if (error && active()) onError();
  }
  channel.binaryType = "arraybuffer";
  channel.onmessage = ({ data }) => {
    if (!active()) return finish(false);
    try {
      if (!bytes) {
        if (typeof data !== "string" || !/^[1-9][0-9]{1,7}$/.test(data)) refuse();
        const size = Number(data);
        if (size < 32 || size > LIMIT || size % 4) refuse();
        bytes = new Uint8Array(size);
        return;
      }
      if (data === "done" && offset === bytes.length) {
        const file = inspectBuilding(bytes.buffer);
        finish(false);
        onFile(file);
        return;
      }
      if (
        !(data instanceof ArrayBuffer) ||
        !data.byteLength ||
        data.byteLength > 16000 ||
        offset + data.byteLength > bytes.length
      )
        refuse();
      bytes.set(new Uint8Array(data), offset);
      offset += data.byteLength;
    } catch {
      finish(true);
    }
  };
  channel.onclose = channel.onerror = () => finish(true);
  const ready = () => {
    if (!active()) return finish(false);
    try {
      channel.send("ready");
    } catch {
      finish(true);
    }
  };
  if (channel.readyState === "open") ready();
  else channel.onopen = ready;
}
