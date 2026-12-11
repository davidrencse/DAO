import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html, Line } from '@react-three/drei'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { loadStreets, type StreetData } from '../data/cityData'
import type { Building } from '../data/types'
import { indoorRoute, type IndoorModel } from '../data/indoor'
import { buildLayout, facadeBoxes, frameToWorld, slabGeometry, toInstanced, type HeroLayout } from './heroGeometry'

const GAP = 11
const UPPER_LIFT = 16

function makeMaterials() {
  const m = {
    brick: new THREE.MeshStandardMaterial({ color: '#a7634c', roughness: 0.92 }),
    stone: new THREE.MeshStandardMaterial({ color: '#d6cfc3', roughness: 0.85 }),
    glass: new THREE.MeshStandardMaterial({ color: '#27313a', roughness: 0.12, metalness: 0.35, envMapIntensity: 1.2 }),
    wall: new THREE.MeshStandardMaterial({ color: '#b98a76', roughness: 0.95 }),
    trim: new THREE.MeshStandardMaterial({ color: '#e2dbcf', roughness: 0.8 }),
    slab: new THREE.MeshStandardMaterial({ color: '#c9c4bb', roughness: 0.9 }),
    finish: new THREE.MeshStandardMaterial({ color: '#efebe4', roughness: 0.85 }),
  }
  Object.values(m).forEach((mat) => { mat.transparent = true; mat.depthWrite = true })
  return m
}

type FloorObj = { group: THREE.Group; facade: THREE.Group; mats: ReturnType<typeof makeMaterials>; offset: number; cut: number; opacity: number }

export default function HeroBuilding({ building, indoor }: { building: Building; indoor: IndoorModel }) {
  const [streets, setStreets] = useState<StreetData | null>(null)
  useEffect(() => { loadStreets().then(setStreets) }, [])
  const selected = useStore((s) => s.selectedId === building.id)
  const exploded = useStore((s) => s.exploded && s.selectedId === building.id)
  const floor = useStore((s) => (s.selectedId === building.id ? s.floor : null))
  const indoorState = useStore((s) => s.indoor)
  const dusk = useStore((s) => s.dusk)
  const root = useRef<THREE.Group>(null!)
  const floorsRef = useRef<FloorObj[]>([])

  const layout: HeroLayout | null = useMemo(() => {
    if (!streets || !building.geometry) return null
    return buildLayout(building.geometry, streets, building.floors?.total ?? 6)
  }, [streets, building])

  const floors = useMemo(() => {
    if (!layout) return []
    return Array.from({ length: layout.floors }, (_, i) => {
      const mats = makeMaterials()
      const group = new THREE.Group()
      const facade = new THREE.Group()
      const inner = new THREE.Group()
      const y0 = layout.levelBase[i]
      facade.position.y = y0
      inner.position.y = -y0
      facade.add(inner)
      const boxes = facadeBoxes(layout, i)
      inner.add(toInstanced(boxes.piers, mats.brick), toInstanced(boxes.stone, mats.stone), toInstanced(boxes.glass, mats.glass), toInstanced(boxes.brickWall, mats.wall), toInstanced(boxes.trim, mats.trim))
      group.add(facade)
      for (const part of layout.parts) {
        const f = part.floors[i]
        const slab = new THREE.Mesh(slabGeometry(part.rings, 0.35), mats.slab)
        slab.position.y = f.y0
        slab.castShadow = slab.receiveShadow = true
        group.add(slab)
        if (i === layout.floors - 1) {
          const roof = new THREE.Mesh(slabGeometry(part.rings, 0.3), mats.slab)
          roof.position.y = f.y1 - 0.3
          roof.castShadow = roof.receiveShadow = true
          group.add(roof)
        }
      }
      return { group, facade, mats, offset: 0, cut: 1, opacity: 1 } as FloorObj
    })
  }, [layout])

  useEffect(() => {
    floorsRef.current = floors
    return () => floors.forEach((f) => {
      f.group.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose() })
      Object.values(f.mats).forEach((m) => m.dispose())
    })
  }, [floors])

  useEffect(() => {
    floors.forEach((f) => {
      f.mats.glass.emissive.set(dusk ? '#ffb46b' : '#000000')
      f.mats.glass.emissiveIntensity = dusk ? 0.55 : 0
    })
  }, [floors, dusk])

  useFrame((_, dt) => {
    const reduced = useStore.getState().reducedMotion
    const k = reduced ? 1 : 1 - Math.exp(-dt * 4.5)
    const facility = building.floors?.facilityLevels ?? 3
    floorsRef.current.forEach((f, i) => {
      const targetOffset = exploded ? (i < facility ? i * GAP : facility * GAP + UPPER_LIFT) : 0
      const isolate = floor !== null && floor !== i
      const targetCut = (exploded || floor !== null) && i < facility ? 0.16 : 1
      const targetOpacity = isolate ? 0.07 : exploded && i >= facility ? 0.22 : 1
      f.offset += (targetOffset - f.offset) * k
      f.cut += (targetCut - f.cut) * k
      f.opacity += (targetOpacity - f.opacity) * k
      f.group.position.y = f.offset
      f.facade.scale.y = Math.max(0.01, f.cut)
      for (const m of Object.values(f.mats)) {
        m.opacity = f.opacity
        m.depthWrite = f.opacity > 0.9
      }
      f.group.visible = f.opacity > 0.02
    })
  })

  const levelY = (i: number) => {
    const facility = building.floors?.facilityLevels ?? 3
    return (layout?.levelBase[i] ?? 0) + 0.45 + (exploded ? (i < facility ? i * GAP : facility * GAP + UPPER_LIFT) : 0)
  }

  const route = useMemo(() => {
    if (!indoorState.target) return null
    return indoorRoute(indoor, 'entrance', indoorState.target, indoorState.accessible)
  }, [indoor, indoorState])

  const showInterior = exploded || floor !== null

  return (
    <group
      ref={root}
      onClick={(e) => { e.stopPropagation(); if (e.delta > 4) return; if (!selected) useStore.getState().select(building.id) }}
      onPointerOver={(e) => { e.stopPropagation(); useStore.getState().set({ hoveredId: building.id }); document.body.style.cursor = 'pointer' }}
      onPointerOut={() => { useStore.getState().set({ hoveredId: null }); document.body.style.cursor = '' }}
    >
      {floors.map((f, i) => <primitive key={i} object={f.group} />)}
      {layout && showInterior && <Interior layout={layout} indoor={indoor} levelY={levelY} floor={floor} highlight={indoorState.target} />}
      {layout && showInterior && route && <RouteLine3D layout={layout} path={route.path} levelY={levelY} />}
    </group>
  )
}

