-- An official sheet index can locate a document without pretending the PDF is
-- georeferenced. Only geometry/tiles represent a checked spatial carta.
ALTER TABLE rockdev.lneg_carta_sheets ADD COLUMN index_geometry public.geometry(MultiPolygon,4326);
CREATE INDEX lneg_carta_sheets_index_geometry ON rockdev.lneg_carta_sheets USING gist(index_geometry);
