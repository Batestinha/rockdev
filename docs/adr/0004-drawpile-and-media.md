# ADR 0004: Drawpile and protected working media

Status: accepted

The media gateway owns protected uploads and a physically separate append-only source-image CAS.
It independently validates byte hashes, formats, dimensions, canonical pixels, and decoder digest.
Starting a topo freezes the photo, creates a Drawpile document with a locked background, and maps
each semantic line to one Drawpile layer.

The Drawpile command agent is the only native-control bridge. The outbox worker sends idempotent
document/layer commands and records durable receipts. Only verified immutable PNG exports may
appear in a promotion snapshot. RockDB copies source bytes through the Rockdev source-provider
contract; published media never points at Rockdev storage.
