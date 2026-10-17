/** Export positive presence anchors from this application's database only.
 * They deliberately cannot serve as detector footprints or negative labels. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {isAbsolute} from 'node:path';
import pg from 'pg';
const {values}=parseArgs({options:{output:{type:'string'}}});
if(!values.output||!isAbsolute(values.output))throw Error('Use --output with an absolute private artifact path');
const path=process.env.ROCKDEV_DATABASE_URL_FILE;if(!path||!isAbsolute(path))throw Error('ROCKDEV_DATABASE_URL_FILE required');
const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);const stat=await handle.stat();
if(!stat.isFile()||(stat.mode&0o077)||stat.size>4096)throw Error('Use a private bounded database URL file');
const url=(await handle.readFile('utf8')).trim();await handle.close();
const db=new pg.Client({connectionString:url});
try{
  await db.connect();await db.query('BEGIN READ ONLY');await db.query("SET LOCAL statement_timeout='10s'");
  const points=(await db.query(`WITH RECURSIVE ancestors AS(
    SELECT id,parent_id,name,id leaf FROM rockdev.development_place_containers
    UNION ALL SELECT p.id,p.parent_id,p.name,a.leaf FROM ancestors a JOIN rockdev.development_place_containers p ON p.id=a.parent_id)
    SELECT b.id,b.name,b.aggregate_revision,b.geometry_revision,b.parent_place_id,
      ST_AsGeoJSON(b.location)::jsonb location,b.position_source,b.creation_origin,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) ORDER BY a.id) FROM ancestors a WHERE a.leaf=b.parent_place_id),'[]') parents
    FROM rockdev.boulders b WHERE b.place_epoch=2 AND b.location IS NOT NULL AND b.position_source='MANUAL' AND b.creation_origin='DIRECT'
      AND b.originating_candidate_id IS NULL AND b.tombstoned_at IS NULL AND b.archived_at IS NULL
      AND coalesce(b.standalone_lifecycle::text,'POTENTIAL_UNVISITED') NOT IN ('BUSTED','ARCHIVED') AND NOT rockdev.product_place_is_quarantined(NULL,b.id)
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews r WHERE r.place_id=b.id)
    ORDER BY b.id LIMIT 1001`)).rows;
  if(points.length>1000)throw Error('Export a bounded survey cohort before growing this artifact');
  await db.query('COMMIT');
  const result={schemaVersion:1,contract:'rockdev.scanner-field-seeds.v1',exportedAt:new Date().toISOString(),
    owner:'Rockdev field-survey preparation',qualificationEligible:false,
    limitations:['Presence points are not object footprints','Automatic container outlines are not surveyed field extents',
      'Missing detections are not negative labels','Positional accuracy is unknown','Partition geographic survey groups before qualification'],
    positivePresenceAnchors:points.map(p=>({...p,positionalAccuracyMetres:null,objectGeometry:null,scannerDerived:false,qualificationEligible:false})),
    userConfirmedFields:[{id:'figueirinha-galapos',name:'Coast between Praia da Figueirinha and Praia de Galápos'},
      {id:'praia-da-california',name:'Praia da Califórnia sector'},{id:'cabo-de-ares',name:'Cabo de Ares sector'}].map(v=>({...v,
        presence:true,geometry:null,positionalAccuracyMetres:null,provenance:'User confirmation in scanner overhaul discussion',
        exhaustiveInventory:false,qualificationEligible:false}))};
  const out=await open(values.output,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await out.writeFile(JSON.stringify(result,null,2)+'\n');await out.sync();}finally{await out.close();}
  console.log(JSON.stringify({output:values.output,positivePresenceAnchors:points.length,userConfirmedFields:3,qualificationEligible:false}));
}finally{await db.end();}
