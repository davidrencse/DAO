import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { AdaptiveDpr, PerformanceMonitor } from '@react-three/drei'
import { EffectComposer, N8AO, Vignette } from '@react-three/postprocessing'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { useStore } from '../state/store'
import City from './City'
import Terrain from './Terrain'
import CameraRig from './CameraRig'
import HeroBuilding from './HeroBuilding'
import { CampusRegions, DayRouteLayer, Markers } from './Overlays'
import { INDOOR_404 } from '../data/indoor'
import { cameraState } from './cameraState'
import { Projector } from './anchors'

const DAY_BG = '#e6e4df'
const DUSK_BG = '#151a20'

function Environment() {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl)
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = env
    scene.environmentIntensity = 0.35
    return () => { env.dispose(); pmrem.dispose() }
  }, [gl, scene])
  return null
}

function Atmosphere() {
  const dusk = useStore((s) => s.dusk)
  const scene = useThree((s) => s.scene)
  useEffect(() => {
    const c = new THREE.Color(dusk ? DUSK_BG : DAY_BG)
    scene.background = c
    scene.fog = new THREE.Fog(c, 4000, 16000)
  }, [dusk, scene])
  return null
}

function Stats() {
  const gl = useThree((s) => s.gl)
  const frames = useRef(0)
  const last = useRef(performance.now())
  useFrame(() => {
    frames.current++
    const now = performance.now()
    if (now - last.current > 1000) {
      const s = useStore.getState()
      const fps = Math.round((frames.current * 1000) / (now - last.current))
      if (s.perf || Math.abs(fps - s.stats.fps) > 6) s.set({ stats: { ...s.stats, fps, triangles: gl.info.render.triangles, calls: gl.info.render.calls, geometries: gl.info.memory.geometries } })
      frames.current = 0
      last.current = now
    }
  })
  return null
}

function Lights({ sun }: { sun: React.RefObject<THREE.DirectionalLight | null> }) {
  const dusk = useStore((s) => s.dusk)
  const highQuality = useStore((s) => s.stats.fps === 0 || s.stats.fps > 40)
  return (
    <>
      <hemisphereLight args={[dusk ? '#4a5a78' : '#fbf8f2', dusk ? '#14161a' : '#b2aca3', dusk ? 0.55 : 1.25]} />
      <directionalLight
        ref={sun}
        color={dusk ? '#9fb3e0' : '#fff4e6'}
        intensity={dusk ? 0.45 : 2.3}
        castShadow
        shadow-mapSize-width={highQuality ? 4096 : 2048}
        shadow-mapSize-height={highQuality ? 4096 : 2048}
      />
    </>
  )
}

function Effects() {
  const [radius, setRadius] = useState(30)
  const enabled = useStore((s) => s.stats.fps === 0 || s.stats.fps > 28)
  useFrame(() => {
    const target = THREE.MathUtils.clamp(cameraState.distance * 0.012, 2.5, 60)
    if (Math.abs(target - radius) / radius > 0.35) setRadius(Math.round(target * 10) / 10)
  })
  if (!enabled) return null
  return (
    <EffectComposer multisampling={4} enableNormalPass={false}>
      <N8AO halfRes aoRadius={radius} distanceFalloff={radius * 0.4} intensity={2.4} quality="medium" color="#1a1614" />
      <Vignette offset={0.35} darkness={0.35} />
    </EffectComposer>
  )
}

export default function Scene() {
  const registry = useStore((s) => s.registry)
  const meta = useStore((s) => s.meta)
  const sun = useRef<THREE.DirectionalLight>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [degraded, setDegraded] = useState(false)
  const hero = useMemo(() => registry?.buildings.find((b) => b.model.kind === 'hero') ?? null, [registry])
  const heroBins = useMemo(() => hero?.geometry?.parts?.map((p) => p.bin) ?? [], [hero])

  useEffect(() => {
    const c = document.createElement('canvas')
    if (!c.getContext('webgl2')) setFailed('WebGL 2 is not available in this browser, so the 3D campus model cannot render.')
  }, [])

  if (failed) return <div className="webgl-fallback"><p className="eyebrow">Renderer unavailable</p><p>{failed}</p><p>Schedule, hours and facility data remain available in the panels.</p></div>

  return (
    <Canvas
      shadows="percentage"
      dpr={[1, degraded ? 1.25 : 2]}
      camera={{ fov: 36, near: 2, far: 40000, position: [0, 15000, 3000] }}
      gl={{ antialias: false, powerPreference: 'high-performance', stencil: false }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping
        gl.toneMappingExposure = 1.05
        gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); setFailed('The graphics context was lost. Reload to restore the 3D model.') })
      }}
      onPointerMissed={() => useStore.getState().set({ hoveredId: null })}
    >
      <PerformanceMonitor onDecline={() => setDegraded(true)} onIncline={() => setDegraded(false)} />
      <AdaptiveDpr pixelated={false} />
      <Atmosphere />
      <Environment />
      <Lights sun={sun} />
      <CameraRig sun={sun} />
      <Stats />
      <Projector />
      <Suspense fallback={null}>
        {meta && <Terrain />}
        {meta && registry && <City heroBins={heroBins} />}
        {hero && <HeroBuilding building={hero} indoor={INDOOR_404} />}
        <CampusRegions />
        <Markers />
        <DayRouteLayer />
      </Suspense>
      <Effects />
    </Canvas>
  )
}
