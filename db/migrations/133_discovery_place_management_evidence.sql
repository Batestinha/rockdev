-- Review evidence also blocks deletion through the retained management-decision
-- ledger. A reviewed place can still move to the Busted lifecycle.
ALTER TYPE rockdev.place_management_blocker ADD VALUE 'HAS_DISCOVERY_EVIDENCE';
