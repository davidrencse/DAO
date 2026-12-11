import test from 'node:test'
import assert from 'node:assert/strict'

test('tile worker transfers compact buffers for ordinary and campus buildings', async () => {
  const previousSelf = globalThis.self
  const previousFetch = globalThis.fetch
  let output
  globalThis.self = { postMessage: (message, transfer) => {
    output = structuredClone(message, { transfer })
  } }
  globalThis.fetch = async () => ({ json: async () => ({ b: [
    { h: 200, y: 1980, i: 1, f: 0, p: [[[0, 0, 100, 0, 100, 100, 0, 100]]] },
    { h: 100, y: 1920, i: 2, f: 1, p: [[[200, 0, 300, 0, 300, 100, 200, 100]]] },
  ] }) })
  try {
    await import('./city.worker.ts')
    await self.onmessage({ data: { key: '0_0', url: '/tile.json', registryBins: [2], lod: 1 } })
    for (const value of Object.values(output)) {
      if (ArrayBuffer.isView(value)) assert.equal(value.buffer.byteLength, value.byteLength)
    }
    assert.equal(output.index.length, 30)
    assert.equal(output.nyuIndex.length, 30)
    assert.deepEqual([...output.bins], [1, 2])
    assert.deepEqual([...output.ends], [30, 30])
    assert.equal(output.position.length, 120)
  } finally {
    globalThis.self = previousSelf
    globalThis.fetch = previousFetch
  }
})
