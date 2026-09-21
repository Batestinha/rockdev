-- Numeric characteristic predicates use bounded expression indexes; rows
-- without a recorded measurement intentionally do not enter these indexes.
CREATE INDEX subject_characteristics_highball_height_idx
  ON rockdev.subject_characteristics (((payload->>'heightMetres')::double precision))
  WHERE status='ACTIVE' AND key='HIGHBALL' AND payload ? 'heightMetres';

CREATE INDEX subject_characteristics_tide_height_idx
  ON rockdev.subject_characteristics (((payload->>'maximumUsableHeightMetres')::double precision))
  WHERE status='ACTIVE' AND key='TIDE_DEPENDENT' AND payload ? 'maximumUsableHeightMetres';
