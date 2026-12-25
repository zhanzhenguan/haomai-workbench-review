export interface VideoDedupPerturbations {cropZoom: boolean; mirror: boolean; colorAdjust: boolean; speed: boolean}
export interface DecorationPackLayer {asset: string; x: number; y: number; width: number; mode: "overlay" | "screen"; loop: boolean; opacity: number}
export interface DecorationPackScheme {id: string; layers: DecorationPackLayer[]}
export interface DecorationPackManifest {schemaVersion: 1; name: string; canvas: {width: number; height: number}; schemes: DecorationPackScheme[]}
