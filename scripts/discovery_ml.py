"""CPU-only object discovery and learning over immutable, reviewed raster windows.

The terrain network scans complete windows. It is deliberately independent of the
geometric proposal generator. Visual background is supervised only in scenes whose
annotation explicitly states that the entire window was reviewed.
"""
from __future__ import annotations
from discovery_policy_mask import terrain_features as policy_terrain_features, supported_box, statistics as policy_statistics

import gc
import hashlib
import json
import math
import os
import resource
import signal
import stat
import time
from pathlib import Path
from typing import Any

for _variable in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS", "GDAL_NUM_THREADS"):
    os.environ[_variable] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.environ["HF_HUB_OFFLINE"] = "1"

import numpy as np
import rasterio
from rasterio.windows import Window
from rasterio.warp import transform as transform_coordinates
from scipy import ndimage
import torch
from torch import nn
from torch.nn import functional as F

torch.set_num_threads(1)
torch.set_num_interop_threads(1)

KINDS = ("BOULDER", "LOW_CLIFF")
MODEL_REVISION = "cbc355fb364588351c5d51c7f74465e8e7ec6f72"
OWL_BOOTSTRAP_VERSION = "aerial-rock-v2"
OWL_ROCK_PROMPTS = ("a boulder", "a rock", "a large boulder viewed from above", "a short exposed rock cliff")
OWL_DISTRACTOR_PROMPTS = (
    "a beach umbrella", "a sun lounger", "a beach chair", "a beach towel",
    "a car", "a boat", "a building roof", "a concrete retaining wall", "a paved road",
)
OWL_SURFACE_KINDS = ("BEACH_FURNITURE", "BEACH_FURNITURE", "BEACH_FURNITURE", "BEACH_FURNITURE",
                     "VEHICLE", "BOAT", "BUILDING", "ARTIFICIAL_STRUCTURE", "ROAD_SURFACE")
OBJECT_EXTENT_POLICY = "individual-object-extent-v1"
OWL_SCORE_THRESHOLD = .03
MOBILE_FILE = "fasterrcnn_mobilenet_v3_large_320_fpn-907ea3f9.pth"
MAX_JSON = 32 * 1024**2
MAX_ARTIFACT = 2 * 1024**3
STOP_REQUESTED = False
VERIFIED_ARTIFACTS = {}


def _stop(_signum, _frame):
    global STOP_REQUESTED
    STOP_REQUESTED = True


signal.signal(signal.SIGTERM, _stop)
signal.signal(signal.SIGINT, _stop)


