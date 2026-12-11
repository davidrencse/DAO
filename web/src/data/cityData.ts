export type LandData = { land: { boro: string; r: number[][] }[]; parks: { name: string; kind: string; r: number[][] }[] }
export type StreetData = { s: { t: number; w: number; n?: string; p: number[]; y?: number[] }[]; towers: { name: string; a: number[]; b: number[]; h: number; deck: number }[] }

let land: Promise<LandData> | null = null
let streets: Promise<StreetData> | null = null

export const loadLand = () => (land ??= fetch('/data/land.json').then((r) => r.json()))
export const loadStreets = () => (streets ??= fetch('/data/streets.json').then((r) => r.json()))
