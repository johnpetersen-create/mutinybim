import { meshFileBodies, meshFileOf, meshFilePartModel, modelInForce, PLAY_MODEL_ID, type ModelState } from '@permitzip/bim-kernel'
import { GuestShapes } from '../src/editor/walk/guest-shapes'

const solid = (size: number) => meshFileOf({ positions: Float64Array.from([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) })
const files = [solid(900), solid(700), solid(500)]
const building = (...shown: typeof files) => ({ elements: Object.fromEntries(shown.map((file, i) => [`t${i}`, { id: `t${i}`, kind: 'part_type', definition: { model: meshFilePartModel(file.info) } }])) }) as unknown as ModelState
const has = (file: (typeof files)[number]) => meshFileBodies.has(PLAY_MODEL_ID, file.info.digest)
const reply = (status: number, bytes?: Uint8Array) => ({ ok: status === 200, status, arrayBuffer: async () => Uint8Array.from(bytes ?? []).buffer }) as unknown as Response
const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms))

let shapes: GuestShapes | null = null
let warn: jest.SpyInstance
beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined) })
afterEach(() => { shapes?.dispose(); shapes = null; warn.mockRestore() })

test('shapes wait for the first picture, come one at a time, and are drawn once together', async () => {
  let going = 0, most = 0
  const draw = jest.fn(() => expect(files.every(has)).toBe(true))
  const ask = jest.fn(async (digest: string) => {
    most = Math.max(most, ++going)
    await settle(5)
    going -= 1
    return reply(200, files.find((file) => file.info.digest === digest)!.bytes)
  })
  shapes = new GuestShapes(ask, draw)
  expect(modelInForce()).toBe(PLAY_MODEL_ID)
  shapes.building(building(...files))
  await settle(50)
  expect(ask).not.toHaveBeenCalled()
  shapes.begin()
  await settle(700)
  expect(ask).toHaveBeenCalledTimes(3)
  expect(most).toBe(1)
  expect(draw).toHaveBeenCalledTimes(1)
  // An edit that brings nothing new asks for nothing.
  shapes.building(building(...files))
  await settle(100)
  expect(ask).toHaveBeenCalledTimes(3)
  expect(draw).toHaveBeenCalledTimes(1)
  // Leaving lets go of them.
  shapes.dispose()
  expect(files.some(has)).toBe(false)
  expect(modelInForce()).toBeNull()
})

test('a shape that is refused, or is another file, is never drawn or asked for without end, and gets another chance when the line is back', async () => {
  const [good, bad] = [files[0]!, files[1]!]
  let answer = reply(200, files[2]!.bytes)
  const asked: string[] = []
  const draw = jest.fn()
  shapes = new GuestShapes(async (digest) => { asked.push(digest); return digest === good.info.digest ? reply(200, good.bytes) : answer }, draw)
  shapes.begin()
  shapes.building(building(bad, good))
  await settle(4500)
  expect(asked.filter((digest) => digest === bad.info.digest)).toHaveLength(3)
  expect([has(good), has(bad), draw.mock.calls.length]).toEqual([true, false, 1])
  answer = reply(200, bad.bytes)
  shapes.again()
  await settle()
  expect([has(bad), draw.mock.calls.length]).toEqual([true, 2])
}, 15_000)

test('someone who leaves while a shape is on its way keeps nothing, and nothing is drawn', async () => {
  const arriving = Promise.withResolvers<Response>()
  const draw = jest.fn()
  let signal: AbortSignal | undefined
  shapes = new GuestShapes((_, given) => { signal = given; return arriving.promise }, draw)
  shapes.building(building(files[0]!))
  shapes.begin()
  await settle(150)
  shapes.dispose()
  expect(signal?.aborted).toBe(true)
  arriving.resolve(reply(200, files[0]!.bytes))
  await settle(150)
  expect([has(files[0]!), draw.mock.calls.length]).toEqual([false, 0])
})

test("a part's detailed look isn't loaded with the shapes: the viewer asks for it when somebody comes near", async () => {
  const digest = `sha384:${'a'.repeat(96)}`, asked: string[] = []
  shapes = new GuestShapes(async (wanted) => { asked.push(wanted); return wanted === digest ? reply(200, Uint8Array.of(1, 2)) : reply(200, files[0]!.bytes) }, jest.fn())
  const lamp = { id: 'lamp', kind: 'part_type', definition: { visualAsset: { format: 'glb', uri: 'stored:', digest } } }
  const { elements } = building(files[0]!)
  shapes.building({ elements: { ...elements, lamp } } as unknown as ModelState)
  shapes.begin()
  await settle()
  expect(asked).toEqual([files[0]!.info.digest])
  expect(await shapes.look(digest)).toEqual(Uint8Array.of(1, 2))
  shapes.dispose()
  shapes = new GuestShapes(async () => reply(404), jest.fn())
  await expect(shapes.look(digest)).rejects.toThrow('the server answered 404')
})
