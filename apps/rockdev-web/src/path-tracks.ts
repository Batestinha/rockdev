import {PathTrackSchema,type PathTrack,type PathSource,type PathSectionMetadata} from '@topomare/rockdev-contracts';
import type {LocationFix} from './map-location-service.js';
export function newPathTrack(origin:'GPS'|'GPX',source:PathSource):PathTrack{return {schemaVersion:1,trackId:crypto.randomUUID(),origin,createdAt:new Date().toISOString(),status:origin==='GPS'?'RECORDING':'FINISHED',segments:[],source};}
export function appendTrackFix(track:PathTrack,fix:LocationFix):PathTrack{
 if(track.status!=='RECORDING')return track;
 const next=structuredClone(track),previous=next.segments.at(-1)?.fixes.at(-1),at=new Date(fix.timestamp).toISOString();
 if(previous?.timestamp===at&&previous.coordinate[0]===fix.coordinate[0]&&previous.coordinate[1]===fix.coordinate[1])return track;
 if(next.segments.reduce((n,s)=>n+s.fixes.length,0)>=100000)throw Error('Recording reached its limit. Finish this track and start another.');
 if(!next.segments.length||previous?.timestamp&&(fix.timestamp-Date.parse(previous.timestamp)>30000||fix.timestamp<Date.parse(previous.timestamp)))next.segments.push({reason:next.segments.length?'GAP':'START',fixes:[]});
 next.segments.at(-1)!.fixes.push({coordinate:fix.coordinate,timestamp:at,accuracyMetres:fix.accuracy,elevationMetres:null});return PathTrackSchema.parse(next);
}
export async function importGpx(file:File,ownRecording:boolean):Promise<PathTrack>{
 if(file.size>16*1024**2)throw Error('Choose a GPX file smaller than 16 MB.');
 const bytes=await file.arrayBuffer(),text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 if(/<!DOCTYPE|<!ENTITY/iu.test(text))throw Error('GPX files with document types or entities are not supported.');
 const doc=new DOMParser().parseFromString(text,'application/xml');if(doc.querySelector('parsererror')||doc.documentElement.localName!=='gpx')throw Error('This is not a valid GPX file.');
 const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
 const source:PathSource={sourceId:ownRecording?'own-gps':'imported-gpx',edition:ownRecording?'original':sha,kind:'GPX',permission:ownRecording?'ALLOWED':'UNKNOWN',recordedAt:new Date().toISOString()};
 const track=newPathTrack('GPX',source);track.originalFileSha256=sha;
 for(const element of Array.from(doc.getElementsByTagNameNS('*','trkseg'))){
  const fixes=Array.from(element.getElementsByTagNameNS('*','trkpt')).map(point=>{
   const time=point.getElementsByTagNameNS('*','time')[0]?.textContent,ele=point.getElementsByTagNameNS('*','ele')[0]?.textContent;
   if(!point.hasAttribute('lon')||!point.hasAttribute('lat'))throw Error('A GPX point has no coordinates.');
   return {coordinate:[Number(point.getAttribute('lon')),Number(point.getAttribute('lat'))] as [number,number],timestamp:time?new Date(time).toISOString():null,
    elevationMetres:ele?Number(ele):null,accuracyMetres:null};
  });
  // GPX producers do not consistently create a trkseg on a recording pause.
  // Retain every fix but never bridge a known time gap or a reversed clock.
  for(const fix of fixes){const previous=track.segments.at(-1)?.fixes.at(-1);
   const gap=previous?.timestamp&&fix.timestamp&&(Date.parse(fix.timestamp)-Date.parse(previous.timestamp)>30000||Date.parse(fix.timestamp)<Date.parse(previous.timestamp));
   if(fix===fixes[0]||gap)track.segments.push({reason:fix===fixes[0]?'IMPORT':'GAP',fixes:[]});
   track.segments.at(-1)!.fixes.push(fix);
  }
 }
 if(!track.segments.length)throw Error('The GPX file has no recorded track segments.');
 if(track.segments.reduce((n,s)=>n+s.fixes.length,0)>100000)throw Error('Import at most 100,000 recorded points.');
 return PathTrackSchema.parse(track);
}
export function trackSection(track:PathTrack,index:number,first:number,last:number,observerUserId:string){
 const segment=track.segments[index];if(!segment||first<0||last>=segment.fixes.length||last<=first)throw Error('Select at least two points from one continuous track segment.');
 const fixes=segment.fixes.slice(first,last+1),date=fixes.find(p=>p.timestamp)?.timestamp?.slice(0,10);
 const metadata:PathSectionMetadata={schemaVersion:1,segmentId:crypto.randomUUID(),revision:1,classification:'UNVERIFIED',sources:[track.source],
  evidence:{method:track.origin,observerUserId,trackId:track.trackId,trackSegment:index,...(date?{surveyedAt:date}:{}),notes:'',photoIds:[]},attributes:{},derivedFrom:[]};
 return {mode:'FREE' as const,coordinates:fixes.map(f=>f.coordinate),path:metadata};
}
