// `requested` supplies polygon geometry in the native 512 m grid CRS. Clip
// against retained, indexed mainland fragments instead of repeatedly overlaying
// the whole national boundary. DISTINCT removes only repeated cell identities
// at fragment/feature seams; holes and offshore areas remain excluded.
export const mainlandSelectionCellCtes=`land AS MATERIALIZED (
  SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1
), clipped AS MATERIALIZED (
  SELECT ST_CollectionExtract(ST_Intersection(f.geometry,r.geometry),3) geometry
  FROM requested r CROSS JOIN land
  JOIN rockdev.scanning_mainland_fragments f ON f.boundary_id=land.id
    AND f.geometry && r.geometry AND ST_Intersects(f.geometry,r.geometry)
), cells AS (
  SELECT DISTINCT grid.i cell_x,grid.j cell_y FROM clipped
  CROSS JOIN LATERAL ST_SquareGrid(512,clipped.geometry) grid
  WHERE NOT ST_IsEmpty(clipped.geometry) AND ST_Relate(grid.geom,clipped.geometry,'T********')
)`;
