'use client'

import { Blend, Box, ChevronDown, FileBox, FlipHorizontal2, Grid2x2, Layers, Move3D, Spline, Stamp } from 'lucide-react'
import { Button } from '../../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import type { BodyTool } from '../parts-list/catalog-sketch'

export const bodyTools = [
  {id:'sweep',label:'Sweep',icon:Spline,hint:'Follow a path with a profile'},
  {id:'loft',label:'Loft',icon:Layers,hint:'Blend a series of sections'},
  {id:'transition',label:'Transition',icon:Blend,hint:'Connect two rectangular openings'},
  {id:'pattern',label:'Pattern',icon:Grid2x2,hint:'Repeat shapes in a line or circle'},
  {id:'mirror',label:'Mirror',icon:FlipHorizontal2,hint:'Reflect shapes across a plane'},
  {id:'import',label:'Import body',icon:FileBox,hint:'Reference a GLB, glTF or OBJ file'},
] as const

export function MoreShapes({disabled,onChoose}:{disabled:boolean;onChoose:(tool:BodyTool|'motion'|'symbol')=>void}) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button size="sm" variant="outline" className="gap-1 px-2 text-xs" disabled={disabled}><Box />More shapes<ChevronDown /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="w-64">
      {[...bodyTools, {id:'motion',label:'Motion',icon:Move3D,hint:'Group moving parts and add joints'} as const,
        {id:'symbol',label:'Symbols',icon:Stamp,hint:'Draw or choose a plan symbol'} as const].map(({id,label,icon:Icon,hint}) =>
        <DropdownMenuItem key={id} onSelect={() => onChoose(id)} className="gap-3">
          <Icon /><span className="flex flex-col"><strong className="font-medium">{label}</strong><span className="text-xs opacity-75">{hint}</span></span>
        </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
}
