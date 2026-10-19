// Evaluate selection readiness once per batch, not once per national cell or
// selected 512 m cell. A selected cell intersects at most four 8 km cells.
// floor/ceil preserve positive-area overlap, including negative coordinates and
// exact grid boundaries. The same bounded frontier gates admission and claims.
// Retained raster downloads belong to the old national plan. They must not
// occupy the single network slot after point-cloud activation. Independent
// downloads and unfinished downloads from the current engine stay eligible.
export const scanningCurrentAcquisitionJobSql = (jobId: 'job.id' | 'event.job_id') => `NOT EXISTS (
  SELECT 1 FROM rockdev.national_acquisition_cells superseded_cell
  JOIN rockdev.national_acquisition_plans superseded_plan ON superseded_plan.id=superseded_cell.plan_id
  JOIN rockdev.discovery_processing_policy scanner_policy ON scanner_policy.singleton
  WHERE superseded_cell.acquisition_job_id=${jobId} AND scanner_policy.engine='POINT_CLOUD_V1'
    AND superseded_plan.configuration->>'engine' IS DISTINCT FROM 'POINT_CLOUD_V1'
)`;

export const scanningEligibleAcquisitionIdsCtes = `WITH automatic_frontier AS MATERIALIZED (
  SELECT (r.inputs->>'acquisitionPlanId')::uuid plan_id,f.cell_x,f.cell_y
  FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
  JOIN rockdev.scanning_acquisition_frontier f ON f.revision=c.revision
  JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=f.stage_id
  WHERE s.state='ACTIVE' AND rockdev.scanning_stage_allowed(s.stage_id)
    AND NOT c.paused AND rockdev.discovery_automatic_scanning()
),ready_manual_batches AS MATERIALIZED (
  SELECT b.id,b.inputs->>'acquisitionPlanId' plan_id,
    CASE WHEN b.inputs->>'engine'='POINT_CLOUD_V1' THEN 256 ELSE 0 END halo
  FROM rockdev.scanning_manual_batches b
  WHERE NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
    AND rockdev.scanning_manual_ready(b.id)
),manual_frontier AS MATERIALIZED (
  SELECT DISTINCT b.plan_id,x.cell_x,y.cell_y FROM ready_manual_batches b
  JOIN rockdev.scanning_manual_cells m ON m.request_id=b.id
  CROSS JOIN LATERAL generate_series(floor((m.cell_x*512.0-b.halo)/8000)::int,ceil(((m.cell_x+1)*512.0+b.halo)/8000)::int-1) x(cell_x)
  CROSS JOIN LATERAL generate_series(floor((m.cell_y*512.0-b.halo)/8000)::int,ceil(((m.cell_y+1)*512.0+b.halo)/8000)::int-1) y(cell_y)
  WHERE m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
),eligible_ids AS MATERIALIZED (
  SELECT cell.id FROM rockdev.national_acquisition_cells cell
  WHERE NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
    AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
    AND NOT rockdev.scanning_manual_only()
  UNION
  SELECT cell.id FROM automatic_frontier f JOIN rockdev.national_acquisition_cells cell
    ON cell.plan_id=f.plan_id AND cell.cell_x=f.cell_x AND cell.cell_y=f.cell_y
  UNION
  SELECT cell.id FROM manual_frontier f JOIN rockdev.national_acquisition_cells cell
    ON cell.plan_id::text=f.plan_id AND cell.cell_x=f.cell_x AND cell.cell_y=f.cell_y
)`;
