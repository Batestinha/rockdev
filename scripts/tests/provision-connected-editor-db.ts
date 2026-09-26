/** Bind a disposable native Drawpile fixture to real Rockdev photo, problem and launch rows. */
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {spawnSync} from "node:child_process";
import {readFile,writeFile,stat} from "node:fs/promises";
import {resolve} from "node:path";
import pg from "pg";
import {RockdevPhotoService,type RockdevMediaGateway} from "../../services/api/src/rockdev/photo-service.js";
import {DrawpileExternalAuthService,DrawpileTokenSigner} from "../../services/api/src/drawpile-auth-service.js";
import {decodeCanonicalImage} from "@topomare/rockdev-pixel-decoder";

const [root,file,prefix="connected"]=process.argv.slice(2);
if(!root || !file || !root.startsWith("/tmp/") || !file.startsWith("/tmp/")){
  throw new Error("usage: tsx scripts/tests/provision-connected-editor-db.ts /tmp/fixture-root /tmp/database-url-file [fixture-prefix]");
}
assert.match(prefix,/^[a-z][a-z0-9-]{0,20}$/u);
assert.equal((await stat(file)).mode&0o077,0,"database credential must be private");
const url=(await readFile(file,"utf8")).trim();
const parsed=new URL(url);
assert.equal(parsed.hostname,"127.0.0.1");
assert(["55487","55488","55489"].includes(parsed.port));
assert.equal(parsed.pathname,"/rockdev");
const pool=new pg.Pool({connectionString:url,max:4});
const actor=randomUUID();
const signer=new DrawpileTokenSigner(await readFile(`${root}/signing-key`),"rockdev-development");
const identity=new DrawpileExternalAuthService(pool,signer,{group:"rockdev-drawers",
  origin:"https://rockdevdraw.topomare.de"});
const alias=(await identity.identity(actor)).username;

function command(args:string[]){
  const result=spawnSync("node",args,{cwd:resolve("."),encoding:"utf8",maxBuffer:4*1024*1024});
  assert.equal(result.status,0,result.stderr||result.stdout);
  return result.stdout.trim();
}
const fixtures=[];
try{
  for(const name of [`${prefix}-chromium`,`${prefix}-firefox`]){
    const directory:string=`${root}/${name}`;
    const seedDirectory=`${root}/${name}-seed`;
    command(["--import","tsx","scripts/tests/create-scoped-editor-photo.mjs",seedDirectory]);
    const bytes:Buffer=await readFile(`${seedDirectory}/photo.png`);
    const metadata=JSON.parse(await readFile(`${seedDirectory}/metadata.json`,"utf8"));
    const decoded=await decodeCanonicalImage(bytes,1_000_000);
    const sha256:string=createHash("sha256").update(bytes).digest("hex");
    assert.equal(sha256,metadata.backgroundBlobSha256);
    assert.equal(decoded.canonicalPixelSha256,metadata.backgroundPixelSha256);
    const boulder=randomUUID();
    await pool.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
      position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,$2,'DIRECT',$3,2,
      ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,
    [boulder,`Connected ${name}`,actor]);
    const gateway:RockdevMediaGateway={
      authorizeUpload:async()=>({uploadUrl:"https://media.invalid/fixture",uploadMethod:"PUT",requiredHeaders:{}}),
      finalizeUpload:async()=>({objectKey:`sha256/${sha256.slice(0,2)}/${sha256}`,
        sha256,byteSize:bytes.length,mimeType:"image/png",width:metadata.width,height:metadata.height,
        canonicalPixelSha256:decoded.canonicalPixelSha256,pixelDecoderSha256:"c".repeat(64),
        verifiedAt:new Date().toISOString()}),
      authorizeRead:async()=>({url:"https://media.invalid/fixture",expiresAt:new Date(Date.now()+60_000).toISOString()}),
    };
    const service=new RockdevPhotoService(pool,{check:async()=>({allowed:true})} as never,gateway);
    const upload=await service.createUploadIntent(actor,boulder,{mutationId:randomUUID(),fileName:"synthetic.png",
      byteSize:bytes.length,mimeType:"image/png",sha256,width:metadata.width,height:metadata.height,
      capturedAt:new Date().toISOString()});
    const photo=await service.completeUpload(actor,upload.uploadId,{});
    const drawing=await service.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:decoded.canonicalPixelSha256});
    const lines=[];
    for(const problemName of ["North arete","Other line"]){
      lines.push(await service.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),
        problemName,description:"Synthetic native route",observedAt:new Date().toISOString(),characteristics:[]}));
    }
    const bound=(await pool.query<{background_blob_id:string}>(
      "SELECT background_blob_id FROM rockdev.drawing_documents WHERE id=$1",[drawing.drawingDocumentId])).rows[0];
    assert(bound);
    const binding={drawingDocumentId:drawing.drawingDocumentId,photoId:photo.photoId,
      backgroundBlobId:bound.background_blob_id,problems:lines.map((line,index)=>({lineId:line.lineId,
        semanticLayerId:line.semanticLayerId,stableCode:line.stableCode,
        name:index===0?"North arete":"Other line"}))};
    const bindingPath=`${root}/${name}-binding.json`;
    await writeFile(bindingPath,JSON.stringify(binding),{mode:0o600});
    command(["--import","tsx","scripts/tests/create-scoped-editor-photo.mjs",directory,bindingPath]);
    command(["scripts/tests/provision-scoped-editor-local.mjs",root,name,bindingPath]);
    const native=JSON.parse(await readFile(`${directory}/routes.json`,"utf8"));
    await pool.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
      drawpile_session_ulid=$2,drawpile_photo_layer_id=1 WHERE id=$1`,
    [drawing.drawingDocumentId,native.drawpileSessionUlid]);
    for(const item of native.problems)await pool.query(
      "UPDATE rockdev.topo_lines SET drawpile_layer_id=$2 WHERE id=$1",[item.problemId,item.layerId]);
    const verified=(await pool.query<{sha256:string;canonical_pixel_sha256:string;object_key:string}>(`
      SELECT blob.sha256,photo.canonical_pixel_sha256,blob.object_key
      FROM rockdev.protected_photos photo JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
      WHERE photo.id=$1`,[photo.photoId])).rows[0];
    assert.deepEqual(verified,{sha256,canonical_pixel_sha256:decoded.canonicalPixelSha256,
      object_key:`sha256/${sha256.slice(0,2)}/${sha256}`});
    fixtures.push({name,boulderId:boulder,photoId:photo.photoId,drawingDocumentId:drawing.drawingDocumentId,
      problemIds:lines.map(line=>line.lineId),sessionUlid:native.drawpileSessionUlid,
      protectedObjectSha256:sha256,pixelSha256:decoded.canonicalPixelSha256});
  }
  await writeFile(`${root}/${prefix}-fixture.json`,JSON.stringify({actor,alias,fixtures},null,2)+"\n",{mode:0o600});
  process.stdout.write(JSON.stringify({actor,alias,fixtures})+"\n");
}finally{await pool.end();}
