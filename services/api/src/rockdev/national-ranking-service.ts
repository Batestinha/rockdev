import {randomUUID} from "node:crypto";
import {z} from "zod";
import {NationalRankingWorkSchema,rockdevDetectorScores,type NationalTrainingSnapshot,type NationalModelReceipt} from "@topomare/rockdev-contracts";
import type {DatabasePool} from "../database.js";
import {NationalTrainingService} from "./national-training-service.js";
import {nationalDigest,NationalDetectorError} from "./national-detector-service.js";
const runnable=`FROM rockdev.national_model_ranking_work w
  JOIN rockdev.national_detector_training_snapshots t ON t.id=w.snapshot_id
  JOIN rockdev.national_detector_profiles p ON p.profile_sha256=t.profile_sha256
  JOIN rockdev.national_source_releases s ON s.manifest_sha256=t.source_manifest_sha256
  JOIN rockdev.national_processing_control control ON control.territory=s.manifest->>'territory'
  WHERE NOT w.suspended AND NOT control.paused AND w.retry_after<=clock_timestamp()
    AND (w.lease_until IS NULL OR w.lease_until<clock_timestamp())
    AND w.snapshot_id=(SELECT a.snapshot_id FROM rockdev.national_model_activations a
      JOIN rockdev.national_detector_training_snapshots selected ON selected.id=a.snapshot_id
      WHERE selected.profile_sha256=t.profile_sha256 ORDER BY a.activated_at DESC,a.id DESC LIMIT 1)
    AND EXISTS(SELECT 1 FROM rockdev.national_detector_candidates c JOIN rockdev.national_detector_jobs j ON j.id=c.job_id
      WHERE j.profile_id=p.id AND j.stage='COMPLETED' AND NOT EXISTS(SELECT 1 FROM rockdev.national_candidate_predictions prediction
        WHERE prediction.snapshot_id=t.id AND prediction.candidate_id=c.id))`;
export class NationalRankingService {
  constructor(private readonly pool:DatabasePool) {}
  async pending() {return (await this.pool.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 ${runnable}) pending`)).rows[0]!.pending;}
  async claim() {
    const c=await this.pool.connect();try{await c.query('BEGIN');
      const row=(await c.query<{snapshot:NationalTrainingSnapshot;snapshot_id:string;id:string}>(`SELECT t.snapshot,w.snapshot_id,p.id ${runnable}
        ORDER BY control.priority DESC,t.created_at FOR UPDATE OF w SKIP LOCKED LIMIT 1`)).rows[0];
      if(!row){await c.query('COMMIT');return;}
      if(await new NationalTrainingService(this.pool).stale(row.snapshot,c)) {
        await c.query('UPDATE rockdev.national_model_ranking_work SET suspended=true WHERE snapshot_id=$1',[row.snapshot_id]);
        await c.query('COMMIT');return;
      }
      const candidates=(await c.query(`SELECT candidate.id "candidateId",candidate.feature_sha256 "featureSha256",candidate.evidence->'terrainChannels' channels
        FROM rockdev.national_detector_candidates candidate JOIN rockdev.national_detector_jobs j ON j.id=candidate.job_id
        WHERE j.profile_id=$1 AND j.stage='COMPLETED' AND NOT EXISTS(SELECT 1 FROM rockdev.national_candidate_predictions prediction
          WHERE prediction.snapshot_id=$2 AND prediction.candidate_id=candidate.id) ORDER BY candidate.id LIMIT 32`,[row.id,row.snapshot_id])).rows;
      const receipt=(await c.query<{receipt:NationalModelReceipt}>('SELECT receipt FROM rockdev.national_detector_models WHERE snapshot_id=$1',[row.snapshot_id])).rows[0]!.receipt;
      const leaseId=randomUUID();await c.query("UPDATE rockdev.national_model_ranking_work SET lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE snapshot_id=$1",[row.snapshot_id,leaseId]);
      const work=NationalRankingWorkSchema.parse({snapshotId:row.snapshot_id,leaseId,model:receipt.model,modelSha256:receipt.modelSha256,candidates});
      await c.query('COMMIT');return work;
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  }
  async publish(input:unknown) {
    const b=z.object({work:NationalRankingWorkSchema,results:z.array(z.object({candidateId:z.string().uuid(),heuristicScore:z.number().min(0).max(1),modelScore:z.number().min(0).max(1),ensembleScore:z.number().min(0).max(1)}).strict()).min(1).max(32)}).strict().parse(input);
    const c=await this.pool.connect();try{await c.query('BEGIN');
      const retained=(await c.query<{receipt:NationalModelReceipt;profileId:string;lease_id:string;valid:boolean}>(`SELECT m.receipt,t.snapshot->'profile'->>'profileId' "profileId",w.lease_id,w.lease_until>clock_timestamp() valid
        FROM rockdev.national_model_ranking_work w JOIN rockdev.national_detector_models m ON m.snapshot_id=w.snapshot_id
        JOIN rockdev.national_detector_training_snapshots t ON t.id=w.snapshot_id WHERE w.snapshot_id=$1 FOR UPDATE OF w`,[b.work.snapshotId])).rows[0];
      if(!retained||nationalDigest(b.work.model)!==retained.receipt.modelSha256||b.work.modelSha256!==retained.receipt.modelSha256)
        throw new NationalDetectorError('ranking_binding','predictions require the activated frozen model');
      const receiptSha=nationalDigest(b),prior=await c.query('SELECT candidate_id FROM rockdev.national_candidate_predictions WHERE snapshot_id=$1 AND receipt_sha256=$2',[b.work.snapshotId,receiptSha]);
      if(prior.rowCount===b.work.candidates.length){await c.query('COMMIT');return {replayed:true};}
      if(!retained.valid||retained.lease_id!==b.work.leaseId)throw new NationalDetectorError('lease_conflict','predictions require the current lease');
      if(new Set(b.work.candidates.map(i=>i.candidateId)).size!==b.work.candidates.length||b.results.length!==b.work.candidates.length)
        throw new NationalDetectorError('ranking_binding','prediction batch identity differs');
      for(const [index,item] of b.work.candidates.entries()) {
        const row=(await c.query<{feature_sha256:string}>(`SELECT candidate.feature_sha256 FROM rockdev.national_detector_candidates candidate
          JOIN rockdev.national_detector_jobs j ON j.id=candidate.job_id WHERE candidate.id=$1 AND j.profile_id=$2`,[item.candidateId,retained.profileId])).rows[0];
        const scores=rockdevDetectorScores(b.work.model,item.channels);
        const actual={candidateId:item.candidateId,heuristicScore:scores.heuristicScore,modelScore:scores.modelScore,ensembleScore:scores.ensembleScore};
        if(row?.feature_sha256!==item.featureSha256||nationalDigest(item.channels)!==item.featureSha256||nationalDigest(actual)!==nationalDigest(b.results[index]))
          throw new NationalDetectorError('ranking_binding','prediction differs from independent evaluation of retained features');
        await c.query(`INSERT INTO rockdev.national_candidate_predictions(snapshot_id,candidate_id,feature_sha256,model_sha256,heuristic_score,model_score,ensemble_score,receipt_sha256)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,[b.work.snapshotId,item.candidateId,item.featureSha256,b.work.modelSha256,actual.heuristicScore,actual.modelScore,actual.ensembleScore,receiptSha]);
      }
      await c.query('UPDATE rockdev.national_model_ranking_work SET lease_id=NULL,lease_until=NULL WHERE snapshot_id=$1',[b.work.snapshotId]);
      await c.query('COMMIT');return {replayed:false};
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  }
}
