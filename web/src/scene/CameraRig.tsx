import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { CameraControls } from '@react-three/drei'
import CameraControlsImpl from 'camera-controls'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { CAMPUS_VIEWS } from '../geo'
import { cameraState } from './cameraState'
import { shared } from './cityMaterial'

const OVERVIEW_TARGET = new THREE.Vector3(250, 0, -600)
const PERSPECTIVE_FOV = 36
const ISO_FOV = 11

export const controlsHandle: { current: CameraControls | null } = { current: null }

export default function CameraRig({ sun }: { sun: React.RefObject<THREE.DirectionalLight | null> }) {
  const controls = useRef<CameraControls>(null!)
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera
  const scene = useThree((s) => s.scene)
  const regress = useThree((s) => s.performance.regress)
  const intent = useStore((s) => s.intent)
  const registry = useStore((s) => s.registry)
  const dayRoute = useStore((s) => s.dayRoute)
  const fovRef = useRef(PERSPECTIVE_FOV)
  const saved = useRef(false)

  useEffect(() => {
    const c = controls.current
    if (!c || !registry) return
    const smooth = !useStore.getState().reducedMotion
    c.smoothTime = intent.kind === 'reveal' ? 1.6 : 0.85
    const iso = useStore.getState().iso
    const fovScale = iso ? Math.tan((PERSPECTIVE_FOV * Math.PI) / 360) / Math.tan((ISO_FOV * Math.PI) / 360) : 1
    const look = (target: THREE.Vector3, distance: number, azimuth: number, polar: number, animate = smooth) => {
      const d = distance * fovScale
      const pos = new THREE.Vector3().setFromSphericalCoords(d, polar, azimuth).add(target)
      return c.setLookAt(pos.x, pos.y, pos.z, target.x, target.y, target.z, animate)
    }
    switch (intent.kind) {
      case 'reveal': {
        look(OVERVIEW_TARGET, 15000, 0.35, 0.05, false)
        const t = setTimeout(() => look(OVERVIEW_TARGET, 8200, 0.62, 0.92, smooth), 350)
        return () => clearTimeout(t)
      }
      case 'nyc':
        look(new THREE.Vector3(4200, 0, -1800), 36000, 0.5, 0.78)
        break
      case 'overview':
        look(OVERVIEW_TARGET, 8200, 0.62, 0.92)
        break
      case 'campus': {
        const v = CAMPUS_VIEWS[intent.campus]
        look(new THREE.Vector3(v.target[0], 0, v.target[1]), v.distance, c.azimuthAngle, intent.campus === 'brooklyn' ? 0.72 : 0.88)
        break
      }
      case 'building': {
        const b = registry.byId.get(intent.id)
        if (!b) break
        if (useStore.getState().level !== 'building' || !saved.current) { c.saveState(); saved.current = true }
        c.minDistance = 20
        const h = b.geometry?.heightM ?? 20
        const layout = useStore.getState().heroLayout
        const r = layout ? Math.max(layout.frame.u1 - layout.frame.u0, layout.frame.v1 - layout.frame.v0) / 2 : 25
        const exploded = useStore.getState().exploded
        const floor = intent.floor
        const span = exploded && layout ? h + layout.floors * Math.max(3.2, Math.min(11, 70 / layout.floors)) : h
        const radius = Math.hypot(r, span / 2)
        const dist = Math.max(90, radius / Math.sin((PERSPECTIVE_FOV * Math.PI) / 360) * 1.9)
        const y = floor != null && layout ? layout.levelBase[floor] + 2 : span * 0.5
        look(new THREE.Vector3(b.x, y, b.z), floor != null ? Math.max(80, r * 4.2) : dist, c.azimuthAngle, floor != null ? 0.62 : 1.08)
        break
      }
      case 'inside': {
        const b = registry.byId.get(intent.id)
        const layout = useStore.getState().heroLayout
        if (!b || !layout) break
        const f = layout.frame
        const y = layout.levelBase[intent.floor] + 1.65
        const from = f.origin.clone().addScaledVector(f.U, f.u0 + 2.5).addScaledVector(f.V, f.v0 + 2.5)
        const to = f.origin.clone().addScaledVector(f.U, (f.u0 + f.u1) / 2).addScaledVector(f.V, (f.v0 + f.v1) / 2)
        c.minDistance = 0.5
        c.setLookAt(from.x, y, from.y, to.x, y - 0.4, to.y, smooth)
        break
      }
      case 'restore': {
        c.minDistance = 20
        if (saved.current) { c.reset(smooth); saved.current = false }
        break
      }
      case 'route': {
        const r = useStore.getState().dayRoute
        if (!r) break
        const legs = r.activeLeg != null ? [r.legs[r.activeLeg]] : r.legs
        const box = new THREE.Box3()
        legs.forEach((l) => l?.route.points.forEach(([x, yy, z]) => box.expandByPoint(new THREE.Vector3(x, yy, z))))
        if (box.isEmpty()) break
        box.expandByScalar(60)
        c.fitToBox(box, smooth, { paddingTop: 80, paddingBottom: 120, paddingLeft: 380, paddingRight: 420 })
        break
      }
    }
  }, [intent, registry])

  const heroLayout = useStore((s) => s.heroLayout)
  useEffect(() => {
    const s = useStore.getState()
    if (heroLayout && s.selectedId && !s.inside) s.fly({ kind: 'building', id: s.selectedId, floor: s.floor })
  }, [heroLayout])

  useEffect(() => { if (dayRoute && intent.kind === 'route') useStore.getState().fly({ kind: 'route' }) }, [dayRoute?.activeLeg])

  const inside = useStore((st) => st.inside)
  useEffect(() => {
    const c = controls.current
    if (!c) return
    controlsHandle.current = c
    const A = CameraControlsImpl.ACTION
    c.mouseButtons.left = inside ? A.ROTATE : A.SCREEN_PAN
    c.mouseButtons.right = A.ROTATE
    c.mouseButtons.middle = A.DOLLY
    c.mouseButtons.wheel = A.DOLLY
    c.touches.one = inside ? A.TOUCH_ROTATE : A.TOUCH_TRUCK
    c.touches.two = A.TOUCH_DOLLY_ROTATE
    c.touches.three = A.TOUCH_TRUCK
    c.azimuthRotateSpeed = inside ? -0.4 : 0.6
    c.polarRotateSpeed = inside ? -0.4 : 0.6
  }, [inside])

  useEffect(() => {
    const held = new Set<string>()
    const down = (e: KeyboardEvent) => { if (!(e.target as HTMLElement)?.closest('input,textarea')) held.add(e.key.toLowerCase()) }
    const up = (e: KeyboardEvent) => held.delete(e.key.toLowerCase())
    let raf = 0
    const tick = () => {
      const c = controls.current
      if (c && held.size) {
        const step = Math.max(2, c.distance * 0.012)
        if (held.has('w') || held.has('arrowup')) c.forward(step, false)
        if (held.has('s') || held.has('arrowdown')) c.forward(-step, false)
        if (held.has('a') || held.has('arrowleft')) c.truck(-step, 0, false)
        if (held.has('d') || held.has('arrowright')) c.truck(step, 0, false)
        if (held.has('q')) c.rotate(0.02, 0, false)
        if (held.has('e')) c.rotate(-0.02, 0, false)
        if (held.has('r')) c.rotate(0, -0.015, false)
        if (held.has('f')) c.rotate(0, 0.015, false)
        if (held.has('=') || held.has('+')) c.dolly(c.distance * 0.02, false)
        if (held.has('-')) c.dolly(-c.distance * 0.02, false)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', () => held.clear())
    return () => { cancelAnimationFrame(raf); window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea')) return
      if (e.key === 'Escape') {
        const s = useStore.getState()
        if (s.inside) { s.set({ inside: false }); s.fly({ kind: 'building', id: s.selectedId!, floor: s.floor }) }
        else if (s.floor !== null) { s.set({ floor: null }); s.fly({ kind: 'building', id: s.selectedId! }) }
        else if (s.exploded) s.set({ exploded: false })
        else if (s.inside) { s.set({ inside: false }); s.fly({ kind: 'building', id: s.selectedId!, floor: s.floor }) }
        else if (s.selectedId) s.select(null)
        else { s.set({ campus: null, level: 'city' }); s.fly({ kind: 'overview' }) }
      }
      if (e.key === 'P') useStore.getState().set({ perf: !useStore.getState().perf })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useFrame((_, dt) => {
    const c = controls.current
    if (!c) return
    const s = useStore.getState()
    const targetFov = s.iso ? ISO_FOV : PERSPECTIVE_FOV
    if (Math.abs(fovRef.current - targetFov) > 0.01) {
      const prev = fovRef.current
      const next = s.reducedMotion ? targetFov : prev + (targetFov - prev) * (1 - Math.exp(-dt * 3.5))
      const ratio = Math.tan((prev * Math.PI) / 360) / Math.tan((next * Math.PI) / 360)
      fovRef.current = Math.abs(next - targetFov) < 0.02 ? targetFov : next
      camera.fov = fovRef.current
      c.dollyTo(c.distance * ratio, false)
      camera.updateProjectionMatrix()
    }
    c.getTarget(cameraState.target)
    const effective = c.distance * Math.tan((camera.fov * Math.PI) / 360) / Math.tan((PERSPECTIVE_FOV * Math.PI) / 360)
    cameraState.distance = effective
    cameraState.position.copy(camera.position)
    const near = Math.max(0.5, c.distance * 0.004)
    if (Math.abs(camera.near - near) / near > 0.2) { camera.near = near; camera.far = Math.max(30000, c.distance * 6); camera.updateProjectionMatrix() }
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.near = effective * 1.6 + 1500
      scene.fog.far = effective * 4.5 + 9000
    }
    const light = sun.current
    if (light) {
      const span = THREE.MathUtils.clamp(2 ** Math.ceil(Math.log2(Math.max(150, effective * 0.85))), 128, 8192)
      const cam = light.shadow.camera as THREE.OrthographicCamera
      const texel = (span * 2) / light.shadow.mapSize.width
      const t = cameraState.target
      const sx = Math.round(t.x / texel) * texel, sz = Math.round(t.z / texel) * texel
      if (cam.right !== span || light.target.position.x !== sx || light.target.position.z !== sz) {
        light.position.set(sx + span * 0.55, span * 1.1 + 200, sz + span * 0.75)
        light.target.position.set(sx, 0, sz)
        light.target.updateMatrixWorld()
        if (cam.right !== span) {
          cam.left = cam.bottom = -span
          cam.right = cam.top = span
          cam.near = 1
          cam.far = span * 4 + 600
          cam.updateProjectionMatrix()
          light.shadow.bias = -0.0005
          light.shadow.normalBias = texel * 0.6
        }
      }
    }
    const b = s.selectedId ? s.registry?.byId.get(s.selectedId) : null
    const isolate = 0
    if (b) shared.uFocus.value.set(b.x, b.z)
    shared.uIsolate.value += (isolate - shared.uIsolate.value) * (s.reducedMotion ? 1 : 1 - Math.exp(-dt * 3))
    shared.uIsolateRadius.value = b ? Math.max(150, (b.geometry?.heightM ?? 20) * 3.5) : 150
    shared.uDusk.value += ((s.dusk ? 1 : 0) - shared.uDusk.value) * (s.reducedMotion ? 1 : 1 - Math.exp(-dt * 2))
    shared.uNyu.value = s.layers.lots ? 1 : 0
  })

  return (
    <CameraControls
      ref={controls}
      onChange={() => regress()}
      makeDefault
      minDistance={20}
      maxDistance={60000}
      maxPolarAngle={Math.PI * 0.46}
      dollySpeed={0.6}
      draggingSmoothTime={0.12}
      dollyToCursor
    />
  )
}
