'use client'

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Color, DirectionalLight, HemisphereLight, Plane, Scene, Vector3, WebGLRenderer } from 'three'
import { resolveConnectors, type PartTypeDefinition as Definition } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { CatalogGrips } from './CatalogGrips'
import type { Axis } from './catalog-dimensions'
import { catalogObjects, fittingHit, homePose, orbit, viewCamera, zoomAt, type CameraPose } from './catalog-view'
import { placeOnSurface, type Hit, type Point } from './catalog-surface'
import { moveSolid } from './transform-solid'
import { portLayout } from '../part-editor/port-layout'
import { renderSoftware } from './catalog-raster'

interface Props {
  def: Definition
  solid?: number
  port?: number
  placing: boolean
  snapMm: number
  onDimension: (axis: Axis) => void
  select: (kind: 'solid' | 'port', index: number) => void
  clear: () => void
  update: (patch: Partial<Definition>) => void
  add: (tool: string, position?: Point, normal?: Point, hit?: Hit, tolerance?: number) => void
}
export type ViewCommands = {
  rotate: (step: number) => void
  flip: () => void
  zoom: (factor: number) => void
  fit: (index?: number) => void
}
type Gesture = {
  id: number
  x: number
  y: number
  pose: CameraPose
  hit: Hit | null
  mode: 'orbit' | 'pan' | 'move' | 'port'
  index?: number
  moved?: boolean
}
type Preview = {
  label: string
  index?: number
  destination?: ReturnType<typeof placeOnSurface>
  delta?: Point
}
const blue = new Color('#3985fa')
const teal = new Color('#08b9ad')
const zero: Point = [0,0,0]

