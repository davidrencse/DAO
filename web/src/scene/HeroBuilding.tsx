import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { Line } from '@react-three/drei'
import * as THREE from 'three'
import { useStore } from '../state/store'
import type { Building } from '../data/types'
import { indoorRoute, type IndoorModel } from '../data/indoor'
import { generateInterior } from '../data/interior'
import { loadNeighbors } from '../data/neighborhood'
import { buildLayout, facadeBoxes, frameToWorld, slabGeometry, toInstanced, type HeroLayout } from './heroGeometry'

const BOX = new THREE.BoxGeometry(1, 1, 1)

export const explodeGap = (floors: number) => Math.max(3.2, Math.min(11, 70 / floors))

export function floorTargets(layout: HeroLayout, i: number, s: { exploded: boolean; floor: number | null; inside: boolean }) {
  const gap = explodeGap(layout.floors)
  const offset = s.exploded ? i * gap : 0
  let cut = 1, opacity = 1, facade = 1
  if (s.exploded) cut = 0.22
  if (s.floor !== null && !s.exploded) {
    if (i > s.floor + (s.inside ? 1 : 0)) opacity = 0
    if (s.inside && i === s.floor + 1) facade = 0
    if (i === s.floor && !s.inside) cut = 0.3
  }
  if (s.floor !== null && s.exploded && i !== s.floor) opacity = 0.12
  return { offset, cut, opacity, facade }
}

export const levelY = (layout: HeroLayout, i: number, s: { exploded: boolean }) => layout.levelBase[i] + 0.4 + (s.exploded ? i * explodeGap(layout.floors) : 0)

function makeMaterials(typology: HeroLayout['typology']) {
  const dark = typology !== 'masonry'
  const m = {
    frame: new THREE.MeshStandardMaterial({ color: dark ? '#5d6470' : '#6b717c', roughness: 0.5, metalness: dark ? 0.4 : 0.05 }),
    infill: new THREE.MeshStandardMaterial({ color: typology === 'midcentury' ? '#8f96a3' : '#4b505a', roughness: 0.8 }),
    glass: new THREE.MeshStandardMaterial({ color: '#15171a', roughness: 0.12, metalness: 0.4, emissive: '#c9ccd2', emissiveIntensity: 0.06 }),
    wall: new THREE.MeshStandardMaterial({ color: '#3d424b', roughness: 0.9 }),
    trim: new THREE.MeshStandardMaterial({ color: '#a9b4c6', roughness: 0.6 }),
    slab: new THREE.MeshStandardMaterial({ color: '#8a93a3', roughness: 0.85 }),
  }
  Object.values(m).forEach((mat) => { mat.transparent = true })
  return m
}

type FloorObj = { group: THREE.Group; facade: THREE.Group; mats: ReturnType<typeof makeMaterials>; offset: number; cut: number; opacity: number; facadeOp: number }

