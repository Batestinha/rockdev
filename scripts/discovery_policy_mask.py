"""Mask-aware numerical features. Excluded pixels never receive interpolated terrain."""
import math
import numpy as np
from scipy import ndimage


def statistics(tags):
    if not tags.get("policy_mask_sha256"):
        return {}
    return {"policyMaskSha256": tags["policy_mask_sha256"],
            "sourceValidCorePixels": int(tags["source_valid_core_pixels"]),
            "policyExcludedCorePixels": int(tags["policy_excluded_core_pixels"]),
            "eligibleValidCorePixels": int(tags["eligible_valid_core_pixels"])}


def terrain_features(elevation, valid, resolution):
    result = np.zeros((5, *elevation.shape), dtype=np.float32)
    # Each connected component has its own statistics. A filter cannot borrow
    # heights from the other side of an excluded strip.
    labels, count = ndimage.label(valid)
    if count > 4096:
        raise ValueError("policy terrain components exceed the bounded feature budget")
    for label, bounds in enumerate(ndimage.find_objects(labels), 1):
        if bounds is None:
            continue
        component = labels[bounds] == label
        if component.sum() < 4:
            continue
        values = np.where(component, elevation[bounds], 0).astype(np.float32)
        weights = component.astype(np.float32)

        def smooth(sigma):
            weight = ndimage.gaussian_filter(weights, sigma=sigma, mode="constant")
            value = ndimage.gaussian_filter(values, sigma=sigma, mode="constant")
            return np.divide(value, weight, out=np.zeros_like(value), where=weight > 1e-8)

        background = smooth(max(1, 8 / resolution))
        local = smooth(max(1, 1 / resolution))
        radius = max(3, min(33, 2 * int(3 / resolution) + 1))
        high = ndimage.maximum_filter(np.where(component, values, -np.inf), size=radius)
        low = ndimage.minimum_filter(np.where(component, values, np.inf), size=radius)
        weight = ndimage.uniform_filter(weights, size=radius, mode="constant")
        residual = ndimage.uniform_filter(np.where(component, (values-local)**2, 0), size=radius, mode="constant")
        roughness = np.sqrt(np.divide(residual, weight, out=np.zeros_like(weight), where=weight > 1e-8))
        if min(values.shape) < 3:
            continue
        # One-sided differences across a missing neighbour cannot assert a face.
        dy, dx = np.gradient(np.where(component, values, np.nan), resolution)
        slope = np.arctan(np.hypot(dx, dy)) / (math.pi / 2)
        curvature = ndimage.laplace(local) / resolution**2
        channels = np.stack((np.clip((values-background)/5, -1, 1), slope,
            np.clip((high-low)/10, 0, 1), np.clip(roughness/2, 0, 1), np.clip(curvature/3, -1, 1)))
        channels[:, ~component] = 0
        channels = np.nan_to_num(channels, nan=0, posinf=0, neginf=0).astype(np.float32)
        for channel in range(5):
            result[channel][bounds][component] = channels[channel][component]
    return result


def supported_box(valid, box, guard=1):
    left, top, right, bottom = box
    if not all(math.isfinite(v) for v in box) or left<0 or top<0 or right>valid.shape[1] or bottom>valid.shape[0]:
        return False
    l, t = max(0, math.floor(left)-guard), max(0, math.floor(top)-guard)
    r, b = min(valid.shape[1], math.ceil(right)+guard), min(valid.shape[0], math.ceil(bottom)+guard)
    return r > l and b > t and bool(valid[t:b, l:r].all())
