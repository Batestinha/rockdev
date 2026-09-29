# Map-pack worker admission

The scheduler supplies `TOPOMARE_WORK_QUANTUM_SECONDS` when it admits the
one-shot map-pack worker. The worker uses that allowance for successive file
checkpoints instead of returning to the shared queue after every file.

The allowance is capped at 780 seconds with a 60-second shutdown reserve, and
at most 64 checkpoints run per admission. The worker yields after a completed
checkpoint when the allowance is spent, a stop signal arrives, or no work can
be acquired. A file already in progress retains the existing scheduler timeout
and restart recovery. Without the scheduler allowance, one-shot execution
retains its single-checkpoint behavior.

Each checkpoint retains the existing store advisory lock, per-file integrity
check, staging receipt and recovery identity. This change does not adjust
scheduler priority, resource limits or request retention. Continuous development
execution retains its polling loop. Malformed environment settings fail before
opening a database connection.

`ops/images/Dockerfile.map-pack-quantum` builds and tests the changed admission
code using the qualified operator image, then adds it to the pinned map worker
image. The native geospatial tools and all other runtime files remain inherited
from that image. Qualify and sign the replacement digest in a coordinated
service release before activation.
