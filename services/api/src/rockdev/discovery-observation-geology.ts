import { GeologicalAssessmentSchema,ROCKDEV_LITHOLOGY_REFERENCE,type DiscoveryObservationRequest,type GeologicalEvidence } from "@topomare/rockdev-contracts";
import { discoveryFail,type DiscoveryDatabase } from "./discovery-support.js";

/** Client map descriptions are reloaded from the geological source, never trusted as object observations. */
export async function verifiedObservationGeology(db:DiscoveryDatabase,actor:string,request:DiscoveryObservationRequest) {
  if(!request.geologicalAssessment)return;
  const input=request.geologicalAssessment;
  const isHuman=(e:GeologicalEvidence)=>e.method!=="MAP_DESCRIPTION"&&e.method!=="INFERRED_PRIOR";
  const contexts=input.contexts.map(c=>({...c,evidence:c.evidence.filter(isHuman)})).filter(c=>c.evidence.length>0);
  const behavior=input.behavior.filter(b=>isHuman(b.evidence)),lithologies=input.lithologies.filter(l=>isHuman(l.evidence));
  const evidence=[...contexts.flatMap(c=>c.evidence),...behavior.map(b=>b.evidence),...lithologies.map(l=>l.evidence)];
  if(!evidence.length)return;
  if(request.method==="FIELD") {
    const photo=(await db.query<{blob_sha256:string}>(`SELECT b.sha256 blob_sha256 FROM rockdev.detector_evidence_photos e JOIN rockdev.media_blobs b ON b.id=e.blob_id
      WHERE e.id=$1 AND e.discovery_object_id=$2 AND e.uploader_user_id=$3`,[request.evidenceId,request.objectId,actor])).rows[0];
    for(const item of evidence)if(!photo||item.method!=="FIELD_OBSERVATION"||item.scope==="UNIT"||
      item.evidenceId!==request.evidenceId||item.sourceId!==`field:${request.evidenceId}`||item.sourceSha256!==photo.blob_sha256||
      item.observedAt!==request.observedAt||item.scaleDenominator!==null)
      discoveryFail("geological_evidence_binding","material observations must bind this verified field photo, object and visit");
  } else if(request.method==="IMAGERY"||request.method==="TERRAIN") {
    const scene=(await db.query<{source_sha256:string;registration:{scene:{sourceId:string}}}>("SELECT source_sha256,registration FROM rockdev.discovery_scenes WHERE id=$1",[request.sceneId])).rows[0];
    for(const item of evidence)if(!scene||item.method!=="REVIEWED_INTERPRETATION"||item.strength==="STRONG"||item.scope==="UNIT"||
      item.evidenceId!==request.sceneId||item.sourceId!==scene.registration.scene.sourceId||item.sourceSha256!==scene.source_sha256)
      discoveryFail("geological_evidence_binding","remote material interpretation must bind its source scene and retain limited strength");
  } else discoveryFail("geological_evidence_binding","desk notes cannot establish material evidence");
  return GeologicalAssessmentSchema.parse({...input,contexts,behavior,lithologies:lithologies.map(item=>({...item,
    treatment:ROCKDEV_LITHOLOGY_REFERENCE.find(rock=>rock.id===item.id)!.treatment}))});
}