export default function HeroBuilding({ building }: { building: Building }) {
  const [layout, setLayout] = useState<HeroLayout | null>(null)
  const exploded = useStore((s) => s.exploded)
  const floor = useStore((s) => s.floor)
  const inside = useStore((s) => s.inside)
  const indoorState = useStore((s) => s.indoor)
  const room = useStore((s) => s.room)
  const dusk = useStore((s) => s.dusk)
  const interior = useStore((s) => s.interior)
  const floorsRef = useRef<FloorObj[]>([])
  const hoverFloor = useRef<number | null>(null)

  useEffect(() => {
    let alive = true
    const g = building.geometry
    if (!g) return
    const own = new Set((g.parts ?? [{ bin: g.bin }]).map((p) => p.bin))
    const floors = building.floors?.total ?? g.floors ?? Math.max(1, Math.round(g.heightM / 3.8))
    loadNeighbors(building.x, building.z, own).then((neighbors) => {
      if (!alive) return
      const l = buildLayout(g, neighbors, floors)
      setLayout(l)
      useStore.getState().set({ heroLayout: l, interior: generateInterior(building, l) })
    })
    return () => { alive = false; useStore.getState().set({ heroLayout: null, interior: null }) }
  }, [building])

  const floors = useMemo(() => {
    if (!layout) return []
    return Array.from({ length: layout.floors }, (_, i) => {
      const mats = makeMaterials(layout.typology)
      const group = new THREE.Group()
      group.userData.floor = i
      const facade = new THREE.Group()
      const inner = new THREE.Group()
      facade.position.y = layout.levelBase[i]
      inner.position.y = -layout.levelBase[i]
      facade.add(inner)
      const boxes = facadeBoxes(layout, i)
      inner.add(toInstanced(boxes.frame, mats.frame, BOX), toInstanced(boxes.infill, mats.infill, BOX), toInstanced(boxes.glass, mats.glass, BOX), toInstanced(boxes.wall, mats.wall, BOX), toInstanced(boxes.trim, mats.trim, BOX))
      group.add(facade)
      for (const part of layout.parts) {
        const f = part.floors[i]
        if (!f) continue
        const slab = new THREE.Mesh(slabGeometry(part.rings, 0.35), mats.slab)
        slab.position.y = f.y0
        group.add(slab)
        const outline = new THREE.LineSegments(new THREE.EdgesGeometry(slab.geometry, 30), new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7 }))
        outline.position.y = f.y0
        group.add(outline)
        if (i === part.floors.length - 1) {
          const roof = new THREE.Mesh(slabGeometry(part.rings, 0.4), mats.slab)
          roof.position.y = f.y1 - 0.4
          roof.castShadow = roof.receiveShadow = true
          group.add(roof)
        }
      }
      return { group, facade, mats, offset: 0, cut: 1, opacity: 1, facadeOp: 1 } as FloorObj
    })
  }, [layout])

  useEffect(() => {
    floorsRef.current = floors
    return () => floors.forEach((f) => {
      f.group.traverse((o) => {
        if ((o instanceof THREE.Mesh || o instanceof THREE.LineSegments) && o.geometry !== BOX) o.geometry.dispose()
        if (o instanceof THREE.InstancedMesh) o.dispose()
        if (o instanceof THREE.LineSegments) {
          const materials = Array.isArray(o.material) ? o.material : [o.material]
          materials.forEach((m) => m.dispose())
        }
      })
      Object.values(f.mats).forEach((m) => m.dispose())
    })
  }, [floors])

  useEffect(() => {
    floors.forEach((f) => {
      f.mats.glass.emissiveIntensity = dusk ? 0.2 : 0.06
    })
  }, [floors, dusk])

  useFrame((_, dt) => {
    if (!layout) return
    const k = useStore.getState().reducedMotion ? 1 : 1 - Math.exp(-dt * 5)
    const s = { exploded, floor, inside }
    floorsRef.current.forEach((f, i) => {
      const t = floorTargets(layout, i, s)
      f.offset += (t.offset - f.offset) * k
      f.cut += (t.cut - f.cut) * k
      f.opacity += (t.opacity - f.opacity) * k
      f.facadeOp += (t.facade - f.facadeOp) * k
      f.group.position.y = f.offset
      f.facade.scale.y = Math.max(0.01, f.cut)
      f.facade.visible = f.facadeOp > 0.03
      const hovered = hoverFloor.current === i
      for (const [name, m] of Object.entries(f.mats)) {
        m.opacity = f.opacity * (name === 'slab' ? 1 : f.facadeOp) * (name === 'glass' && inside && i === floor ? 0.25 : 1)
        m.depthWrite = m.opacity > 0.9
      }
      f.mats.slab.emissive.set(hovered ? '#ffffff' : '#000000')
      f.mats.slab.emissiveIntensity = hovered ? 0.18 : 0
      f.group.visible = f.opacity > 0.02
    })
  })

  const route = useMemo(() => (interior && indoorState.target ? indoorRoute(interior, 'entrance', indoorState.target, indoorState.accessible) : null), [interior, indoorState])

  const floorOf = (e: ThreeEvent<PointerEvent | MouseEvent>) => {
    let o: THREE.Object3D | null = e.object
    while (o && o.userData.floor === undefined) o = o.parent
    return o ? (o.userData.floor as number) : null
  }

  if (!layout) return null
  const showInterior = exploded || floor !== null

  return (
    <group
      onPointerMove={(e) => { e.stopPropagation(); hoverFloor.current = floorOf(e); document.body.style.cursor = 'pointer' }}
      onPointerOut={() => { hoverFloor.current = null; document.body.style.cursor = '' }}
      onClick={(e) => {
        e.stopPropagation()
        if (e.delta > 4) return
        const f = floorOf(e)
        if (f === null) return
        const s = useStore.getState()
        s.set({ floor: f, exploded: false, inside: false, room: null })
        s.fly({ kind: 'building', id: building.id, floor: f })
      }}
      onDoubleClick={(e) => {
        e.stopPropagation()
        const f = floorOf(e)
        if (f === null) return
        const s = useStore.getState()
        s.set({ floor: f, exploded: false, inside: true })
        s.fly({ kind: 'inside', id: building.id, floor: f })
      }}
    >
      {floors.map((f, i) => <primitive key={i} object={f.group} />)}
      {showInterior && interior && <Interior layout={layout} interior={interior} floor={floor} exploded={exploded} inside={inside} room={room} highlight={indoorState.target} />}
      {showInterior && route && <RouteLine3D layout={layout} path={route.path} exploded={exploded} />}
    </group>
  )
}

