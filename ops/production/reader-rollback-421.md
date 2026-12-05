# Old reader / migration 421 rollback compatibility

This is a deployment bridge based on signed RockDev reader 95ca81ae with exactly
its existing source, public UI, backend reader, SDK 2.15.2 lock, worker and runtime
behavior. It adds the already qualified exact migration 421, ordinary migration
prebuild/verification/readiness checks and exact normal runtime admission for
420/421. No owner, application reader, API/web, dependency, security or writer
flag changes. The 421 index remains valid/ready/live and additive for older code.
After the normal migration has been applied, rollback must retain this
compatible stock operator and target421. The older unmodified 420 release is
only valid before the schema cut. Both source-bound API and web images must be
genuinely built and accepted under this exact bridge source as required by the
normal stock Platform signature; the historical bytes cannot be relabelled.
No ledger manipulation or dropping valid applied index.