export const CatalogViewport = forwardRef<ViewCommands, Props>(function CatalogViewport(
  {def, solid, port, placing, select, clear, update, snapMm, onDimension, add}, ref,
) {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<WebGLRenderer | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const software = useRef<CanvasRenderingContext2D | null>(null)
  const [size,setSize] = useState({width:800,height:540})
  const [pose,setPose] = useState(() => homePose(def))
  const [preview,setPreview] = useState<Preview | null>(null)
  const [cursor,setCursor] = useState('grab')
  const camera = useMemo(() => viewCamera(pose,size),[pose,size])
  const model = useMemo(() => {
    const model = catalogObjects(def)
    const scene = new Scene()
    const key = new DirectionalLight(0xfff7ed,1.85)
    key.position.set(4,-5,8)
    scene.add(new HemisphereLight(0xffffff,0xd3e1f7,1.85),key,...model.meshes)
    return {...model, scene}
  }, [def])
  const ports = useMemo(() => resolveConnectors(def),[def])
  // Undo or redo can put a different port or solid at the held index.
  // Clear the gesture before another pointer event can edit the new draft.
  useLayoutEffect(() => {
    if (gesture.current) reset()
  },[def])
  useEffect(() => () => model.dispose(),[model])
  useImperativeHandle(ref,() => ({
    rotate(step) {
      setPose(p => ({...p,yaw:p.yaw+step*Math.PI/2}))
    },
    flip() { setPose(p => ({...p,pitch:-p.pitch})) },
    zoom(factor) { setPose(p => zoomAt(p,size,factor)) },
    fit(index) { setPose(homePose(def,index)) },
  }),[def,size])

  useLayoutEffect(() => {
    if (!host.current || !canvas.current || typeof ResizeObserver === 'undefined') return
    const gl = typeof WebGL2RenderingContext === 'undefined' ? null : canvas.current.getContext('webgl2',{alpha:true,antialias:true})
    if (gl) renderer.current = new WebGLRenderer({canvas:canvas.current,context:gl,alpha:true,antialias:true})
    else software.current = canvas.current.getContext('2d')
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width && entry.contentRect.height) {
        const {width,height} = entry.contentRect
        setSize({width,height})
      }
    })
    observer.observe(host.current)
    return () => { observer.disconnect(); renderer.current?.dispose(); renderer.current = null; software.current = null }
  },[])
  useLayoutEffect(() => {
    const r = renderer.current
    if (software.current) {
      software.current.canvas.width = Math.round(size.width)
      software.current.canvas.height = Math.round(size.height)
    }
    if (!r) return
    r.setPixelRatio(Math.min(2,devicePixelRatio))
    r.setSize(size.width,size.height,false)
  },[size])
  useLayoutEffect(() => {
    model.objects.forEach(({mesh,base},i) => {
      mesh.material.color.copy(base)
      if (i === solid) mesh.material.color.lerp(blue,0.4)
      if (preview?.destination && i === preview.index) mesh.material.color.lerp(teal,0.5)
      mesh.position.set(...(preview?.delta && i === preview.index ? preview.delta : zero))
    })
    if (software.current) renderSoftware(software.current,model,camera)
    renderer.current?.render(model.scene,camera.cam)
  },[camera,model,preview,solid])
  useEffect(() => {
    const el = host.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      if (gesture.current) return
      const rect = el.getBoundingClientRect()
      const dy = e.deltaY*(e.deltaMode ? 16 : 1)
      setPose(p => zoomAt(p,size,Math.exp(Math.min(1,Math.max(-1,dy*0.0015))),e.clientX-rect.left,e.clientY-rect.top))
    }
    function cancel(e: KeyboardEvent) {
      if (!gesture.current || e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setPose(gesture.current.pose)
      reset()
    }
    el.addEventListener('wheel',wheel,{passive:false})
    window.addEventListener('keydown',cancel,true)
    return () => { el.removeEventListener('wheel',wheel); window.removeEventListener('keydown',cancel,true) }
  },[size])

  function reset() {
    gesture.current = null
    setPreview(null)
    setCursor('grab')
  }
  function viewport(): HTMLDivElement {
    if (!host.current) throw new Error('The 3D view has closed.')
    return host.current
  }
  function local(e: {clientX:number;clientY:number}): [number,number] {
    const rect = viewport().getBoundingClientRect()
    return [e.clientX-rect.left,e.clientY-rect.top]
  }
  function start(e: PointerEvent, index?: number) {
    if (gesture.current || !e.isPrimary) return
    e.preventDefault()
    const [x,y] = local(e)
    const hit = placing ? fittingHit(model,camera,x,y,e.altKey || !snapMm ? 0 : 12) : camera.pick(model.meshes,x,y)
    const mode = e.shiftKey || e.button !== 0 ? 'pan' : index != null ? 'port' :
      hit && solid === hit.index && !e.ctrlKey ? 'move' : 'orbit'
    viewport().focus({preventScroll:true})
    viewport().setPointerCapture(e.pointerId)
    gesture.current = {mode,id:e.pointerId,x,y,pose,hit,index}
    if (mode === 'port' && index != null) select('port',index)
    setCursor(mode === 'pan' || mode === 'move' ? 'move' : 'grabbing')
  }
  function track(e: PointerEvent, g: Gesture): Preview | null {
    const [x,y] = local(e)
    const dx = x-g.x, dy = y-g.y
    if (!g.moved && Math.hypot(dx,dy) < 3) return null
    g.moved = true
    const snap = !e.altKey && snapMm
    if (g.mode === 'port') {
      const hit = fittingHit(model,camera,x,y,snap ? 12 : 0)
      // Undo can remove the connection while it is held. The drag then finds no target.
      const connector = g.index === undefined ? undefined : def.connectors[g.index]
      const destination = hit && connector && placeOnSurface(def,connector,hit,snap || 0,9*camera.mmPerPixel)
      return {index:hit?.index,destination,label:destination?.label ?? 'Move onto a surface · Release to cancel'}
    }
    if (g.mode === 'move' && g.hit) {
      const origin = new Vector3(...g.hit.position)
      const plane = new Plane().setFromNormalAndCoplanarPoint(new Vector3(...g.hit.direction),origin)
      const next = camera.ray(x,y).ray.intersectPlane(plane,new Vector3())
      if (!next) return null
      const delta = next.sub(origin).toArray().map(n => snap ? Math.round(n/snap)*snap : +n.toFixed(3)) as Point
      return {index:g.hit.index,delta,label:'Move · '+delta.map((n,i) => n ? 'XYZ'[i]+' '+(+n.toFixed(2))+' mm' : '').filter(Boolean).join(' · ')}
    }
    if (g.mode === 'pan') setPose({...g.pose,target:viewCamera(g.pose,size).pan(dx,dy)})
    else setPose(orbit(g.pose,dx,dy))
    return null
  }
  const {spotFor} = portLayout(size)
  return <div ref={host} data-testid="catalog-viewport" tabIndex={-1} className="relative size-full touch-none overflow-hidden rounded-lg outline-none select-none"
    style={{cursor:placing ? 'crosshair' : cursor}} onContextMenu={e => e.preventDefault()}
    onPointerCancel={reset} onLostPointerCapture={e => { if (gesture.current?.id === e.pointerId) reset() }}
    onPointerMove={e => {
      const g = gesture.current
      if (g?.id === e.pointerId) setPreview(track(e,g))
      else if (!g && e.target === canvas.current) {
        const hit = camera.pick(model.meshes,...local(e))
        setCursor(hit ? hit.index === solid ? 'move' : 'pointer' : 'grab')
      }
    }}
    onPointerUp={e => {
      const g = gesture.current
      if (!g || g.id !== e.pointerId) return
      const change = track(e,g)
      reset()
      if (!g.moved) {
        if (g.mode === 'orbit') {
          if (placing && port != null && g.hit) {
            const connector = def.connectors[port]
            const dest = connector && placeOnSurface(def,connector,g.hit,e.altKey ? 0 : snapMm,9*camera.mmPerPixel)
            if (dest) {
              const connectors = def.connectors.slice()
              connectors[port] = dest.connector
              update({connectors})
            }
          } else if (g.hit) select('solid',g.hit.index)
          else clear()
        }
      } else if (change?.destination && g.index !== undefined) {
        const connectors = def.connectors.slice()
        connectors[g.index] = change.destination.connector
        update({connectors})
      } else if (change?.delta?.some(Boolean) && change.index !== undefined) update(moveSolid(def,change.index,change.delta))
    }}
    onDrop={e => {
      const data = e.dataTransfer.getData('text/plain')
      if (!data.startsWith('part:')) return
      e.preventDefault()
      e.stopPropagation()
      const hit = fittingHit(model,camera,...local(e),e.altKey || !snapMm ? 0 : 12)
      if (hit) add(data.slice(5),hit.position,hit.direction,hit,e.altKey ? 0 : 9*camera.mmPerPixel)
    }}>
    <canvas className="block size-full" ref={canvas} aria-label="3D part · Drag to orbit, Shift-drag to pan, scroll to zoom"
      onPointerDown={e => start(e)} onDoubleClick={() => setPose(homePose(def))} />
    {solid != null && !preview && <CatalogGrips key={solid} def={def} index={solid} snapMm={snapMm} project={camera.project}
      width={size.width} height={size.height} update={update} onDimension={onDimension} />}
    {ports.map((c,i) => {
      const active = port === i
      const target = active && preview?.destination || c
      const [x,y] = camera.project(target.position)
      const marker = active && preview ? {left:x,top:y} : spotFor({left:x,top:y})
      const shifted = marker.left !== x || marker.top !== y
      const ahead = (k: Axis) => target.position[k]+target.direction[k]*camera.mmPerPixel*34
      const [nx,ny] = camera.project([ahead(0),ahead(1),ahead(2)])
      return <div key={c.id} className={'group absolute -translate-x-1/2 -translate-y-1/2 '+(active ? 'z-30' : 'z-20 hover:z-40')} style={{...marker,pointerEvents:placing ? 'none' : undefined}}>
        {shifted && <svg className="pointer-events-none absolute left-1/2 top-1/2 size-px overflow-visible">
          <line x2={x-marker.left} y2={y-marker.top} stroke="currentColor" strokeWidth={1.5}/>
          <circle cx={x-marker.left} cy={y-marker.top} r={2} fill="currentColor"/>
        </svg>}
        {active && !shifted && <svg className="pointer-events-none absolute left-1/2 top-1/2 size-px overflow-visible">
          <path d="M0 0 H34 m-6 -5 6 5 -6 5" stroke="#2563eb" strokeWidth={2.5} fill="none" transform={'rotate('+Math.atan2(ny-y,nx-x)*180/Math.PI+')'} />
        </svg>}
        <Button type="button" variant="ghost" size="icon-sm" data-testid={'catalog-port-'+i} aria-label={'Move '+c.label} aria-pressed={active}
          onPointerDown={e => start(e,i)} onClick={() => select('port',i)}
          className="relative grid size-7 cursor-grab touch-none place-items-center rounded-full p-0 hover:bg-transparent active:cursor-grabbing">
          <span className={'size-4 rounded-full border-2 border-white shadow-md group-hover:scale-125 '+(active ? 'bg-info-600 ring-4 ring-info-500/35' : 'bg-slate-600')} />
        </Button>
        <span className={'pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow '+(active ? '' : 'hidden group-hover:block group-focus-within:block ')+(ny>y ? 'bottom-full' : 'top-full')}>
          {c.label}{active && preview ? ' · '+preview.label : ''}
        </span>
      </div>
    })}
    {placing && <div className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-md bg-slate-900 px-3 py-2 text-white">Click a face to place {port != null && def.connectors[port]?.label} · Esc to cancel</div>}
    {preview?.delta && <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md bg-slate-900 px-3 py-2 text-white">{preview.label}</div>}
  </div>
})
