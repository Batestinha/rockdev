export type TerrainSampleStatus = "COMPLETE" | "PARTIAL" | "UNAVAILABLE";
export interface TerrainPointSample {
  status: TerrainSampleStatus;
  coordinate: [number, number];
  elevationMetres?: number;
  sourceId?: string;
  nativeResolutionMetres?: number;
  samplingResolutionMetres?:number;
  verticalDatum?:string;
  surfaceModel?:boolean;
  sourceTitle?:string;
}
export interface TerrainProfileSample {
  status: TerrainSampleStatus;
  sourceId?: string;
  nativeResolutionMetres?: number;
  verticalDatum?:string;
  surfaceModel?:boolean;
  sourceTitle?:string;
  samples: Array<{ distanceMetres: number; elevationMetres?: number;sourceId?:string;sourceVersion?:string;sourceSha256?:string;
    acquiredAt?:string|null;nativeResolutionMetres?:number;samplingResolutionMetres?:number;verticalDatum?:string|null }>;
}
