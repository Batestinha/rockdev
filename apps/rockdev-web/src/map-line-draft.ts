export type MapLineVertex={id:string;coordinate:[number,number];label:string;text?:string;selected?:boolean;drag?:{section:number;vertex:number}};
/** Renderer-only line/handle primitives shared by independent authoring tools. */
export type MapLineDraft={data:GeoJSON.FeatureCollection;vertices:MapLineVertex[];
  onDrag:(section:number,vertex:number,coordinate:[number,number])=>void;
  onSelectVertex?:(index:number,section?:number)=>void};