function Interior({ layout, indoor, levelY, floor, highlight }: { layout: HeroLayout; indoor: IndoorModel; levelY: (i: number) => number; floor: number | null; highlight: string | null }) {
  const groups = useRef<THREE.Group[]>([])
  const current = useRef<number[]>([])
  const zones = useMemo(() => indoor.zones.map((z) => {
    const c = frameToWorld(layout.frame, (z.u0 + z.u1) / 2, (z.v0 + z.v1) / 2)
    const yaw = Math.atan2(-layout.frame.U.y, layout.frame.U.x)
    return { ...z, c, yaw, w: z.u1 - z.u0, d: z.v1 - z.v0 }
  }), [indoor, layout])
  const highlightLabel = indoor.nodes.find((n) => n.id === highlight)?.label
  useFrame(() => {
    groups.current.forEach((g, i) => {
      if (!g) return
      const t = levelY(i)
      current.current[i] = current.current[i] === undefined ? t : current.current[i] + (t - current.current[i]) * 0.08
      g.position.y = current.current[i]
    })
  })
  return (
    <>
      {indoor.levels.map((lv) => (
        <group key={lv.index} ref={(g) => { if (g) groups.current[lv.index] = g }} visible={floor === null || floor === lv.index}>
          {zones.filter((z) => z.level === lv.index).map((z, k) => {
            const active = z.label === highlightLabel
            const color = z.kind === 'core' ? '#8d8a86' : z.kind === 'service' ? '#d8cfbf' : active ? '#ff5a1f' : '#b9a6f2'
            return (
              <group key={k} position={[z.c.x, 0, z.c.y]} rotation-y={z.yaw}>
                <mesh position-y={z.kind === 'core' ? 1.2 : 0.12} castShadow>
                  <boxGeometry args={[z.w - 0.3, z.kind === 'core' ? 2.4 : 0.24, z.d - 0.3]} />
                  <meshStandardMaterial color={color} roughness={0.7} transparent opacity={z.kind === 'room' ? 0.85 : 1} />
                </mesh>
                {z.kind !== 'core' && (
                  <Html position={[0, 0.6, 0]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
                    <div className={`zone-label${active ? ' is-active' : ''}`}>{z.label}</div>
                  </Html>
                )}
              </group>
            )
          })}
          <Html position={[frameToWorld(layout.frame, -3, -3).x, 0.3, frameToWorld(layout.frame, -3, -3).y]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
            <div className="level-tag"><span>{String(lv.index + 1).padStart(2, '0')}</span>{lv.label}</div>
          </Html>
        </group>
      ))}
    </>
  )
}

function RouteLine3D({ layout, path, levelY }: { layout: HeroLayout; path: { u: number; v: number; level: number }[]; levelY: (i: number) => number }) {
  const pts = path.flatMap((n, i) => {
    const w = frameToWorld(layout.frame, n.u, n.v)
    const y = levelY(n.level) + 0.6
    const prev = path[i - 1]
    if (prev && prev.level !== n.level) return [new THREE.Vector3(w.x, levelY(prev.level) + 0.6, w.y), new THREE.Vector3(w.x, y, w.y)]
    return [new THREE.Vector3(w.x, y, w.y)]
  })
  const outside = frameToWorld(layout.frame, 15, -7)
  pts.unshift(new THREE.Vector3(outside.x, 0.6, outside.y))
  return (
    <group>
      <Line points={pts} color="#ff5a1f" lineWidth={4} />
      {pts.slice(-1).map((p, i) => (
        <mesh key={i} position={p}>
          <sphereGeometry args={[0.7, 16, 16]} />
          <meshBasicMaterial color="#ff5a1f" />
        </mesh>
      ))}
    </group>
  )
}
