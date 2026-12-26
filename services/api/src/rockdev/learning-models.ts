// The regional models in use. Kept apart from the service that makes them, because the lead assessment reads them.
import type {PoolClient} from 'pg';
import {LearningModelSchema,type LearningModel} from '@topomare/rockdev-contracts';

/** The models in use, by region and detector ("region|detector@version"). The newest activation decides; one without a model means the detector's own rules. */
export async function activeLearningModels(db:Pick<PoolClient,'query'>):Promise<Map<string,{sha256:string;model:LearningModel}>>{
  const rows=(await db.query<{region_id:string;detector:string;model_sha256:string|null;model:unknown}>(`SELECT DISTINCT ON(a.region_id,a.detector) a.region_id,a.detector,a.model_sha256,m.model
    FROM rockdev.regional_learning_activations a LEFT JOIN rockdev.regional_learning_models m ON m.model_sha256=a.model_sha256 ORDER BY a.region_id,a.detector,a.seq DESC`)).rows;
  return new Map(rows.filter(row=>row.model_sha256).map(row=>[`${row.region_id}|${row.detector}`,{sha256:row.model_sha256!,model:LearningModelSchema.parse(row.model)}]));
}
