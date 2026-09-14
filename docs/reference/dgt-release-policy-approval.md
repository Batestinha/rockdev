# DGT policies for a new release

A collection policy binds its executing DGT agent image. A new image therefore needs
its own attributable policy approval. The release operator appends a new record with
`approved_by = NULL` and immutable `RELEASE_OPERATOR` evidence; earlier human approvals,
catalog observations, inventories and acquisition receipts remain unchanged.

`scripts/approve-dgt-release-policies.ts` accepts `--packet <absolute JSON>` and
`--inventory <absolute final release inventory>`. `DgtReleasePolicyPacketSchema` defines
the packet. Its shared fields identify the release, source commit/tree and exact inventory
SHA-256; each collection supplies a new mutation/policy ID, canonical policy digest,
previous policy digest, review summary and retained metadata files. Collection metadata,
licence evidence and a sample item are all required. The licence digest must identify
retained licence bytes. Public metadata sources cannot contain login tokens or signed URLs.

The helper verifies bounded regular files and hashes before opening its approval
transaction. It requires the exact source and DGT agent from the final inventory, then
inserts all policies atomically. Repeating the same packet returns the same approvals.
The database guard allows release approval only through the Rockdev owner/operator roles;
the ordinary API role cannot claim release-operator authority.

Use the private `ROCKDEV_DATABASE_URL_FILE`. In production, the helper starts as root to
read that credential and then drops to UID/GID 62004. Mount the packet, retained metadata
and final inventory read-only with permissions allowing that identity to read them.
The command reports policy/release identities without forwarding database error details.

Raw reacquisition preserves its original source policy and checksum. It may use a new
executing image only through an explicit predecessor chain whose collection, catalog,
asset keys, origins, paired paths, GDAL profile, licence and attribution are all identical.
The API selects a policy matching its configured DGT agent digest. A changed delivery
constraint or missing chain requires a separate review; the worker still rejects an image
mismatch. Normal catalog refresh appends new observations that select the newly approved
policies for future previews and acquisitions.

The administration panel shows **Human approval** and **Release operator approval** as
different states, including release/source provenance and the operator's review summary.
