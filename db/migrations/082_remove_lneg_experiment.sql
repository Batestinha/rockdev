-- Remove the retired LNEG 1:1M experiment and its dedicated data. Historical
-- migration files remain unchanged so existing deployments can upgrade.
-- Explicit dependencies prevent removal of unrelated detector or map state.

DROP VIEW rockdev.current_lneg_candidate_scores,
          rockdev.current_lneg_training_examples;

DROP TABLE rockdev.lneg_experiment_outbox_v2,
           rockdev.lneg_exposure_audit_v2,
           rockdev.lneg_experimental_scores_v2,
           rockdev.lneg_shadow_experiments_v2,
           rockdev.lneg_training_inputs_v2,
           rockdev.lneg_experiment_outbox,
           rockdev.lneg_experiment_exposure_audit,
           rockdev.lneg_experimental_candidate_scores,
           rockdev.lneg_shadow_experiments,
           rockdev.lneg_candidate_context,
           rockdev.lneg_context_derivation_batches,
           rockdev.lneg_context_features,
           rockdev.lneg_context_feature_batches,
           rockdev.lneg_detector_context_sources;

DROP FUNCTION rockdev.validate_current_lneg_input(),
              rockdev.validate_current_lneg_publication(),
              rockdev.validate_current_lneg_score_insert(),
              rockdev.validate_current_lneg_exposure(),
              rockdev.reject_retired_lneg_write();

DROP TYPE rockdev.lneg_context_feature_kind;
