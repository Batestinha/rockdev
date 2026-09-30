import {ApproachCoordinateSchema,ApproachRecordSchema,RockdevParkingRecordSchema,RockdevSectorAccessPointRecordSchema,
  type ApproachCoordinate,type ApproachRecord} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
type Parking=z.infer<typeof RockdevParkingRecordSchema>;
type Entry=z.infer<typeof RockdevSectorAccessPointRecordSchema>;
function xml(text:string){
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(text))throw Error('This name or note contains a character GPX cannot represent.');
  for(const character of text){const point=character.codePointAt(0)!;
    if(point>=0xd800&&point<=0xdfff)throw Error('This name or note contains an incomplete Unicode character.');}
  return text.replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
}
// XSD decimal forbids exponent notation. Expanding Number's round-trip text
// preserves coordinates, including small offsets, without rounding vertices.
export function approachCoordinateDecimal(value:number){
  if(!Number.isFinite(value))throw Error('GPX coordinates must be finite');
  const text=String(value);if(!/[eE]/u.test(text))return text;
  const [mantissa,exponent]=text.split(/[eE]/u),sign=mantissa!.startsWith('-')?'-':'',unsigned=mantissa!.replace(/^-/u,'');
  const [integer,fraction='']=unsigned.split('.'),digits=integer!+fraction,point=integer!.length+Number(exponent);
  return sign+(point<=0?'0.'+'0'.repeat(-point)+digits:point>=digits.length?digits+'0'.repeat(point-digits.length):digits.slice(0,point)+'.'+digits.slice(point));
}
function attrs(position:ApproachCoordinate){ApproachCoordinateSchema.parse(position);
  if(position[0]===180)throw Error('GPX requires longitude below 180 degrees');
  return `lat="${approachCoordinateDecimal(position[1])}" lon="${approachCoordinateDecimal(position[0])}"`;
}
export function exportApproachGpx(record:ApproachRecord,sectorId:string,parking:Parking,entry:Entry){
  const a=ApproachRecordSchema.parse(record),p=RockdevParkingRecordSchema.parse(parking),e=RockdevSectorAccessPointRecordSchema.parse(entry);
  const owner=a.owners.find(o=>o.sectorId===sectorId&&!o.retiredAt),path=owner&&a.paths.find(p=>p.pathId===owner.pathId&&!p.retiredAt);
  if(a.retiredAt||!path||p.tombstonedAt||e.tombstonedAt||p.parkingId!==a.parkingId||e.accessPointId!==path.entryPointId||e.sectorId!==sectorId||
    path.coordinates[0]![0]!==p.location.coordinates[0]||path.coordinates[0]![1]!==p.location.coordinates[1]||
    path.coordinates.at(-1)![0]!==e.location.coordinates[0]||path.coordinates.at(-1)![1]!==e.location.coordinates[1])
    throw Error('Choose a complete current Sector path with its exact parking and entry point.');
  const waypoint=(position:ApproachCoordinate,name:string)=>`  <wpt ${attrs(position)}><name>${xml(name)}</name></wpt>`;
  const text=['<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="RockDev">',
    `  <metadata><name>${xml(a.name)}</name></metadata>`,waypoint(p.location.coordinates,p.name),waypoint(e.location.coordinates,e.name),
    `  <trk><name>${xml(a.name)}</name>${path.notes?`<desc>${xml(path.notes)}</desc>`:''}<type>walking</type><trkseg>`,
    ...path.coordinates.map(position=>`    <trkpt ${attrs(position)}/>`),'  </trkseg></trk>','</gpx>',''].join('\n');
  const name=a.name.normalize('NFKD').replace(/\p{Mark}/gu,'').replace(/[^a-zA-Z0-9_-]+/gu,'-').replace(/^-+|-+$/gu,'').slice(0,100)||'approach';
  return new File([text],`${name}-${sectorId.slice(0,8)}.gpx`,{type:'application/gpx+xml'});
}
export function parkingDrivingLinks(coordinate:ApproachCoordinate){
  ApproachCoordinateSchema.parse(coordinate);const destination=`${coordinate[1]},${coordinate[0]}`;
  const google=new URL('https://www.google.com/maps/dir/');google.search=new URLSearchParams({api:'1',destination,travelmode:'driving'}).toString();
  const apple=new URL('https://maps.apple.com/');apple.search=new URLSearchParams({daddr:destination,dirflg:'d'}).toString();
  return {google:google.href,apple:apple.href};
}
export function downloadApproachFile(file:File){
  const url=URL.createObjectURL(file),link=document.createElement('a');link.href=url;link.download=file.name;link.hidden=true;
  document.body.append(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
}
export async function shareApproachFile(file:File):Promise<'SHARED'|'DOWNLOADED'|'CANCELLED'>{
  try{if(navigator.share&&navigator.canShare?.({files:[file]})){
    await navigator.share({files:[file]});return 'SHARED';
  }}catch(error){if(error instanceof DOMException&&error.name==='AbortError')return 'CANCELLED';}
  downloadApproachFile(file);return 'DOWNLOADED';
}