def canonical(value: Any) -> str:
    """Match contracts/canonical-json.ts (finite, exponent-expanded numbers)."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("non-finite JSON")
        if value == 0:
            return "0"
        if value.is_integer():
            return str(int(value))
        from decimal import Decimal
        return format(Decimal(repr(value)), "f")
    if isinstance(value, str):
        value.encode("utf-8", errors="strict")
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    if isinstance(value, list):
        return "[" + ",".join(map(canonical, value)) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(canonical(key) + ":" + canonical(value[key]) for key in sorted(value)) + "}"
    raise TypeError("unsupported canonical value")


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def read_json(path: Path, limit=MAX_JSON):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as handle:
        metadata = os.fstat(handle.fileno())
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size > limit:
            raise ValueError("JSON input exceeds its bound")
        return json.load(handle)


def file_hash(path: Path, limit=MAX_ARTIFACT):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as handle:
        metadata = os.fstat(handle.fileno())
        if not stat.S_ISREG(metadata.st_mode) or not 0 < metadata.st_size <= limit:
            raise ValueError("artifact exceeds its byte bound")
        result = hashlib.sha256()
        while data := handle.read(1024**2):
            result.update(data)
        return result.hexdigest(), metadata.st_size


def managed_path(root: Path, key: str) -> Path:
    if not key or key.startswith("/") or any(part in ("", ".", "..") for part in key.split("/")):
        raise ValueError("invalid artifact key")
    root = root.resolve()
    current = root
    for part in key.split("/"):
        current = current / part
        if current.is_symlink():
            raise ValueError("artifact symlinks are forbidden")
    if not current.resolve().is_relative_to(root):
        raise ValueError("artifact escaped managed storage")
    return current


def resolve_artifact(root: Path, artifact: dict) -> Path:
    path = managed_path(root, artifact["key"])
    info=path.stat(follow_symlinks=False)
    signature=(info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,artifact["sha256"],artifact["byteSize"])
    if VERIFIED_ARTIFACTS.get(str(path))==signature:
        return path
    sha, size = file_hash(path)
    if sha != artifact["sha256"] or size != artifact["byteSize"]:
        raise ValueError("artifact does not match immutable evidence")
    VERIFIED_ARTIFACTS[str(path)]=signature
    return path


def atomic_json(path: Path, value: Any):
    data = json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
    if len(data) > MAX_JSON:
        raise ValueError("JSON output exceeds its byte bound")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".partial")
    temporary.unlink(missing_ok=True)
    with os.fdopen(os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600), "wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def atomic_torch(path: Path, value: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".partial")
    temporary.unlink(missing_ok=True)
    with os.fdopen(os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600), "wb") as handle:
        torch.save(value, handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def retain_artifact(root: Path, path: Path, media_type="application/x-pytorch") -> dict:
    sha, size = file_hash(path)
    key = f"discovery/artifacts/sha256/{sha[:2]}/{sha}"
    destination = managed_path(root, key)
    (root/"discovery").mkdir(exist_ok=True,mode=0o710)
    os.chmod(root/"discovery",0o710)
    for relative in ("discovery/artifacts","discovery/artifacts/sha256",f"discovery/artifacts/sha256/{sha[:2]}"):
        directory=managed_path(root,relative);directory.mkdir(exist_ok=True,mode=0o750);os.chmod(directory,0o750)
    try:
        os.link(path, destination, follow_symlinks=False)
    except FileExistsError:
        if file_hash(destination) != (sha, size):
            raise ValueError("immutable artifact collision")
    os.chmod(destination,0o640)
    return {"key": key, "sha256": sha, "byteSize": size, "mediaType": media_type}


def parameters_hash(model: nn.Module) -> str:
    sha = hashlib.sha256()
    for name, value in sorted(model.state_dict().items()):
        array = value.detach().cpu().contiguous().numpy()
        sha.update(name.encode() + b"\0" + str(array.dtype).encode() + b"\0")
        sha.update(str(array.shape).encode() + b"\0" + array.tobytes())
    return sha.hexdigest()


def resource_usage(started: float):
    return {"wallSeconds": time.monotonic() - started,
            "peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
            "cpuThreads": 1}


def validate_snapshot(snapshot: dict, expected_sha: str):
    if digest(snapshot) != expected_sha:
        raise ValueError("snapshot checksum mismatch")
    if snapshot.get("contract") != "topomare.rockdev.discovery-training-snapshot.v1":
        raise ValueError("unsupported training snapshot")
    scenes = snapshot["scenes"]
    if not 1 <= len(scenes) <= 2000:
        raise ValueError("snapshot scene count exceeds its bound")
    groups, objects, source_windows = {}, {}, {}
    ids = set()
    for scene in scenes:
        if scene["sceneId"] in ids or scene["modality"] != snapshot["modality"]:
            raise ValueError("duplicate or incompatible training scene")
        ids.add(scene["sceneId"])
        partition = scene["partition"]
        if scene["annotationSha256"]!=digest({"fullyReviewed":scene["fullyReviewed"],"reviewedRegions":scene.get("reviewedRegions",[]),"annotations":scene["annotations"]}):
            raise ValueError("scene annotation checksum differs from reviewed evidence")
        if groups.setdefault(scene["spatialGroup"], partition) != partition:
            raise ValueError("spatial group leaks across partitions")
        window = scene["window"]
        if not 16 <= window["width"] <= 1024 or not 16 <= window["height"] <= 1024:
            raise ValueError("training window exceeds its bound")
        bounds = (window["column"], window["row"], window["column"] + window["width"], window["row"] + window["height"])
        for other_bounds, other_partition in source_windows.setdefault(scene["raster"]["sha256"], []):
            if other_partition != partition and bounds[0] < other_bounds[2] and bounds[2] > other_bounds[0] and bounds[1] < other_bounds[3] and bounds[3] > other_bounds[1]:
                raise ValueError("overlapping raster observations leak across partitions")
        source_windows[scene["raster"]["sha256"]].append((bounds, partition))
        for annotation in scene["annotations"]:
            if objects.setdefault(annotation["objectId"], partition) != partition:
                raise ValueError("physical object leaks across partitions")
            left, top, right, bottom = annotation["box"]
            if not 0 <= left < right <= window["width"] or not 0 <= top < bottom <= window["height"]:
                raise ValueError("annotation exceeds its reviewed window")


def terrain_features(elevation: np.ndarray, valid: np.ndarray, resolution: float) -> np.ndarray:
    """Five native-metric channels; fill only for filters, preserve the original valid mask."""
    if not valid.any():
        return np.zeros((5, *elevation.shape), dtype=np.float32)
    filled = np.where(valid, elevation, float(np.nanmedian(elevation[valid]))).astype(np.float32)
    background = ndimage.gaussian_filter(filled, sigma=max(1, 8 / resolution), mode="nearest")
    dy, dx = np.gradient(filled, resolution)
    slope = np.arctan(np.hypot(dx, dy)) / (math.pi / 2)
    radius = max(3, min(33, 2 * int(3 / resolution) + 1))
    relief = ndimage.maximum_filter(filled, size=radius) - ndimage.minimum_filter(filled, size=radius)
    smooth = ndimage.gaussian_filter(filled, sigma=max(1, 1 / resolution))
    roughness = np.sqrt(np.maximum(0, ndimage.uniform_filter((filled - smooth) ** 2, size=radius)))
    curvature = ndimage.laplace(smooth) / (resolution**2)
    result = np.stack((np.clip((filled - background) / 5, -1, 1), slope,
                       np.clip(relief / 10, 0, 1), np.clip(roughness / 2, 0, 1),
                       np.clip(curvature / 3, -1, 1))).astype(np.float32)
    result[:, ~valid] = 0
    return result


def read_scene(root: Path, scene: dict):
    path = resolve_artifact(root, scene["raster"])
    window = Window(scene["window"]["column"], scene["window"]["row"], scene["window"]["width"], scene["window"]["height"])
    with rasterio.Env(GDAL_CACHEMAX=64*1024**2, GDAL_NUM_THREADS="1"), rasterio.open(path) as source:
        tag=source.tags().get("source_manifest_sha256")
        if tag and tag!=scene["sourceSha256"]:
            raise ValueError("scene source differs from retained raster provenance")
        if window.col_off + window.width > source.width or window.row_off + window.height > source.height:
            raise ValueError("scene exceeds its source raster")
        if scene["modality"] == "LIDAR":
            if source.count != 1 or source.crs is None:
                raise ValueError("terrain learning needs one georeferenced elevation band")
            data = source.read(1, window=window, masked=True)
            valid = ~np.ma.getmaskarray(data) & np.isfinite(data.filled(np.nan))
            features = (policy_terrain_features if source.tags().get('policy_mask_sha256') else terrain_features)(data.filled(np.nan), valid, abs(source.res[0]))
            return torch.from_numpy(features), valid
        if source.count < 3:
            raise ValueError("visual learning needs RGB imagery")
        data = source.read([1, 2, 3], window=window, masked=True)
        valid = ~np.any(np.ma.getmaskarray(data), axis=0)
        dtype = data.dtype
        divisor = float(np.iinfo(dtype).max) if np.issubdtype(dtype, np.integer) else 1.0
        features = np.clip(data.filled(0).astype(np.float32) / divisor, 0, 1)
        return torch.from_numpy(features), valid


class TerrainFCN(nn.Module):
    """Small three-level network with center and object-extent heads, no proposal input."""
    def __init__(self):
        super().__init__()
        def block(a, b):
            return nn.Sequential(nn.Conv2d(a, b, 3, padding=1), nn.ReLU(), nn.Conv2d(b, b, 3, padding=1), nn.ReLU())
        self.first = block(5, 8)
        self.second = block(8, 16)
        self.third = block(16, 32)
        self.up_second = block(48, 16)
        self.up_first = block(24, 8)
        self.centers = nn.Conv2d(8, len(KINDS), 1)
        self.extents = nn.Conv2d(8, len(KINDS) * 4, 1)
        nn.init.constant_(self.centers.bias, -2)
        nn.init.constant_(self.extents.bias, math.log(4))

    def forward(self, values):
        first = self.first(values)
        second = self.second(F.max_pool2d(first, 2))
        third = self.third(F.max_pool2d(second, 2))
        up_second = self.up_second(torch.cat((second, F.interpolate(third, size=second.shape[-2:], mode="bilinear", align_corners=False)), dim=1))
        last = self.up_first(torch.cat((first, F.interpolate(up_second, size=first.shape[-2:], mode="bilinear", align_corners=False)), dim=1))
        return self.centers(last), self.extents(last)


def make_mobile(models_root: Path, pretrained: bool, candidate_kinds=KINDS):
    from torchvision.models.detection import fasterrcnn_mobilenet_v3_large_320_fpn
    from torchvision.models.detection.faster_rcnn import FastRCNNPredictor
    from torchvision.models.detection.roi_heads import RoIHeads
    from torchvision.ops.misc import FrozenBatchNorm2d
    model = fasterrcnn_mobilenet_v3_large_320_fpn(weights=None, weights_backbone=None, num_classes=91,
        rpn_pre_nms_top_n_train=300, rpn_post_nms_top_n_train=150, box_batch_size_per_image=128,
        box_detections_per_img=100)
    # The distributed COCO weights use frozen normalization. Replacing these
    # modules also prevents a one-image training batch changing running statistics.
    def freeze_norm(module):
        for name, child in list(module.named_children()):
            if isinstance(child, nn.BatchNorm2d):
                replacement = FrozenBatchNorm2d(child.num_features, eps=child.eps)
                setattr(module, name, replacement)
            else:
                freeze_norm(child)
    freeze_norm(model.backbone)
    if pretrained:
        path = models_root / MOBILE_FILE
        sha, _size = file_hash(path)
        if sha!="907ea3f91ff92242bc1baea8049276a3e76bca48ce7560bd268cc029f37977b5":
            raise ValueError("bundled MobileNet weights have changed")
        model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True))
    class EligiblePredictor(FastRCNNPredictor):
        candidate_kinds=KINDS
        def forward(self,values):
            logits,regression=super().forward(values)
            inactive=[index+1 for index,kind in enumerate(KINDS) if kind not in self.candidate_kinds]
            if inactive:
                logits=logits.clone()
                logits[:,inactive]=-10000
            return logits,regression
    class EligibleRoIHeads(RoIHeads):
        def select_training_samples(self,proposals,targets):
            proposals,matched,labels,regression=super().select_training_samples(proposals,targets)
            proposals,matched,labels,regression=list(proposals),list(matched),list(labels),list(regression)
            inactive=[index+1 for index,kind in enumerate(KINDS) if kind not in self.box_predictor.candidate_kinds]
            for index in range(len(labels)):
                keep=torch.ones_like(labels[index],dtype=torch.bool)
                for label in inactive:keep&=labels[index]!=label
                proposals[index],matched[index],labels[index],regression[index]=proposals[index][keep],matched[index][keep],labels[index][keep],regression[index][keep]
            return proposals,matched,labels,regression
    model.roi_heads.__class__=EligibleRoIHeads
    model.roi_heads.box_predictor=EligiblePredictor(model.roi_heads.box_predictor.cls_score.in_features,len(KINDS)+1)
    model.roi_heads.box_predictor.candidate_kinds=tuple(candidate_kinds)
    for parameter in model.backbone.parameters():
        parameter.requires_grad_(False)
    return model


def load_model(root: Path, reference: dict, models_root: Path):
    document = torch.load(resolve_artifact(root, reference), map_location="cpu", weights_only=True, mmap=True)
    if document.get("architecture") != reference["architecture"] or document.get("snapshotSha256") != reference["snapshotSha256"] or document.get("candidateKinds") != reference["candidateKinds"]:
        raise ValueError("model metadata differs from registered artifact")
    model = TerrainFCN() if reference["architecture"] == "TERRAIN_FCN_V1" else make_mobile(models_root, False, reference["candidateKinds"])
    model.candidate_kinds=tuple(reference["candidateKinds"])
    model.load_state_dict(document["state_dict"])
    return model


def terrain_targets(scene: dict, valid: np.ndarray, target_height: int, target_width: int):
    height, width = valid.shape
    sx, sy = target_width / width, target_height / height
    known = np.zeros((len(KINDS), height, width), dtype=np.float32)
    if scene["fullyReviewed"]:
        known[:] = 1
    for box in scene.get("reviewedRegions", []):
        left, top, right, bottom = box
        known[:,math.floor(top):math.ceil(bottom), math.floor(left):math.ceil(right)] = 1
    for annotation in scene["annotations"]:
        if annotation.get("geometry") == "POINT":
            continue
        left,top,right,bottom=annotation["box"]
        known[KINDS.index(annotation["kind"]),math.floor(top):math.ceil(bottom),math.floor(left):math.ceil(right)]=1
    known[:,~valid] = 0
    known_tensor = F.interpolate(torch.from_numpy(known)[None], size=(target_height, target_width), mode="nearest")[0]
    target = torch.zeros((len(KINDS), target_height, target_width))
    extents = torch.zeros((len(KINDS) * 4, target_height, target_width))
    center_mask = torch.zeros((len(KINDS), target_height, target_width), dtype=torch.bool)
    yy, xx = torch.meshgrid(torch.arange(target_height), torch.arange(target_width), indexing="ij")
    for annotation in scene["annotations"]:
        k = KINDS.index(annotation["kind"])
        l, t, r, b = annotation["box"]
        point = annotation.get("geometry") == "POINT"
        source_x, source_y = min(width-1, int((l+r)/2)), min(height-1, int((t+b)/2))
        l, r, t, b = l*sx, r*sx, t*sy, b*sy
        cx, cy = min(target_width-1, int((l+r)/2)), min(target_height-1, int((t+b)/2))
        if point and valid[source_y, source_x]:
            known_tensor[k,cy,cx] = 1
        if not annotation["presence"]:
            continue
        if not bool(known_tensor[k,cy,cx]):
            continue
        sigma = max(1, min(r-l, b-t)/6)
        gaussian = torch.exp(-((xx-cx)**2+(yy-cy)**2)/(2*sigma*sigma))
        target[k] = torch.maximum(target[k], gaussian)
        if not point:
            center_mask[k,cy,cx] = True
            extents[k*4:(k+1)*4,cy,cx] = torch.log(torch.tensor([max(.5,cx-l),max(.5,cy-t),max(.5,r-cx),max(.5,b-cy)]))
    return target, known_tensor, extents, center_mask


def terrain_loss(model: TerrainFCN, values: torch.Tensor, valid: np.ndarray, scene: dict):
    shape = tuple(max(16, int(size * min(1, 256/max(values.shape[-2:])))) for size in values.shape[-2:])
    target, known, expected_extents, center_mask = terrain_targets(scene, valid, *shape)
    eligible=torch.tensor([kind in getattr(model,"candidate_kinds",KINDS) for kind in KINDS],dtype=torch.bool)
    center_mask&=eligible[:,None,None]
    known*=eligible[:,None,None]
    if not bool(known.any()):
        return None
    resized = F.interpolate(values[None], size=shape, mode="bilinear", align_corners=False)
    centers, extents = model(resized)
    probability = centers[0].sigmoid()
    weights = torch.where(target >= .8, 20.0, 1.0) * (target - probability.detach()).abs().pow(2)
    classification = (F.binary_cross_entropy_with_logits(centers[0], target, reduction="none") * known * weights * eligible[:,None,None]).sum() / known.sum().clamp_min(1)
    selected = center_mask.repeat_interleave(4, dim=0)
    localization = F.smooth_l1_loss(extents[0][selected], expected_extents[selected]) if bool(selected.any()) else extents.sum()*0
    return classification + localization


def visual_target(scene: dict):
    if not scene["fullyReviewed"]:
        raise ValueError("visual training requires every visible target in the window to be reviewed")
    positives = [annotation for annotation in scene["annotations"] if annotation["presence"]]
    return {"boxes":torch.tensor([a["box"] for a in positives],dtype=torch.float32).reshape(-1,4),
            "labels":torch.tensor([KINDS.index(a["kind"])+1 for a in positives],dtype=torch.int64)}


def partial_visual_classification(logits, labels, presence):
    """Explicit absence rejects only the named class. All other pixels and
    classes remain unknown; they must not become background labels."""
    log_probability = logits.log_softmax(-1)
    selected = log_probability[torch.arange(len(labels)), labels]
    negative = -torch.log1p(-selected.exp().clamp(max=1-1e-6))
    return torch.where(presence, -selected, negative).mean()


def partial_visual_loss(model, values, valid, scene):
    from torchvision.models.detection.rpn import concat_box_prediction_layers
    from torchvision.ops import box_iou
    eligible = model.roi_heads.box_predictor.candidate_kinds
    height, width = valid.shape
    annotations, boxes = [], []
    for a in scene["annotations"]:
        if a["kind"] not in eligible:
            continue
        l,t,r,b = a["box"]
        if a.get("geometry") == "POINT":
            # This is a context crop for classification, never a box target.
            x,y = (l+r)/2,(t+b)/2
            l,t,r,b = max(0,x-8),max(0,y-8),min(width,x+8),min(height,y+8)
        if not valid[math.floor(t):math.ceil(b),math.floor(l):math.ceil(r)].all():
            continue
        annotations.append(a);boxes.append([l,t,r,b])
    if not annotations:
        return None
    labels = torch.tensor([KINDS.index(a["kind"])+1 for a in annotations],dtype=torch.int64)
    presence = torch.tensor([a["presence"] for a in annotations],dtype=torch.bool)
    images, targets = model.transform([values],[{"boxes":torch.tensor(boxes,dtype=torch.float32)}])
    boxes = targets[0]["boxes"]
    features = model.backbone(images.tensors)
    pooled = model.roi_heads.box_roi_pool(features,[boxes],images.image_sizes)
    logits, _regression = model.roi_heads.box_predictor(model.roi_heads.box_head(pooled))
    loss = partial_visual_classification(logits,labels,presence)
    if bool(presence.any()):
        # Train proposal objectness at positive locations only. There is no
        # implicit negative-anchor sampling over unreviewed surroundings.
        feature_list = list(features.values())
        objectness, regression = model.rpn.head(feature_list)
        objectness, regression = concat_box_prediction_layers(objectness,regression)
        anchors = model.rpn.anchor_generator(images,feature_list)[0]
        positive_boxes = boxes[presence]
        selected = box_iou(positive_boxes,anchors).argmax(dim=1)
        loss = loss + F.binary_cross_entropy_with_logits(objectness.flatten()[selected],torch.ones(len(selected)))
        measured = torch.tensor([a.get("geometry","BOX") == "BOX" for a in annotations],dtype=torch.bool)[presence]
        if bool(measured.any()):
            encoded = model.rpn.box_coder.encode_single(positive_boxes[measured],anchors[selected[measured]])
            loss = loss + F.smooth_l1_loss(regression[selected[measured]],encoded)
    return loss


def is_training_scene(scene: dict, candidate_kinds):
    """Match the API predicate without discarding any immutable snapshot evidence."""
    if scene["partition"]!="TRAIN":
        return False
    return scene["fullyReviewed"] or bool(scene.get("reviewedRegions")) or any(
        annotation["kind"] in candidate_kinds for annotation in scene["annotations"])


def train(payload: dict, root: Path, models_root: Path, output_dir: Path, image_digest: str):
    started = time.monotonic()
    snapshot, snapshot_sha = payload["snapshot"], payload["snapshotSha256"]
    validate_snapshot(snapshot, snapshot_sha)
    configuration = payload["configuration"]
    max_seconds, max_steps = min(900, configuration.get("maxSeconds",840)), configuration.get("maxStepsPerRun",500)
    scenes = sorted((scene for scene in snapshot["scenes"] if is_training_scene(scene,snapshot["candidateKinds"])),
                    key=lambda scene:scene["sceneId"])
    if not scenes:
        raise ValueError("snapshot has no eligible training scenes")
    architecture = "TERRAIN_FCN_V1" if snapshot["modality"]=="LIDAR" else "MOBILENET_FRCNN_V1"
    if payload.get("baseModel") and payload["baseModel"]["architecture"]!=architecture:
        raise ValueError("base model architecture differs from training modality")
    torch.manual_seed(configuration["seed"])
    model = load_model(root,payload["baseModel"],models_root) if payload.get("baseModel") else (TerrainFCN() if architecture=="TERRAIN_FCN_V1" else make_mobile(models_root,True,snapshot["candidateKinds"]))
    model.candidate_kinds=tuple(snapshot["candidateKinds"])
    if architecture=="MOBILENET_FRCNN_V1":model.roi_heads.box_predictor.candidate_kinds=model.candidate_kinds
    optimizer = torch.optim.AdamW([parameter for parameter in model.parameters() if parameter.requires_grad],lr=configuration.get("learningRate",.001),weight_decay=.0001)
    checkpoint_path = output_dir/"checkpoint.pt"
    epoch, position, steps, loss_value = 0, 0, 0, None
    initial_sha = parameters_hash(model)
    if checkpoint_path.exists():
        checkpoint = torch.load(checkpoint_path,map_location="cpu",weights_only=True)
        if checkpoint.get("snapshotSha256")!=snapshot_sha or checkpoint.get("configurationSha256")!=digest(configuration) or checkpoint.get("imageDigest")!=image_digest:
            raise ValueError("checkpoint belongs to different training evidence/configuration or worker image")
        model.load_state_dict(checkpoint["state_dict"])
        optimizer.load_state_dict(checkpoint["optimizer"])
        torch.random.set_rng_state(checkpoint["torch_rng"])
        epoch,position,steps=checkpoint["epoch"],checkpoint["position"],checkpoint["optimizerSteps"]
        initial_sha,loss_value=checkpoint["initialParameterSha256"],checkpoint["trainingLoss"]
        del checkpoint
    started_steps=steps
    model.train()
    if architecture=="MOBILENET_FRCNN_V1":
        model.backbone.eval()
    epochs=configuration.get("epochs",20)
    while epoch<epochs and not STOP_REQUESTED:
        order=np.random.default_rng(configuration["seed"]+epoch).permutation(len(scenes)).tolist()
        while position<len(order) and not STOP_REQUESTED:
            if time.monotonic()-started>=max_seconds or steps-started_steps>=max_steps:
                break
            scene=scenes[order[position]]
            values,valid=read_scene(root,scene)
            optimizer.zero_grad(set_to_none=True)
            if architecture=="TERRAIN_FCN_V1":
                loss=terrain_loss(model,values,valid,scene)
                if loss is None:
                    # A reviewed box can lie wholly in a source void. Advance
                    # the checkpoint without inventing labels or taking an AdamW step.
                    position+=1
                    del values
                    continue
            else:
                if scene["fullyReviewed"] and not bool(valid.all()):
                    raise ValueError("visual training requires a fully covered image window; void pixels are unknown")
                loss = sum(model([values],[visual_target(scene)]).values()) if scene["fullyReviewed"] else partial_visual_loss(model,values,valid,scene)
                if loss is None:
                    position+=1
                    del values
                    continue
            if not bool(torch.isfinite(loss)):
                raise ValueError("training produced a non-finite loss")
            loss.backward()
            torch.nn.utils.clip_grad_norm_([parameter for parameter in model.parameters() if parameter.requires_grad],5)
            optimizer.step()
            loss_value=float(loss.detach())
            steps+=1
            position+=1
            del values,loss
        if position==len(order):
            epoch+=1
            position=0
        if time.monotonic()-started>=max_seconds or steps-started_steps>=max_steps:
            break
    current_sha=parameters_hash(model)
    checkpoint={"architecture":architecture,"snapshotSha256":snapshot_sha,"configurationSha256":digest(configuration),"imageDigest":image_digest,
        "state_dict":model.state_dict(),"optimizer":optimizer.state_dict(),"torch_rng":torch.random.get_rng_state(),
        "epoch":epoch,"position":position,"optimizerSteps":steps,"initialParameterSha256":initial_sha,"trainingLoss":loss_value}
    atomic_torch(checkpoint_path,checkpoint)
    completed=epoch>=epochs
    receipt={"schemaVersion":1,"contract":"topomare.rockdev.discovery-training-receipt.v1",
        "snapshotId":snapshot["snapshotId"],"snapshotSha256":snapshot_sha,"modality":snapshot["modality"],
        "status":"COMPLETED" if completed else "CHECKPOINT","checkpoint":retain_artifact(root,checkpoint_path),
        "completedEpochs":epoch,"optimizerSteps":steps,"initialParameterSha256":initial_sha,"parameterSha256":current_sha,
        "trainingSceneIds":[scene["sceneId"] for scene in scenes],"trainingLoss":loss_value,
        "trainerSha256":file_hash(Path(__file__),4*1024**2)[0],"imageDigest":image_digest,"resources":resource_usage(started)}
    if completed:
        if steps==0:
            raise ValueError("snapshot has no reviewed valid pixels for its active classes")
        model_path=output_dir/"model.pt"
        atomic_torch(model_path,{"architecture":architecture,"snapshotSha256":snapshot_sha,"candidateKinds":snapshot["candidateKinds"],"state_dict":model.state_dict()})
        receipt["model"]={**retain_artifact(root,model_path),"architecture":architecture,"modelVersion":f"{architecture.lower()}-{snapshot_sha[:20]}",
                          "snapshotSha256":snapshot_sha,"candidateKinds":snapshot["candidateKinds"]}
    return receipt


def suppress(predictions: list[dict], iou_threshold=.35, maximum=2000):
    """Object overlap suppression, never a broad physical-distance exclusion."""
    # A larger-context resolved observation takes precedence over a clipped or
    # whole-window version of the same object, even at a lower raw score.
    ordered=sorted(predictions,key=lambda item:("OBJECT_EXTENT_UNRESOLVED" not in item.get("reviewFlags",[]),item["score"]),reverse=True)
    selected=[]
    buckets={}
    for item in ordered:
        l,t,r,b=item["box"]
        cells=[(item["kind"],x,y) for y in range(math.floor(t/64),math.floor(b/64)+1) for x in range(math.floor(l/64),math.floor(r/64)+1)]
        neighbors=set()
        for cell in cells:neighbors.update(buckets.get(cell,[]))
        keep=True
        for index in neighbors:
            previous=selected[index]
            if previous["kind"]!=item["kind"]:
                continue
            pl,pt,pr,pb=previous["box"]
            intersection=max(0,min(r,pr)-max(l,pl))*max(0,min(b,pb)-max(t,pt))
            union=(r-l)*(b-t)+(pr-pl)*(pb-pt)-intersection
            if union>0 and intersection/union>=iou_threshold:
                keep=False
                break
        if keep:
            selected.append(item)
            for cell in cells:buckets.setdefault(cell,[]).append(len(selected)-1)
            if len(selected)>=maximum:
                break
    return selected


def predict_terrain(model: TerrainFCN, values: torch.Tensor, threshold=.35):
    height,width=values.shape[-2:]
    shape=tuple(max(16,int(size*min(1,256/max(height,width)))) for size in (height,width))
    scaled=F.interpolate(values[None],size=shape,mode="bilinear",align_corners=False)
    with torch.inference_mode():
        center_logits,raw_extents=model(scaled)
        probabilities=center_logits.sigmoid()[0]
        maxima=F.max_pool2d(probabilities[None],7,stride=1,padding=3)[0]
        positions=((probabilities>=threshold)&(probabilities==maxima)).nonzero()
        if len(positions)>2000:
            indices=torch.topk(probabilities[positions[:,0],positions[:,1],positions[:,2]],2000).indices
            positions=positions[indices]
        extents=raw_extents[0].clamp(min=-2,max=7).exp()
    result=[]
    sx,sy=width/shape[1],height/shape[0]
    for k,row,col in positions.tolist():
        if KINDS[k] not in getattr(model,"candidate_kinds",KINDS):continue
        l,t,r,b=extents[k*4:(k+1)*4,row,col].tolist()
        box=[max(0,(col-l)*sx),max(0,(row-t)*sy),min(width,(col+r)*sx),min(height,(row+b)*sy)]
        if box[2]>box[0] and box[3]>box[1]:
            result.append({"kind":KINDS[k],"box":box,"score":float(probabilities[k,row,col])})
    return suppress(result)


def visual_extent(prediction:dict,width:int,height:int):
    """Retain broad visual evidence without claiming an individual object extent."""
    left,top,right,bottom=prediction["box"]
    horizontal_margin,vertical_margin=max(2,width*.02),max(2,height*.02)
    touched_edges=sum((left<=horizontal_margin,top<=vertical_margin,
                       right>=width-horizontal_margin,bottom>=height-vertical_margin))
    fraction=(right-left)*(bottom-top)/(width*height)
    if fraction>.6 or touched_edges>=3:
        return {**prediction,"reviewFlags":[*prediction.get("reviewFlags",[]),"OBJECT_EXTENT_UNRESOLVED"]}
    return prediction


def predict_visual(model, values: torch.Tensor, threshold=.35):
    with torch.inference_mode():
        output=model([values])[0]
    height,width=values.shape[-2:]
    result=[]
    for box,score,label in zip(output["boxes"].tolist(),output["scores"].tolist(),output["labels"].tolist()):
        if score<threshold or not 1<=label<=len(KINDS) or KINDS[label-1] not in getattr(model,"candidate_kinds",KINDS):
            continue
        box=[max(0,box[0]),max(0,box[1]),min(width,box[2]),min(height,box[3])]
        if box[2]>box[0] and box[3]>box[1]:
            result.append(visual_extent({"kind":KINDS[label-1],"box":box,"score":score},width,height))
    return suppress(result)


def window_starts(length: int, size: int, stride: int, minimum=0, maximum=None):
    """Keep a stable raster-aligned grid and only windows intersecting the core."""
    maximum=length if maximum is None else maximum
    last=max(0,length-size)
    starts=list(range(0,last+1,stride))
    if starts[-1]!=last:starts.append(last)
    return [start for start in starts if start<maximum and start+size>minimum]


def predict_scene(model,values:torch.Tensor,valid:np.ndarray,modality:str,threshold:float):
    """Evaluate the same overlapping window detector used in production scans."""
    size=256
    overlap=128 if modality=="VISUAL" else 32
    height,width=valid.shape
    predictions=[]
    for row in window_starts(height,size,size-overlap):
        for column in window_starts(width,size,size-overlap):
            covered=valid[row:row+size,column:column+size]
            if covered.mean()<.5:continue
            patch=values[:,row:row+size,column:column+size]
            if isinstance(model,OwlBootstrap):items=model.predict(patch,threshold)
            else:items=(predict_visual if modality=="VISUAL" else predict_terrain)(model,patch,threshold)
            for item in items:
                left,top,right,bottom=item["box"]
                cy,cx=min(covered.shape[0]-1,int((top+bottom)/2)),min(covered.shape[1]-1,int((left+right)/2))
                if covered[cy,cx]:predictions.append({**item,"box":[left+column,top+row,right+column,bottom+row]})
    # Match the default API object-result policy. Raw broad boxes are retained
    # in scan receipts for audit/review, not counted as localized object output.
    return [item for item in suppress(predictions) if "OBJECT_EXTENT_UNRESOLVED" not in item.get("reviewFlags",[])]


class OwlBootstrap:
    def __init__(self, models_root: Path):
        from transformers import OwlViTProcessor, OwlViTForObjectDetection
        path=models_root/"owlvit-base-patch32"
        self.processor=OwlViTProcessor.from_pretrained(path,local_files_only=True)
        self.model=OwlViTForObjectDetection.from_pretrained(path,local_files_only=True,low_cpu_mem_usage=True).eval()
        # Open-vocabulary proposals need competing explanations. With only rock
        # prompts, a parasol's best available label was necessarily a rock.
        # These are model hypotheses, never human absence/training labels.
        self.prompts=[*OWL_ROCK_PROMPTS,*OWL_DISTRACTOR_PROMPTS]

    def predict(self, values:torch.Tensor, threshold=OWL_SCORE_THRESHOLD):
        return self.predict_with_surfaces(values,threshold)[0]

    def predict_with_surfaces(self, values:torch.Tensor, threshold=OWL_SCORE_THRESHOLD):
        from PIL import Image
        image=Image.fromarray((values.permute(1,2,0).numpy()*255).clip(0,255).astype(np.uint8))
        inputs=self.processor(text=[self.prompts],images=image,return_tensors="pt")
        with torch.inference_mode():
            output=self.model(**inputs)
        return (owl_rock_predictions(output.logits[0],output.pred_boxes[0],image.width,image.height,threshold),
                owl_surface_predictions(output.logits[0],output.pred_boxes[0],image.width,image.height))


def owl_rock_predictions(logits,normalized_boxes,width,height,threshold=OWL_SCORE_THRESHOLD):
    """A rock proposal must beat every competing class for the same object box.

    OWL sigmoid scores are uncalibrated ranks. Equal evidence stays unresolved;
    no threshold here establishes that an object is a climbable or safe rock.
    """
    if logits.ndim!=2 or logits.shape[1]!=len(OWL_ROCK_PROMPTS)+len(OWL_DISTRACTOR_PROMPTS) or normalized_boxes.shape!=(logits.shape[0],4):
        raise ValueError("visual bootstrap output differs from the reviewed prompt policy")
    positive,labels=logits[:,:len(OWL_ROCK_PROMPTS)].max(dim=-1)
    competing=logits[:,len(OWL_ROCK_PROMPTS):].max(dim=-1).values
    scores=positive.sigmoid()
    selected=(positive>competing)&(scores>threshold)&torch.isfinite(logits).all(dim=-1)&torch.isfinite(normalized_boxes).all(dim=-1)
    predictions=[]
    for native,score,label in zip(normalized_boxes[selected].tolist(),scores[selected].tolist(),labels[selected].tolist()):
        x,y,w,h=native
        box=[max(0,(x-w/2)*width),max(0,(y-h/2)*height),min(width,(x+w/2)*width),min(height,(y+h/2)*height)]
        if box[2]>box[0] and box[3]>box[1]:
            predictions.append(visual_extent({"kind":"BOULDER" if label<3 else "LOW_CLIFF","box":box,"score":score},width,height))
    return suppress(predictions)


def owl_surface_predictions(logits,normalized_boxes,width,height):
    """Retain strong competing object explanations for context review, not labels."""
    if logits.ndim!=2 or logits.shape[1]!=len(OWL_ROCK_PROMPTS)+len(OWL_DISTRACTOR_PROMPTS) or normalized_boxes.shape!=(logits.shape[0],4):
        raise ValueError("visual bootstrap output differs from the reviewed prompt policy")
    scores,labels=logits[:,len(OWL_ROCK_PROMPTS):].sigmoid().max(dim=-1)
    rock_scores=logits[:,:len(OWL_ROCK_PROMPTS)].sigmoid().max(dim=-1).values
    selected=(scores>=.1)&(scores>=2*rock_scores)&torch.isfinite(logits).all(dim=-1)&torch.isfinite(normalized_boxes).all(dim=-1)
    result=[]
    for native,score,rock_score,label in zip(normalized_boxes[selected].tolist(),scores[selected].tolist(),rock_scores[selected].tolist(),labels[selected].tolist()):
        x,y,w,h=native
        box=[max(0,(x-w/2)*width),max(0,(y-h/2)*height),min(width,(x+w/2)*width),min(height,(y+h/2)*height)]
        if box[2]>box[0] and box[3]>box[1]:
            result.append(visual_extent({"kind":OWL_SURFACE_KINDS[label],"box":box,"score":score,"rockScore":rock_score},width,height))
    return suppress(result,maximum=1000)


def geometry_predictions(root:Path,scene:dict,threshold:float):
    import importlib.util
    specification=importlib.util.spec_from_file_location("discovery_geometric_baseline",Path(__file__).with_name("discover-terrain.py"))
    module=importlib.util.module_from_spec(specification)
    specification.loader.exec_module(module)
    path=resolve_artifact(root,scene["raster"])
    window=Window(scene["window"]["column"],scene["window"]["row"],scene["window"]["width"],scene["window"]["height"])
    with rasterio.open(path) as source:
        core=list(rasterio.windows.bounds(window,source.transform))
        result=module.run({"schemaVersion":1,"contract":"topomare.rockdev.discovery-native-request.v1","analysisPath":str(path),
            "sourceId":scene["sourceId"],"sourceSha256":scene["sourceSha256"],"coreBounds":core})
        predictions=[]
        for candidate in result["candidates"]:
            if candidate["kind"] not in KINDS or candidate["score"]<threshold:continue
            vertices=candidate["footprint"]["coordinates"][0]
            xs,ys=transform_coordinates("EPSG:4326",source.crs,[p[0] for p in vertices],[p[1] for p in vertices])
            pixels=[~source.transform*(x,y) for x,y in zip(xs,ys)]
            box=[max(0,min(p[0] for p in pixels)-window.col_off),max(0,min(p[1] for p in pixels)-window.row_off),
                 min(window.width,max(p[0] for p in pixels)-window.col_off),min(window.height,max(p[1] for p in pixels)-window.row_off)]
            if box[2]>box[0] and box[3]>box[1]:predictions.append({"kind":candidate["kind"],"box":box,"score":candidate["score"]})
        return predictions


def evaluate(payload:dict,root:Path,models_root:Path,output_dir:Path,image_digest:str):
    started=time.monotonic()
    snapshot,snapshot_sha=payload["snapshot"],payload["snapshotSha256"]
    validate_snapshot(snapshot,snapshot_sha)
    architecture="TERRAIN_FCN_V1" if snapshot["modality"]=="LIDAR" else "MOBILENET_FRCNN_V1"
    if payload["model"]["architecture"]!=architecture or payload.get("baselineModel") and payload["baselineModel"]["architecture"]!=architecture:
        raise ValueError("evaluation model architecture differs from held-out modality")
    partition=payload.get("partition","TEST")
    scenes=sorted((scene for scene in snapshot["scenes"] if scene["partition"]==partition),key=lambda scene:scene["sceneId"])
    if not scenes:
        raise ValueError("evaluation needs fully reviewed held-out scenes")
    configuration_sha=digest(payload)
    checkpoint_path=output_dir/"evaluation.json"
    retained={"configurationSha256":configuration_sha,"imageDigest":image_digest,"scenes":{}}
    if checkpoint_path.exists():
        retained=read_json(checkpoint_path)
        if retained.get("configurationSha256")!=configuration_sha or retained.get("imageDigest")!=image_digest:
            raise ValueError("evaluation checkpoint belongs to another immutable work item or worker image")
    baseline=payload.get("baselineModel")
    baseline_engine=payload.get("baselineEngine")
    if bool(baseline)==bool(baseline_engine):
        raise ValueError("evaluation requires exactly one explicit current baseline")
    for column,reference in [("predictions",payload["model"]),("baselinePredictions",baseline)]:
        if all(column in retained["scenes"].get(scene["sceneId"],{}) for scene in scenes):
            continue
        model=load_model(root,reference,models_root).eval() if reference else (OwlBootstrap(models_root) if baseline_engine=="OWL_VIT" else None)
        for scene in scenes:
            prior=retained["scenes"].setdefault(scene["sceneId"],{"sceneId":scene["sceneId"],"sourceSha256":scene["sourceSha256"],"annotationSha256":scene["annotationSha256"]})
            if column in prior:
                continue
            if STOP_REQUESTED or time.monotonic()-started>=payload.get("maxSeconds",840):
                break
            # Baseline executes the actual bootstrap detector over the same whole
            # scene, not a zero baseline or predictions restricted to known boxes.
            if model is None:
                predictions=geometry_predictions(root,scene,payload.get("baselineScoreThreshold",.35))
            else:
                values,valid=read_scene(root,scene)
                threshold=payload.get("scoreThreshold",.35) if column=="predictions" else payload.get("baselineScoreThreshold",OWL_SCORE_THRESHOLD if baseline_engine=="OWL_VIT" else .35)
                predictions=predict_scene(model,values,valid,snapshot["modality"],threshold)
            prior[column]=[prediction for prediction in predictions if prediction["kind"] in snapshot["candidateKinds"]]
            atomic_json(checkpoint_path,retained)
        del model
        gc.collect()
        if STOP_REQUESTED or time.monotonic()-started>=payload.get("maxSeconds",840):
            break
    completed=all("predictions" in retained["scenes"].get(scene["sceneId"],{}) and
        "baselinePredictions" in retained["scenes"].get(scene["sceneId"],{}) for scene in scenes)
    atomic_json(checkpoint_path,retained)
    receipt={"schemaVersion":1,"contract":"topomare.rockdev.discovery-evaluation-receipt.v1",
        "snapshotId":snapshot["snapshotId"],"snapshotSha256":snapshot_sha,"modelSha256":payload["model"]["sha256"],
        "partition":partition,"scoreThreshold":payload.get("scoreThreshold",.35),"iouThreshold":payload.get("iouThreshold",.5),
        "baselineScoreThreshold":payload.get("baselineScoreThreshold",OWL_SCORE_THRESHOLD if baseline_engine=="OWL_VIT" else .35),
        "status":"COMPLETED" if completed else "CHECKPOINT","checkpoint":retain_artifact(root,checkpoint_path,"application/json"),
        "scenes":[retained["scenes"][scene["sceneId"]] for scene in scenes if "predictions" in retained["scenes"].get(scene["sceneId"],{})],
        "evaluatorSha256":file_hash(Path(__file__),4*1024**2)[0],"imageDigest":image_digest,"resources":resource_usage(started)}
    if baseline:
        receipt["baselineModelSha256"]=baseline["sha256"]
    else:
        receipt["baselineEngine"]=baseline_engine
    return receipt


def boulder_height_range(configuration):
    minimum = configuration.get("minimumBoulderHeightMetres", 2.)
    maximum = configuration.get("maximumBoulderHeightMetres", 10.)
    if any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value)
           for value in (minimum, maximum)) or not 1 <= minimum <= maximum <= 10:
        raise ValueError("boulder exposed-height range exceeds the reviewed 10 m maximum")
    return float(minimum), float(maximum)


def pixel_candidate(prediction:dict,source,source_id:str,source_sha:str,engine:str,offset_x:int,offset_y:int,core_bounds:list|None):
    left,top,right,bottom=prediction["box"]
    left,right,top,bottom=left+offset_x,right+offset_x,top+offset_y,bottom+offset_y
    x,y=source.transform*((left+right)/2,(top+bottom)/2)
    if core_bounds and not (core_bounds[0]<=x<core_bounds[2] and core_bounds[1]<=y<core_bounds[3]):
        return None
    native_corners=[source.transform*point for point in ((left,top),(right,top),(right,bottom),(left,bottom),(left,top))]
    longitudes,latitudes=transform_coordinates(source.crs,"EPSG:4326",[point[0] for point in native_corners],[point[1] for point in native_corners])
    lon,lat=transform_coordinates(source.crs,"EPSG:4326",[x],[y])
    footprint={"type":"Polygon","coordinates":[[[a,b] for a,b in zip(longitudes,latitudes)]]}
    area=max(.000001,(right-left)*(bottom-top)*abs(source.transform.a*source.transform.e-source.transform.b*source.transform.d))
    # Neither the independent terrain head nor the image detector measures an
    # exposed top-to-base height. A box's pixel/metre span is horizontal extent,
    # not height; even a trained model's lead requires that range to be checked.
    flags=["HEIGHT_UNVERIFIED","HEIGHT_RANGE_REVIEW_REQUIRED",*prediction.get("reviewFlags",[])]
    if prediction["kind"]=="LOW_CLIFF":
        flags.extend(["BASE_GEOMETRY_UNVERIFIED","FACE_ATTACHMENT_UNVERIFIED"])
    return {"stableKey":digest({"source":source_sha,"engine":engine,"kind":prediction["kind"],"pixelBox":[round(left,2),round(top,2),round(right,2),round(bottom,2)]}),
        "kind":prediction["kind"],"location":{"type":"Point","coordinates":[lon[0],lat[0]]},"footprint":footprint,"base":None,"sourceFace":None,
        "metrics":{"heightMetres":None,"heightUncertaintyMetres":None,"faceSlopeDegrees":None,"baseMeanSlopeDegrees":None,
                   "baseP90SlopeDegrees":None,"baseMaxStepMetres":None,"prominenceMetres":None,"areaSquareMetres":area},
        "score":prediction["score"],"reasonCodes":["INDEPENDENT_VISUAL_OBJECT" if engine!="TERRAIN_FCN" else "INDEPENDENT_TERRAIN_OBJECT"],"reviewFlags":flags}


def pixel_surface_hypothesis(prediction,source,source_sha,core_bounds):
    left,top,right,bottom=prediction["box"]
    x,y=source.transform*((left+right)/2,(top+bottom)/2)
    if core_bounds and not (core_bounds[0]<=x<core_bounds[2] and core_bounds[1]<=y<core_bounds[3]):return None
    corners=[source.transform*point for point in ((left,top),(right,top),(right,bottom),(left,bottom),(left,top))]
    lon,lat=transform_coordinates(source.crs,"EPSG:4326",[p[0] for p in corners],[p[1] for p in corners])
    return {"stableKey":digest({"source":source_sha,"surfacePolicy":OWL_BOOTSTRAP_VERSION,"kind":prediction["kind"],
                "pixelBox":[round(value,2) for value in prediction["box"]]}),"kind":prediction["kind"],
        "footprint":{"type":"Polygon","coordinates":[[[a,b] for a,b in zip(lon,lat)]]},
        "score":prediction["score"],"rockScore":prediction["rockScore"],"reviewFlags":prediction.get("reviewFlags",[])}


def scan(request:dict,root:Path,models_root:Path,output_dir:Path,image_digest:str):
    """Resume independent full-raster inference; request paths come only from the worker."""
    started=time.monotonic()
    modality=request["modality"]
    model_reference=request.get("model")
    if model_reference and model_reference["architecture"]!=("TERRAIN_FCN_V1" if modality=="LIDAR" else "MOBILENET_FRCNN_V1"):
        raise ValueError("scan model architecture differs from source modality")
    if modality=="LIDAR" and not model_reference:
        raise ValueError("learned terrain discovery requires an activated terrain model")
    engine="TERRAIN_FCN" if modality=="LIDAR" else ("VISUAL_DETECTOR" if model_reference else "OWL_VIT")
    configuration=request.get("configuration",{})
    minimum_boulder_height, maximum_boulder_height = boulder_height_range(configuration)
    if engine=="OWL_VIT" and configuration.get("bootstrapPolicy",OWL_BOOTSTRAP_VERSION)!=OWL_BOOTSTRAP_VERSION:
        raise ValueError("bootstrap policy differs from this worker image")
    if modality=="VISUAL" and configuration.get("objectExtentPolicy",OBJECT_EXTENT_POLICY)!=OBJECT_EXTENT_POLICY:
        raise ValueError("object extent policy differs from this worker image")
    window_size=int(configuration.get("visualWindowPixels",256) if modality=="VISUAL" else configuration.get("terrainWindowPixels",256))
    if not 64<=window_size<=512:
        raise ValueError("inference windows must be 64–512 pixels")
    overlap=min(window_size//2,max(16,int(configuration.get("visualWindowOverlapPixels",128) if modality=="VISUAL" else configuration.get("terrainWindowOverlapPixels",32))))
    stride=window_size-overlap
    threshold=float(configuration.get("visualScoreThreshold",OWL_SCORE_THRESHOLD if not model_reference else .35) if modality=="VISUAL" else configuration.get("terrainModelScoreThreshold",.35))
    if not 0<=threshold<=1:
        raise ValueError("invalid discovery score threshold")
    max_seconds=min(900,float(request.get("maxSeconds",840)))
    checkpoint_path=output_dir/"scan.json"
    configuration_sha=digest({"request":{key:value for key,value in request.items() if key!="maxSeconds"},
        "bootstrapVersion":OWL_BOOTSTRAP_VERSION if engine=="OWL_VIT" else None,"scoreThreshold":threshold,
        "windowPixels":window_size,"overlapPixels":overlap,"objectExtentPolicy":OBJECT_EXTENT_POLICY if modality=="VISUAL" else None,
        "minimumBoulderHeightMetres":minimum_boulder_height,"maximumBoulderHeightMetres":maximum_boulder_height})
    checkpoint={"configurationSha256":configuration_sha,"imageDigest":image_digest,"cursor":0,"predictions":[],"surfaceHypotheses":[]}
    if checkpoint_path.exists():
        checkpoint=read_json(checkpoint_path)
        if checkpoint.get("configurationSha256")!=configuration_sha or checkpoint.get("imageDigest")!=image_digest:
            raise ValueError("scan checkpoint belongs to another model/source or worker image")
    model=load_model(root,model_reference,models_root).eval() if model_reference else OwlBootstrap(models_root)
    source_path=Path(request["analysisPath"])
    if not source_path.is_absolute() or source_path.is_symlink():
        raise ValueError("scan raster must be a worker-resolved file")
    completed=False
    with rasterio.Env(GDAL_CACHEMAX=64*1024**2,GDAL_NUM_THREADS="1"),rasterio.open(source_path) as source:
        if source.crs is None or str(source.crs) not in ("EPSG:3763","EPSG:5014","EPSG:5015","EPSG:5016"):
            raise ValueError("discovery raster must use its native metric CRS")
        if modality=="LIDAR" and source.count!=1 or modality=="VISUAL" and source.count<3:
            raise ValueError("raster bands differ from selected modality")
        mask_statistics=policy_statistics(source.tags())
        pixel_core=(0,0,source.width,source.height)
        if request.get("coreBounds"):
            west,south,east,north=request["coreBounds"]
            pixels=[~source.transform*(x,y) for x,y in ((west,south),(east,north))]
            pixel_core=(min(p[0] for p in pixels),min(p[1] for p in pixels),max(p[0] for p in pixels),max(p[1] for p in pixels))
        rows=window_starts(source.height,window_size,stride,pixel_core[1],pixel_core[3])
        columns=window_starts(source.width,window_size,stride,pixel_core[0],pixel_core[2])
        if not rows or not columns:raise ValueError("scan core does not intersect its prepared raster")
        total=len(rows)*len(columns)
        for index in range(checkpoint["cursor"],total):
            if STOP_REQUESTED or time.monotonic()-started>=max_seconds:
                break
            row,col=rows[index//len(columns)],columns[index%len(columns)]
            window=Window(col,row,min(window_size,source.width-col),min(window_size,source.height-row))
            surface_predictions=[]
            if modality=="LIDAR":
                data=source.read(1,window=window,masked=True)
                valid=~np.ma.getmaskarray(data)&np.isfinite(data.filled(np.nan))
                core_left=max(0,int(math.ceil(pixel_core[0]-col)))
                core_top=max(0,int(math.ceil(pixel_core[1]-row)))
                core_right=min(valid.shape[1],int(math.ceil(pixel_core[2]-col)))
                core_bottom=min(valid.shape[0],int(math.ceil(pixel_core[3]-row)))
                if core_right<=core_left or core_bottom<=core_top or not valid[core_top:core_bottom,core_left:core_right].any():
                    checkpoint["cursor"]=index+1
                    continue
                values=torch.from_numpy((policy_terrain_features if mask_statistics else terrain_features)(data.filled(np.nan),valid,abs(source.res[0])))
                predictions=predict_terrain(model,values,threshold)
            else:
                data=source.read([1,2,3],window=window,masked=True)
                valid=~np.any(np.ma.getmaskarray(data),axis=0)
                core_left=max(0,int(math.ceil(pixel_core[0]-col)))
                core_top=max(0,int(math.ceil(pixel_core[1]-row)))
                core_right=min(valid.shape[1],int(math.ceil(pixel_core[2]-col)))
                core_bottom=min(valid.shape[0],int(math.ceil(pixel_core[3]-row)))
                if core_right<=core_left or core_bottom<=core_top or not valid[core_top:core_bottom,core_left:core_right].any():
                    checkpoint["cursor"]=index+1
                    continue
                divisor=float(np.iinfo(data.dtype).max) if np.issubdtype(data.dtype,np.integer) else 1.0
                values=torch.from_numpy(np.clip(data.filled(0).astype(np.float32)/divisor,0,1))
                if model_reference:predictions=predict_visual(model,values,threshold)
                else:predictions,surface_predictions=model.predict_with_surfaces(values,threshold)
            for prediction in predictions:
                l,t,r,b=prediction["box"]
                cy,cx=min(valid.shape[0]-1,int((t+b)/2)),min(valid.shape[1]-1,int((l+r)/2))
                if not bool(valid[cy,cx]) or (mask_statistics and not supported_box(valid,prediction['box'])):
                    continue
                prediction={**prediction,"box":[l+col,t+row,r+col,b+row]}
                checkpoint["predictions"].append(prediction)
            for hypothesis in surface_predictions:
                l,t,r,b=hypothesis["box"]
                cy,cx=min(valid.shape[0]-1,int((t+b)/2)),min(valid.shape[1]-1,int((l+r)/2))
                if valid[cy,cx] and (not mask_statistics or supported_box(valid,hypothesis['box'])):checkpoint["surfaceHypotheses"].append({**hypothesis,"box":[l+col,t+row,r+col,b+row]})
            if len(checkpoint["predictions"])>25000:
                checkpoint["predictions"]=suppress(checkpoint["predictions"],maximum=20000)
            if len(checkpoint["surfaceHypotheses"])>10000:
                checkpoint["surfaceHypotheses"]=suppress(checkpoint["surfaceHypotheses"],maximum=5000)
            checkpoint["cursor"]=index+1
            if index%10==0:
                atomic_json(checkpoint_path,checkpoint)
        completed=checkpoint["cursor"]>=total
        checkpoint["predictions"]=suppress(checkpoint["predictions"],maximum=20000)
        checkpoint["surfaceHypotheses"]=suppress(checkpoint["surfaceHypotheses"],maximum=5000)
        atomic_json(checkpoint_path,checkpoint)
        candidates=[]
        for prediction in checkpoint["predictions"]:
            candidate=pixel_candidate(prediction,source,request["sourceId"],request["sourceSha256"],engine,0,0,request.get("coreBounds"))
            if candidate: candidates.append(candidate)
        run={"schemaVersion":1,"contract":"topomare.rockdev.discovery-native-run.v1","modality":modality,"engine":engine,
            "sourceEvidence":{"sourceId":request["sourceId"],"sourceSha256":request["sourceSha256"],"crs":str(source.crs),
                              "resolutionMetres":abs(source.res[0]),"metricBounds":list(source.bounds),**({"coreBounds":request["coreBounds"]} if request.get("coreBounds") else {})},
            "candidates":candidates,"statistics":{**mask_statistics,"windowsCompleted":checkpoint["cursor"],"windowsTotal":total,"complete":completed,
                "modelVersion":model_reference["modelVersion"] if model_reference else "owlvit-"+MODEL_REVISION+"-"+OWL_BOOTSTRAP_VERSION,
                **({"modelSha256":model_reference["sha256"],"snapshotSha256":model_reference["snapshotSha256"]} if model_reference else {}),
                "windowPixels":window_size,"overlapPixels":overlap,
                "minimumBoulderHeightMetres":minimum_boulder_height,"maximumBoulderHeightMetres":maximum_boulder_height,
                "heightRangeReviewRequired":True,
                "objectExtentPolicy":OBJECT_EXTENT_POLICY if modality=="VISUAL" else "NOT_APPLICABLE",
                "unresolvedObjectExtents":sum("OBJECT_EXTENT_UNRESOLVED" in candidate["reviewFlags"] for candidate in candidates),
                "scoreThreshold":threshold,"heightVerification":"PENDING_GEOMETRY_OR_HUMAN_REVIEW"}}
        if engine=="OWL_VIT":
            run["surfaceHypotheses"]=[hypothesis for prediction in checkpoint["surfaceHypotheses"]
                if (hypothesis:=pixel_surface_hypothesis(prediction,source,request["sourceSha256"],request.get("coreBounds")))]
    return {"status":"COMPLETED" if completed else "CHECKPOINT","checkpoint":retain_artifact(root,checkpoint_path,"application/json"),
            "run":run,"resources":resource_usage(started)}
