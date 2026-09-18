-- Native field creation uses the same bounded candidate identity check as the
-- API. It can read assessments but still cannot write detector policy/results.
GRANT SELECT ON rockdev.discovery_object_assessments,rockdev.discovery_context_assessments TO rockdev_mergin_worker;
CREATE INDEX discovery_candidate_footprint ON rockdev.discovery_candidates USING gist(footprint);
-- A composed candidate policy is a bounded spatial lookup. LLVM compilation
-- of its nested views can cost more than the actual query, even on tiny pages.
ALTER FUNCTION rockdev.discovery_effective_candidate_read(uuid[]) SET jit=off;
