import { partDefinition } from '@permitzip/bim-kernel'
import { catalogObjects, fittingHit, homePose, viewCamera, zoomAt, orbit } from '../src/editor/parts-list/catalog-view'

const part = partDefinition('Pump', {
  typeName: 'Housing', category: 'mechanical_equipment', connectors: [],
  geometry:[
    {kind:'box',size:[600,400,400],center:[0,0,200]},
    {kind:'cylinder',axis:'z',radius:12,height:50,center:[20,20,425]},
    {kind:'extrusion',profile:[[100,0],[200,0],[200,100]],z:400,height:30},
  ],
  typeValues:{}, typeParams:[], instanceParams:[], tagFields:['mark'],
  source:{kind:'builtin', libraryVersion:'test'}, symbol:[],
})
const size = {width:987,height:552}
const home = homePose(part)
test('picking after orbit hits the cap, the profile and the underside in model coordinates', () => {
  const model = catalogObjects(part)
  try {
    for (const pose of [home,orbit(home,195,56),homePose(part,1)]) {
      const cam = viewCamera(pose,size)
      const hit = cam.pick(model.meshes,...cam.project([20,20,450]))!
      expect(hit.index).toBe(1)
      expect(hit.direction[2]).toBeCloseTo(1)
      expect(hit.position[2]).toBeCloseTo(450)
      expect(cam.pick(model.meshes,...cam.project([180,25,430]))!.index).toBe(2)
    }
    const top = viewCamera(home,size)
    const [x,y] = top.project([20,20,450])
    expect(fittingHit(model,top,x,y-10,12)?.position).toEqual([20,20,450])
    expect(fittingHit(model,top,x,y-10,0)?.position).not.toEqual([20,20,450])
    const bottom = viewCamera(orbit(home,0,-140),size)
    const hit = bottom.pick(model.meshes,...bottom.project([0,0,0]))!
    expect(hit.index).toBe(0)
    expect(hit.direction[2]).toBeCloseTo(-1)
    expect(bottom.pick(model.meshes,0,0)).toBeNull()
  } finally { model.dispose() }
})
test('wheel zoom holds its anchor and pan tracks the pointer across a narrow viewport', () => {
  const narrow = {width:414,height:830}
  const cam = viewCamera(home,narrow)
  const [x,y] = cam.project([20,20,450])
  const zoom = viewCamera(zoomAt(home,narrow,0.25,x,y),narrow)
  const projected = zoom.project([20,20,450])
  expect(projected[0]).toBeCloseTo(x)
  expect(projected[1]).toBeCloseTo(y)
  const pan = viewCamera({...home,target:cam.pan(35,-40)},narrow)
  const next = pan.project([20,20,450])
  expect(next[0]).toBeCloseTo(x+35)
  expect(next[1]).toBeCloseTo(y-40)
})
