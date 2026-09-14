The current display removes the broad Gaussian terrain smoothing and uses a
separate, edge-preserving display DEM at true 1× height. Hillshade is independent
and off by default. Buildings use level, opaque, matte extrusions; an absent
mapped building height is explicitly presented as a 6 m estimate.

The remaining vertical streaks on Praia da Califórnia's cliff faces are an
orthophoto/heightfield limitation. MapLibre's terrain vertex shader obtains
elevation from the DEM but assigns texture coordinates from horizontal XY. Its
terrain fragment shader samples that texture; it has no specular lighting term.
Changing building lighting cannot supply cliff-face texture. The map contains
an orthophoto draped over a heightfield, not an oblique textured surface mesh.

A bounded read of the genuine, source-bound 0.5 m DGT analysis raster found a
47.042 m elevation change across a 5 m horizontal interval near
`[-9.088822, 38.439789]`. That interval has 9.46 times as much surface length as
horizontal image length. The same beach window contains 5,607 valid cells above
5 m elevation whose central-difference terrain slope exceeds 80°. Invalid and
nodata neighbors are excluded. These measurements explain why the available
plan image stretches across steep faces even with correct height.

The reproducible calculation is in
[`terrain-source-limit.py`](../../scripts/tests/terrain-source-limit.py); its
receipt retains the actual raster SHA, bounds, sample resolution, renderer
version, and shader source paths. The calculation does not claim to eliminate
cliff texture stretching or to measure individual climb geometry.

A fully faithful face texture requires suitable oblique photographs or a
textured surface mesh with source rights and coverage. A synthetic rock texture
or neutral face mask would be a cartographic substitution, not a correction to
the available photography. Current map imagery remains source-derived.
