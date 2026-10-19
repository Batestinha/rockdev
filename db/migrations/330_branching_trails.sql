-- A trail may branch: it is one connected group of path sections, stored as a
-- LineString when the sections form a single run and a MultiLineString otherwise.
ALTER TABLE rockdev.authored_trails ALTER COLUMN geometry TYPE geometry(Geometry,4326) USING geometry;
ALTER TABLE rockdev.authored_trails ADD CONSTRAINT authored_trail_geometry_kind
  CHECK(GeometryType(geometry) IN ('LINESTRING','MULTILINESTRING'));
