import { Activity, Cable, Flame, Gauge, Network, PackagePlus, Route, Ruler, Thermometer, Wind, X } from 'lucide-react'
import type { HvacHeatmapMode } from './hvac-heatmap'
import { AIR_CONNECT_WORDS, SIZE_DUCTS_WORDS } from '@permitzip/bim-pack-mechanical/ui'
import { tradeTab } from '../ribbon/trade-tab'
import type { RibbonCommand, RibbonGroup, RibbonTab } from '../ribbon/types'

export interface MechanicalAction {
  readonly run: () => void
  /** Null when it runs; otherwise why not, in the operator's words. */
  readonly blocked: string | null
}

/** The Mechanical tab's actions (built by the Mechanical workflow host). */
export interface MechanicalRibbon {
  readonly routeDuct: MechanicalAction
  readonly placeEquipment: MechanicalAction
  /** Connect › To duct: the selected diffusers, grilles and units into the nearest duct of their system (a preview window, one undo). */
  readonly connectToDuct: MechanicalAction
  /** Analyze › Size ducts: every run of the selected air systems by each system's sizing rule (a preview window, one undo). */
  readonly sizeDucts: MechanicalAction
  /** Diagrams › Air schematic: the live air schematic view, drawn from the model's ducts. */
  readonly airSchematic: MechanicalAction
  /** Diagrams › Hydronic schematic: live closed-loop hydronic piping schematic (`hydronic_schematic`). */
  readonly hydronicSchematic?: MechanicalAction
  /** Diagrams › HVAC system schematic: live coupled air + hydronic + controls cutaway schematic (`hvac_system_schematic`). */
  readonly hvacSystemSchematic?: MechanicalAction
  /** Optional 3D HVAC space & duct color overlays (cooling/heating density, pressurization, velocity, critical path). */
  readonly hvacOverlay3d?: {
    readonly mode: HvacHeatmapMode
    readonly setMode: (mode: HvacHeatmapMode) => void
    readonly blocked: string | null
  }
}

const cmd = (id: string, label: string, icon: RibbonCommand['icon'], description: string, a: MechanicalAction, keywords: readonly string[]): RibbonCommand => ({ id, label, icon, description, keywords: [...keywords], disabledReason: a.blocked, run: a.run, testId: `ribbon-mechanical-${id}` })

