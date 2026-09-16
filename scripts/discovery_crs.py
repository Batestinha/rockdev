"""Match native horizontal grids without interpreting raster elevation values."""
from rasterio.crs import CRS


def matches_horizontal_crs(actual, expected):
    if actual is None or not actual.is_projected:
        return False
    expected = CRS.from_user_input(expected)
    code = expected.to_epsg()
    if code is None:
        return False
    if actual.to_epsg() == code:
        return True
    # Some DGT border tiles declare TM06 plus an unnamed metric vertical CRS.
    # Keep every horizontal projection/datum parameter, including TOWGS84;
    # remove only the independent metric vertical-unit declaration.
    definition = actual.to_dict()
    if definition.pop("vunits", None) not in (None, "m"):
        return False
    if definition.pop("vto_meter", 1) != 1:
        return False
    return CRS.from_dict(definition).to_epsg() == code
