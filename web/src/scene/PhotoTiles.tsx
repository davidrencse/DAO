import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { TilesRenderer } from '3d-tiles-renderer'
import { GLTFExtensionsPlugin, ReorientationPlugin, TileCompressionPlugin } from '3d-tiles-renderer/plugins'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { ORIGIN } from '../geo'
import { useStore } from '../state/store'

const RAD = Math.PI / 180
const GEOID_NYC = -32.5

const proxyPlugin = () => ({
  name: 'DAO_PROXY',
  preprocessURL(uri: string | URL) {
    const url = new URL(String(uri), location.origin)
    if (url.hostname === 'tile.googleapis.com' || url.pathname.startsWith('/v1/3dtiles')) {
      url.searchParams.delete('key')
      return `${location.origin}/gtiles${url.pathname}${url.search}`
    }
    return String(uri)
  },
})

export default function PhotoTiles({ visible }: { visible: boolean }) {
  const camera = useThree((s) => s.camera)
  const gl = useThree((s) => s.gl)
  const tiles = useMemo(() => {
    const t = new TilesRenderer(`${location.origin}/gtiles/v1/3dtiles/root.json`)
    const draco = new DRACOLoader().setDecoderPath('/draco/')
    t.registerPlugin(proxyPlugin())
    t.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }))
    t.registerPlugin(new TileCompressionPlugin())
    t.registerPlugin(new ReorientationPlugin({ lat: ORIGIN.lat * RAD, lon: ORIGIN.lon * RAD, height: GEOID_NYC, recenter: true }))
    t.errorTarget = 10
    t.addEventListener('load-tile-set', () => {
      const attributions = t.getAttributions().map((a) => String(a.value)).filter(Boolean)
      useStore.getState().set({ photoAttribution: [...new Set(['Google', ...attributions])].join(' · ') })
    })
    return t
  }, [])

  useEffect(() => {
    tiles.setCamera(camera)
    tiles.setResolutionFromRenderer(camera, gl)
    return () => { tiles.deleteCamera(camera) }
  }, [tiles, camera, gl])

  useEffect(() => () => tiles.dispose(), [tiles])

  useFrame(() => {
    tiles.group.visible = visible
    if (!visible) return
    camera.updateMatrixWorld()
    tiles.setResolutionFromRenderer(camera, gl)
    tiles.update()
  })

  return <primitive object={tiles.group} />
}
