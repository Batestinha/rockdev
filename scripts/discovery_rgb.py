"""Exact native RGB profiles shared by acquisition inspection and preparation."""


def rgb_profile(source):
    """Return RGB indexes and the explicit validity band for reviewed Byte data.

    The original ORTOS-2025 COG uses Red, Green, Blue, NIR, Alpha in that order.
    NIR remains in the immutable acquired source and is never used as opacity.
    """
    colors = tuple(color.name for color in source.colorinterp)
    allowed = {
        ("red", "green", "blue"): None,
        ("red", "green", "blue", "alpha"): 4,
        ("red", "green", "blue", "nir"): None,
        ("red", "green", "blue", "nir", "alpha"): 5,
    }
    if colors not in allowed or any(dtype != "uint8" for dtype in source.dtypes):
        raise ValueError("orthophoto bands must be Byte RGB, RGBA, RGB-NIR, or RGB-NIR-Alpha in that order")
    return (1, 2, 3), allowed[colors]
