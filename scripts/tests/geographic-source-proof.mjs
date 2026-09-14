// Read-only qualification of the actual activated Portugal source snapshot.
import {readFile,writeFile} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";
import {join,isAbsolute} from "node:path";
import pg from "pg";
import {DiscoveryNativeRunSchema} from "@topomare/rockdev-contracts";
import {GeographicSearchService} from "../../services/api/src/rockdev/geographic-search-service.ts";
import {discoveryArtificialExclusions} from "../../services/api/src/rockdev/discovery-geology-service.ts";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,output=process.env.ROCKDEV_MAP_BROWSER_ARTIFACTS;
if(!file||!output||!isAbsolute(output))throw Error("Explicit isolated source credential and artifact directory required");
const url=new URL((await readFile(file,"utf8")).trim());
if(url.hostname!=="127.0.0.1"||url.port!=="55487"||url.pathname!=="/rockdev")throw Error("Only the owned discovery fixture database is allowed");
const pool=new pg.Pool({connectionString:url.toString(),max:1,statement_timeout:60000});
try{
  const active=(await pool.query("SELECT snapshot_id,source_sha256,coverage,entry_count FROM rockdev.geographic_search_snapshots WHERE active")).rows[0];
  if(!active||active.coverage.state!=="READY")throw Error("No complete national snapshot is active");
  const service=new GeographicSearchService(pool,{browse:async()=>{throw Error("This proof must not browse Rockdev records");}});
  const results=[];
  for(const [q,territory] of [["Praia da Califórnia","MAINLAND"],["Sesimbra","MAINLAND"],["Funchal","MADEIRA"],
    ["Ponta Delgada","AZORES"],["Porto Santo","MADEIRA"],["Vila do Corvo","AZORES"]]){
    const started=performance.now();
    const found=await service.search(randomUUID(),{q,scope:"GEOGRAPHIC",limit:20});
    const seconds=(performance.now()-started)/1000;
    console.log(JSON.stringify({query:q,state:found.geographic.state,entries:found.geographic.entries.length,seconds}));
    if(found.geographic.state!=="READY"||!found.geographic.entries.some(entry=>entry.territory===territory))throw Error(`Expected national source result is missing: ${q}`);
    results.push({q,territory,seconds,entries:found.geographic.entries.slice(0,5)});
  }
  const townBounds={west:-9.1085,south:38.441,east:-9.096,north:38.450};
  const town=await pool.query(`SELECT kind,coalesce(properties->>'uncertain','false')::boolean uncertain,count(*)::int count
    FROM rockdev.discovery_exclusion_features WHERE snapshot_id=$1 AND ST_Intersects(geometry,ST_MakeEnvelope($2,$3,$4,$5,4326))
    GROUP BY kind,uncertain ORDER BY kind,uncertain`,[active.snapshot_id,townBounds.west,townBounds.south,townBounds.east,townBounds.north]);
  const roadEvidence=await pool.query(`SELECT feature_id,kind,properties->>'sourceEvidence' evidence,
    properties->>'widthMetres' width_metres,properties->'tags'->>'surface' surface,properties->'tags'->>'name' name
    FROM rockdev.discovery_exclusion_features WHERE snapshot_id=$1 AND kind IN ('ROAD_SURFACE','PAVED_AREA')
    AND coalesce(properties->>'uncertain','false')<>'true' AND ST_Intersects(geometry,ST_MakeEnvelope($2,$3,$4,$5,4326))
    ORDER BY feature_id LIMIT 15`,[active.snapshot_id,townBounds.west,townBounds.south,townBounds.east,townBounds.north]);
  if(!town.rows.some(row=>row.kind==="BUILDING"&&!row.uncertain&&row.count>0))throw Error("Town source lacks verified building footprints");
  const beach=[];
  for(const [modality,path] of [["LIDAR","/home/sidecar/rockdev-issued-native-lidar/api-responses.json"],
    ["VISUAL",JSON.parse(await readFile("docs/reference/evidence/discovery-issued-visual-proof.json","utf8")).retainedFiles["api-responses.json"].path]]){
    const bytes=await readFile(path);if(bytes.length>2*1024**2)throw Error("Retained API proof exceeds its bound");
    const detail=JSON.parse(bytes).detail;
    const exclusions=await discoveryArtificialExclusions(pool,detail.footprint,detail.candidateKind,detail.sourceFace,detail.base,detail.location);
    if(exclusions.length)throw Error("The actual detected beach block intersects a current artificial exclusion");
    beach.push({modality,candidateId:detail.candidateId,footprint:detail.footprint,location:detail.location,
      actualApiResponseSha256:createHash("sha256").update(bytes).digest("hex"),exclusions});
  }
  const measuredCandidates=[];
  for(const [modality,path] of [["LIDAR","/home/sidecar/rockdev-issued-native-lidar/discovery/jobs/2161f0ac5d7b9ef484b6931e13b128b6626ae4fbe079990b62ffa151e6d23448/geometry.json"],
    ["VISUAL","/home/sidecar/rockdev-issued-native-visual-container/discovery/jobs/3a95d32afabdcc7287e37b8b39fd9143e46cf35e58b93ddd06163c0301d54a2b/b5445e92428ba1b61c50b7f36f6e6ec807e497f54f3e38003c8fb7c39cbdf1da/visual/result.json"]]){
    const bytes=await readFile(path);if(bytes.length>16*1024**2)throw Error("Retained native candidate proof exceeds its bound");
    const document=JSON.parse(bytes),run=DiscoveryNativeRunSchema.parse(document.run??document),candidates=[];
    if(run.candidates.length>1000)throw Error("Measured-footprint qualification exceeds its bounded sample");
    for(const candidate of run.candidates){
      const exclusions=await discoveryArtificialExclusions(pool,candidate.footprint,candidate.kind,candidate.sourceFace,candidate.base,candidate.location);
      const geometry=candidate.kind==="CLIFF_TO_APRON"&&candidate.sourceFace?candidate.sourceFace:candidate.footprint;
      const overlaps=await pool.query(`SELECT feature_id,kind,properties->>'sourceEvidence' evidence,
        coalesce(properties->>'uncertain','false')::boolean uncertain,
        ST_Area(ST_Intersection(geometry,ST_GeomFromGeoJSON($2))::geography)/greatest(ST_Area(ST_GeomFromGeoJSON($2)::geography),0.01) footprint_fraction
        FROM rockdev.discovery_exclusion_features WHERE snapshot_id=$1 AND ST_Intersects(geometry,ST_GeomFromGeoJSON($2))
        ORDER BY feature_id LIMIT 128`,[active.snapshot_id,JSON.stringify(geometry)]);
      candidates.push({stableKey:candidate.stableKey,kind:candidate.kind,location:candidate.location,footprint:candidate.footprint,
        sourceFace:candidate.sourceFace,base:candidate.base,metrics:candidate.metrics,exclusions,overlaps:overlaps.rows});
    }
    measuredCandidates.push({modality,nativeResultSha256:createHash("sha256").update(bytes).digest("hex"),
      sourceEvidence:run.sourceEvidence,count:candidates.length,rejected:candidates.filter(candidate=>candidate.exclusions.length).length,
      intersecting:candidates.filter(candidate=>candidate.overlaps.length).length,candidates});
  }
  const receipt={passed:true,verifiedAt:new Date().toISOString(),snapshotId:active.snapshot_id,sourceSha256:active.source_sha256,
    counts:active.coverage.counts,entryCount:active.entry_count,results,town:{bounds:townBounds,counts:town.rows,surfaceEvidence:roadEvidence.rows},beach,measuredCandidates,
    scope:"Actual national search, town source footprints, and every retained measured candidate footprint from the issued beach scans assessed with current exclusion code. This does not claim a full town detector evaluation."};
  await writeFile(join(output,"geographic-source-proof.json"),JSON.stringify(receipt,null,2)+"\n",{mode:0o600});
  console.log(JSON.stringify({passed:true,snapshotId:active.snapshot_id,town:town.rows,beach:beach.map(value=>({modality:value.modality,exclusions:value.exclusions})),
    measuredCandidates:measuredCandidates.map(({modality,count,rejected,intersecting})=>({modality,count,rejected,intersecting}))}));
}finally{await pool.end();}
