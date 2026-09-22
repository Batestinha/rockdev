# Drawpile upstream source boundary

`upstream/` is the complete official Drawpile 2.3.0 Git tree. It is vendored so release builds make
no source fetch.

`source-identity.json` binds all 2,243 files to upstream tag `2.3.0`, commit
`ff243e30e25f5ee08b6d5e750a00b33e114ef8b9`, and tree
`25669092bb5794e5226ab13fabdb6a0c48396a28`. The release validator rehashes the complete bounded
inventory. Rockdev-specific command, authentication, contribution replay, and non-freezing revision
checkpoint integration is stored in the ordered patch set under `rockdev-overlay/`. Its identity file
binds every patch to the official upstream base and a SHA-256 digest; the release also binds it to the
current Rockdev commit/tree.

No Drawpile source submodule, source-container input, separately supplied archive, or earlier build
artifact participates in this boundary. The release images are outputs built from these tracked
bytes; they are not accepted as substitutes for source identity.