/** Mechanical: the same trade tab pattern as Electrical and Plumbing. Ventilation and Kitchen heat join Analyze from the add-on's commands. */
export function mechanicalTab(m: MechanicalRibbon, select: RibbonGroup): RibbonTab {
  return tradeTab({
    id: 'mechanical',
    label: 'Mechanical',
    select,
    create: [
      {
        id: 'mechanical-create',
        label: 'Create',
        commands: [
          cmd('route-duct', 'Route duct', Route, 'Draw duct: supply, return, exhaust, outdoor air. Fittings go in as you turn and branch; rated walls and tight ceilings are checked as you draw', m.routeDuct, ['duct', 'route', 'draw', 'supply', 'return', 'exhaust']),
          cmd('place-equipment', 'Equipment', PackagePlus, 'Place a unit, fan, diffuser or grille from the parts catalog', m.placeEquipment, ['rtu', 'ahu', 'fan', 'diffuser', 'grille', 'register', 'equipment']),
        ],
      },
    ],
    connect: { id: 'mechanical-connect', label: 'Connect', commands: [cmd('connect-to-duct', AIR_CONNECT_WORDS.label, Cable, AIR_CONNECT_WORDS.description, m.connectToDuct, AIR_CONNECT_WORDS.keywords)] },
    analyze: {
      id: 'mechanical-analyze',
      label: 'Analyze',
      commands: [
        cmd('size-ducts', SIZE_DUCTS_WORDS.label, Ruler, SIZE_DUCTS_WORDS.description, m.sizeDucts, SIZE_DUCTS_WORDS.keywords),
        ...(m.hvacOverlay3d
          ? [
              {
                id: 'hvac-overlay-3d',
                label:
                  m.hvacOverlay3d.mode === 'off'
                    ? 'Color Overlays'
                    : m.hvacOverlay3d.mode === 'cooling_density'
                      ? 'Overlay: Cooling'
                      : m.hvacOverlay3d.mode === 'heating_density'
                        ? 'Overlay: Heating'
                        : m.hvacOverlay3d.mode === 'pressurization'
                          ? 'Overlay: Pressure'
                          : m.hvacOverlay3d.mode === 'duct_velocity'
                            ? 'Overlay: Velocity'
                            : 'Overlay: Critical ESP',
                icon: Thermometer,
                description: 'Toggle configurable 2D plan & 3D HVAC color overlays for spaces (cooling/heating load density, pressurization) and ducts (velocity fpm, governing critical-path ESP)',
                keywords: ['heatmap', 'color', 'gradient', 'cooling', 'heating', 'pressurization', 'velocity', 'critical path', 'esp', '3d'],
                disabledReason: m.hvacOverlay3d.blocked,
                pressed: m.hvacOverlay3d.mode !== 'off',
                children: [
                  { id: 'hvac-3d-cooling', label: 'Spaces: Cooling Load Density (Btu/h·ft²)', icon: Thermometer, description: 'False-color thermal gradient of space cooling load intensity', pressed: m.hvacOverlay3d.mode === 'cooling_density', disabledReason: m.hvacOverlay3d.blocked, run: () => m.hvacOverlay3d?.setMode('cooling_density'), testId: 'ribbon-mechanical-hvac-3d-cooling' },
                  { id: 'hvac-3d-heating', label: 'Spaces: Heating Load Density (Btu/h·ft²)', icon: Flame, description: 'False-color thermal gradient of space heating load intensity', pressed: m.hvacOverlay3d.mode === 'heating_density', disabledReason: m.hvacOverlay3d.blocked, run: () => m.hvacOverlay3d?.setMode('heating_density'), testId: 'ribbon-mechanical-hvac-3d-heating' },
                  { id: 'hvac-3d-pressurization', label: 'Spaces: Pressurization (+/- CFM/ft²)', icon: Wind, description: 'Positive (warm), neutral, and negative (cool) space/zone pressure balance with target-conflict highlights', pressed: m.hvacOverlay3d.mode === 'pressurization', disabledReason: m.hvacOverlay3d.blocked, run: () => m.hvacOverlay3d?.setMode('pressurization'), testId: 'ribbon-mechanical-hvac-3d-pressurization' },
                  { id: 'hvac-3d-velocity', label: 'Ducts: Air Velocity (fpm)', icon: Gauge, description: 'Color duct runs by airflow velocity (fpm), flagging high-velocity runs above 1,200 fpm', pressed: m.hvacOverlay3d.mode === 'duct_velocity', disabledReason: m.hvacOverlay3d.blocked, run: () => m.hvacOverlay3d?.setMode('duct_velocity'), testId: 'ribbon-mechanical-hvac-3d-velocity' },
                  { id: 'hvac-3d-critical', label: 'Ducts: Critical Path & Total ESP', icon: Activity, description: 'Highlight the governing highest-resistance duct path determining required fan ESP (in. w.g.)', pressed: m.hvacOverlay3d.mode === 'duct_critical_path', disabledReason: m.hvacOverlay3d.blocked, run: () => m.hvacOverlay3d?.setMode('duct_critical_path'), testId: 'ribbon-mechanical-hvac-3d-critical' },
                  { id: 'hvac-3d-off', label: 'Hide HVAC color overlay', icon: X, description: 'Clear the 3D HVAC space/duct color overlay', pressed: m.hvacOverlay3d.mode === 'off', disabledReason: m.hvacOverlay3d.blocked, run: () => m.hvacOverlay3d?.setMode('off'), testId: 'ribbon-mechanical-hvac-3d-off' },
                ],
                testId: 'ribbon-mechanical-hvac-overlay-3d',
              } satisfies RibbonCommand,
            ]
          : []),
      ],
    },
    documents: [
      {
        id: 'mechanical-diagrams',
        label: 'Diagrams',
        commands: [
          cmd('air-schematic', 'Air schematic', Network, 'Each air system from its unit through the mains and branches to every diffuser, with sizes and airflow, drawn live from the model; click a symbol to select it in the model', m.airSchematic, ['schematic', 'air', 'duct diagram', 'riser', 'cfm', 'diagram']),
          ...(m.hydronicSchematic
            ? [
                cmd(
                  'hydronic-schematic',
                  'Hydronic schematic',
                  Network,
                  'Live closed-loop hydronic piping schematic (CHW, HW, condenser, refrigerant) with plant equipment, pumps, coils, and control interlocks',
                  m.hydronicSchematic,
                  ['hydronic', 'chilled water', 'heating water', 'piping schematic', 'chiller', 'boiler', 'pump', 'diagram'],
                ),
              ]
            : []),
          ...(m.hvacSystemSchematic
            ? [
                cmd(
                  'hvac-system-schematic',
                  'HVAC system schematic',
                  Network,
                  'Live coupled HVAC system schematic unifying air-handler cutaway sections, zone terminals, hydronic central plant, and DDC/VFD controls',
                  m.hvacSystemSchematic,
                  ['hvac', 'system schematic', 'ahu', 'rtu', 'cutaway', 'controls', 'coupled', 'diagram'],
                ),
              ]
            : []),
        ],
      },
    ],
  })
}

const NOTHING = (): void => undefined

/** The Mechanical tab while the Mechanical tools load (or failed): every command off, saying why. */
export function waitingRibbon(reason: string): MechanicalRibbon {
  const off = { run: NOTHING, blocked: reason }
  return { routeDuct: off, placeEquipment: off, connectToDuct: off, sizeDucts: off, airSchematic: off }
}

/** This add-on's tabs by the ids in its `ADDON_UI` (`tabsFrom`). */
export const TABS = { mechanical: mechanicalTab }