function Interior({ layout, interior, floor, exploded, inside, room, highlight }: { layout: HeroLayout; interior: IndoorModel; floor: number | null; exploded: boolean; inside: boolean; room: string | null; highlight: string | null }) {
  const groups = useRef<THREE.Group[]>([])
  const current = useRef<number[]>([])
  const yaw = Math.atan2(-layout.frame.U.y, layout.frame.U.x)
  const highlightLabel = interior.nodes.find((n) => n.id === highlight)?.label
  const visible = (l: number) => (floor === null ? exploded && l < 40 : l === floor)
  useFrame(() => {
    groups.current.forEach((g, i) => {
      if (!g) return
      const t = levelY(layout, i, { exploded })
      current.current[i] = current.current[i] === undefined ? t : current.current[i] + (t - current.current[i]) * 0.12
      g.position.y = current.current[i]
    })
  })
  const wallH = inside ? 2.9 : 0.5
  return (
    <>
      {interior.levels.map((lv) => (
        <group key={lv.index} ref={(g) => { if (g) groups.current[lv.index] = g }} visible={visible(lv.index)}>
          {visible(lv.index) && interior.zones.filter((z) => z.level === lv.index).map((z, k) => {
            const c = frameToWorld(layout.frame, (z.u0 + z.u1) / 2, (z.v0 + z.v1) / 2)
            const active = z.label === highlightLabel || z.label === room
            const isCore = z.kind === 'core'
            const color = active ? '#f4f5f7' : isCore ? '#2a2c30' : z.kind === 'service' ? '#5c5f66' : '#8c9097'
            return (
              <group key={k} position={[c.x, 0, c.y]} rotation-y={yaw}>
                <mesh position-y={(isCore ? 2.6 : wallH) / 2} castShadow receiveShadow
                  onClick={(e) => { if (isCore) return; e.stopPropagation(); useStore.getState().set({ room: z.label }) }}>
                  <boxGeometry args={[Math.max(0.5, z.u1 - z.u0 - 0.2), isCore ? 2.6 : wallH, Math.max(0.5, z.v1 - z.v0 - 0.2)]} />
                  <meshStandardMaterial color={color} roughness={0.75} transparent opacity={inside && !isCore ? 0.55 : 1} />
                </mesh>
              </group>
            )
          })}
        </group>
      ))}
    </>
  )
}

function RouteLine3D({ layout, path, exploded }: { layout: HeroLayout; path: { u: number; v: number; level: number }[]; exploded: boolean }) {
  const pts = path.flatMap((n, i) => {
    const w = frameToWorld(layout.frame, n.u, n.v)
    const y = levelY(layout, n.level, { exploded }) + 0.8
    const prev = path[i - 1]
    if (prev && prev.level !== n.level) return [new THREE.Vector3(w.x, levelY(layout, prev.level, { exploded }) + 0.8, w.y), new THREE.Vector3(w.x, y, w.y)]
    return [new THREE.Vector3(w.x, y, w.y)]
  })
  const outside = frameToWorld(layout.frame, path[0]?.u ?? 0, (path[0]?.v ?? 0) - 7)
  pts.unshift(new THREE.Vector3(outside.x, 0.6, outside.y))
  return (
    <group>
      <Line points={pts} color="#ffffff" lineWidth={5} />
      <mesh position={pts[pts.length - 1]}>
        <sphereGeometry args={[0.6, 16, 16]} />
        <meshBasicMaterial color="#ffffff" />
      </mesh>
    </group>
  )
}
