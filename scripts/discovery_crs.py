"""Native coordinate conversion without sampling elevation surfaces."""
from rasterio.crs import CRS
from rasterio.warp import transform as transform_coordinates
from numbers import Real


class PointTransformer:
    """Use the pinned GDAL/PROJ runtime for point tuples and geometry vertices."""
    def __init__(self, source, target):
        self.source, self.target = source, target

    @classmethod
    def from_crs(cls, source, target, always_xy=True):
        if not always_xy:
            raise ValueError("Discovery coordinates require longitude/easting first")
        return cls(source, target)

    def transform(self, x, y, z=None):
        scalar = isinstance(x, Real)
        coordinates = transform_coordinates(self.source, self.target,
            [x] if scalar else x, [y] if scalar else y,
            zs=([z] if scalar else z) if z is not None else None)
        return tuple(values[0] if scalar else values for values in coordinates)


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
