#!/usr/bin/env python3
"""Development-only deterministic trainer for Rockdev's compact terrain CNN."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import stat
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

# These must be fixed before NumPy loads a BLAS implementation.
for variable in (
    "OMP_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "MKL_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
    "NUMEXPR_NUM_THREADS",
):
    os.environ[variable] = "1"

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view


CHANNELS = ("slope", "roughness", "localRelief", "curvature")
FILTERS = 8
EPOCHS = 200
BATCH_SIZE = 32
LEARNING_RATE = 0.001
L2 = 0.0001
MAXIMUM_PAGE_BYTES = 16 * 1024 * 1024
MAXIMUM_LABELS = 100_000


def absolute_path(value: str) -> Path:
    path = Path(value)
    if not path.is_absolute() or path.resolve() != path or path == Path("/"):
        raise argparse.ArgumentTypeError("trainer paths must be absolute and normalized")
    return path


def canonical_datetime(value: str) -> str:
    import datetime as dt

    if not value.endswith("Z"):
        raise argparse.ArgumentTypeError("trained-at must be canonical UTC")
    try:
        parsed = dt.datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError as error:
        raise argparse.ArgumentTypeError("trained-at is invalid") from error
    canonical = parsed.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    if canonical != value:
        raise argparse.ArgumentTypeError("trained-at must use millisecond UTC precision")
    return value


def sha256(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def canonical_number(value: float | int) -> str:
    if isinstance(value, bool):
        raise TypeError("boolean is not a number")
    if isinstance(value, int):
        return str(value)
    number = float(value)
    if not math.isfinite(number):
        raise TypeError("non-finite number is not valid JSON")
    if number == 0:
        return "0"
    text = repr(number).lower()
    if "e" not in text:
        return text
    coefficient, exponent_text = text.split("e", 1)
    exponent = int(exponent_text)
    negative = coefficient.startswith("-")
    unsigned = coefficient[1:] if negative else coefficient
    integer, dot, fraction = unsigned.partition(".")
    digits = integer + (fraction if dot else "")
    decimal_index = len(integer) + exponent
    if decimal_index <= 0:
        expanded = "0." + ("0" * -decimal_index) + digits
    elif decimal_index >= len(digits):
        expanded = digits + ("0" * (decimal_index - len(digits)))
    else:
        expanded = digits[:decimal_index] + "." + digits[decimal_index:]
    return ("-" if negative else "") + expanded


def canonical_json(value: Any) -> str:
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, (int, float)):
        return canonical_number(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(item) for item in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(
            canonical_json(key) + ":" + canonical_json(value[key])
            for key in sorted(value)
        ) + "}"
    raise TypeError(f"unsupported canonical JSON value: {type(value).__name__}")


def read_token(path: Path) -> str:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        metadata = os.fstat(descriptor)
        if (
            not stat.S_ISREG(metadata.st_mode)
            or metadata.st_size < 32
            or metadata.st_size > 4096
            or metadata.st_mode & 0o077
        ):
            raise ValueError("training credential is not one owner-only bounded file")
        token = os.read(descriptor, metadata.st_size).decode("utf-8").strip()
    finally:
        os.close(descriptor)
    if len(token) < 32 or any(character in token for character in "\r\n\0"):
        raise ValueError("training credential is invalid")
    return token


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        raise ValueError("authenticated detector requests cannot redirect")


def api_json(origin: str, path: str, token: str,
             publication: dict[str, Any] | None = None) -> dict[str, Any]:
    maximum_bytes = MAXIMUM_PAGE_BYTES if publication is None else 16_384
    request = urllib.request.Request(
        origin + path,
        data=None if publication is None else canonical_json(publication).encode("utf-8"),
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json", "Content-Type": "application/json"},
        method="GET" if publication is None else "POST",
    )
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=60) as response:
            declared = int(response.headers.get("Content-Length", "0"))
            if declared > maximum_bytes:
                raise ValueError("training snapshot page exceeds its byte bound")
            body = response.read(maximum_bytes + 1)
    except urllib.error.HTTPError as error:
        detail = error.read(4096).decode("utf-8", errors="replace")
        raise RuntimeError(f"training snapshot API returned {error.code}: {detail}") from error
    if len(body) > maximum_bytes:
        raise ValueError("training snapshot page exceeds its byte bound")
    document = json.loads(body.decode("utf-8"))
    if not isinstance(document, dict):
        raise ValueError("training snapshot response must be one object")
    return document


def load_snapshot(
    origin: str, snapshot_id: str, token: str
) -> dict[str, Any]:
    cursor = 0
    items: list[dict[str, Any]] = []
    metadata: dict[str, Any] | None = None
    while True:
        page = api_json(
            origin,
            "/internal/v2/rockdev/detector-training-snapshots/"
            + urllib.parse.quote(snapshot_id, safe="")
            + f"?cursor={cursor}",
            token,
        )
        page_metadata = {key: page.get(key) for key in (
            "snapshotId", "snapshotSha256", "cutoffAt", "labelCount",
            "positiveCount", "negativeCount",
        )}
        page_metadata["areaPlaceId"] = page.get("areaPlaceId")
        page_metadata["areaGeometryRevision"] = page.get("areaGeometryRevision")
        page_metadata["sourceReleaseIds"] = [page.get("sourceReleaseId")]
        if metadata is None:
            metadata = page_metadata
        elif metadata != page_metadata:
            raise ValueError("training snapshot metadata changed between pages")
        page_items = page.get("items")
        if not isinstance(page_items, list) or len(page_items) > 100:
            raise ValueError("training snapshot page has an invalid item list")
        for item in page_items:
            if not isinstance(item, dict) or item.get("ordinal") != len(items):
                raise ValueError("training snapshot ordinals are not contiguous")
            if item.get("sourceKind") not in ("CANDIDATE_LABEL", "MANUAL_BOULDER") or (
                item["sourceKind"] == "CANDIDATE_LABEL" and item.get("candidateEpoch") != 4
            ):
                raise ValueError("retired examples cannot enter current CNN training")
            channels = item.get("channels")
            if not isinstance(channels, dict) or sha256(
                canonical_json(channels).encode("utf-8")
            ) != item.get("featureSha256"):
                raise ValueError("training feature digest differs from its retained channels")
            items.append(item)
            if len(items) > MAXIMUM_LABELS:
                raise ValueError("training snapshot exceeds its label bound")
        next_cursor = page.get("nextCursor")
        if next_cursor is None:
            break
        if not isinstance(next_cursor, int) or next_cursor != len(items) or next_cursor <= cursor:
            raise ValueError("training snapshot cursor did not advance deterministically")
        cursor = next_cursor
    assert metadata is not None
    if metadata["snapshotId"] != snapshot_id:
        raise ValueError("training response belongs to another snapshot")
    if len(items) != metadata["labelCount"]:
        raise ValueError("training snapshot item count differs from its declaration")
    return {**metadata, "items": items}


def terrain_heuristic(channels: np.ndarray) -> np.ndarray:
    slope = np.maximum(0, channels[:, 0].mean(axis=(1, 2)))
    roughness = np.maximum(0, channels[:, 1].mean(axis=(1, 2)))
    relief = np.maximum(0, channels[:, 2].mean(axis=(1, 2)))
    curvature = np.abs(channels[:, 3]).mean(axis=(1, 2))
    return np.clip(slope * 0.25 + roughness * 0.30 + relief * 0.30 + curvature * 0.15, 0, 1)


def forward(
    inputs: np.ndarray,
    kernels: np.ndarray,
    filter_bias: np.ndarray,
    dense: np.ndarray,
    dense_bias: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    windows = sliding_window_view(inputs, (3, 3), axis=(2, 3))
    convolution = np.einsum("bcxyij,fcij->bfxy", windows, kernels, optimize=False)
    convolution += filter_bias[None, :, None, None]
    pooled = np.maximum(0, convolution).mean(axis=(2, 3))
    logits = pooled @ dense + dense_bias[0]
    probabilities = 1 / (1 + np.exp(-np.clip(logits, -40, 40)))
    return probabilities, convolution, pooled, windows


def train(snapshot: dict[str, Any]) -> tuple[dict[str, Any], dict[str, int | float]]:
    items = snapshot["items"]
    inputs = np.asarray([
        [item["channels"][channel] for channel in CHANNELS]
        for item in items
    ], dtype=np.float64).reshape((-1, 4, 16, 16))
    labels = np.asarray([1.0 if item["truth"] else 0.0 for item in items], dtype=np.float64)
    training = np.asarray([item["partition"] == "TRAIN" for item in items], dtype=bool)
    holdout = ~training
    training_labels = labels[training]
    if (
        training_labels.size < 2
        or np.count_nonzero(training_labels == 1) == 0
        or np.count_nonzero(training_labels == 0) == 0
        or np.count_nonzero(holdout) == 0
    ):
        raise ValueError("spatial split must contain both training classes and a holdout")
    seed = int(snapshot["snapshotSha256"][:8], 16)
    random = np.random.default_rng(seed)
    kernels = random.normal(0, math.sqrt(2 / 36), size=(FILTERS, 4, 3, 3))
    filter_bias = np.zeros(FILTERS, dtype=np.float64)
    dense = random.normal(0, math.sqrt(2 / FILTERS), size=FILTERS)
    dense_bias = np.zeros(1, dtype=np.float64)
    parameters = (kernels, filter_bias, dense, dense_bias)
    first_moment = tuple(np.zeros_like(parameter) for parameter in parameters)
    second_moment = tuple(np.zeros_like(parameter) for parameter in parameters)
    positive_weight = training_labels.size / (2 * np.count_nonzero(training_labels == 1))
    negative_weight = training_labels.size / (2 * np.count_nonzero(training_labels == 0))
    training_indices = np.flatnonzero(training)
    step = 0
    for _epoch in range(EPOCHS):
        ordered_indices = random.permutation(training_indices)
        for start in range(0, training_indices.size, BATCH_SIZE):
            batch_indices = ordered_indices[start:start + BATCH_SIZE]
            batch_inputs = inputs[batch_indices]
            batch_labels = labels[batch_indices]
            probabilities, convolution, pooled, windows = forward(
                batch_inputs, kernels, filter_bias, dense, dense_bias
            )
            weights = np.where(batch_labels == 1, positive_weight, negative_weight)
            gradient_logits = weights * (probabilities - batch_labels) / batch_labels.size
            gradient_dense = pooled.T @ gradient_logits + L2 * dense
            gradient_dense_bias = np.asarray([gradient_logits.sum()])
            gradient_pooled = gradient_logits[:, None] * dense[None, :]
            gradient_convolution = (
                gradient_pooled[:, :, None, None]
                * (convolution > 0)
                / (convolution.shape[2] * convolution.shape[3])
            )
            gradient_kernels = np.einsum(
                "bcxyij,bfxy->fcij", windows, gradient_convolution, optimize=False
            ) + L2 * kernels
            gradient_filter_bias = gradient_convolution.sum(axis=(0, 2, 3))
            gradients = (
                gradient_kernels,
                gradient_filter_bias,
                gradient_dense,
                gradient_dense_bias,
            )
            step += 1
            for index, (parameter, gradient) in enumerate(zip(parameters, gradients, strict=True)):
                first_moment[index][...] = 0.9 * first_moment[index] + 0.1 * gradient
                second_moment[index][...] = 0.999 * second_moment[index] + 0.001 * gradient * gradient
                corrected_first = first_moment[index] / (1 - 0.9**step)
                corrected_second = second_moment[index] / (1 - 0.999**step)
                parameter -= LEARNING_RATE * corrected_first / (np.sqrt(corrected_second) + 1e-8)
    holdout_probabilities, _convolution, _pooled, _windows = forward(
        inputs[holdout], kernels, filter_bias, dense, dense_bias
    )
    holdout_heuristic = terrain_heuristic(inputs[holdout])
    predicted = (
        (holdout_heuristic >= 0.35)
        & (holdout_probabilities >= 0.50)
        & (holdout_heuristic * 0.45 + holdout_probabilities * 0.55 >= 0.55)
    )
    truth = labels[holdout] == 1
    true_positive = int(np.count_nonzero(predicted & truth))
    false_positive = int(np.count_nonzero(predicted & ~truth))
    true_negative = int(np.count_nonzero(~predicted & ~truth))
    false_negative = int(np.count_nonzero(~predicted & truth))
    predicted_positives = true_positive + false_positive
    holdout_receipt: dict[str, int | float] = {
        "truePositive": true_positive,
        "falsePositive": false_positive,
        "trueNegative": true_negative,
        "falseNegative": false_negative,
        "predictedPositives": predicted_positives,
        "precision": 0 if predicted_positives == 0 else true_positive / predicted_positives,
    }
    model_parameters = {
        "kernels": kernels,
        "filterBias": filter_bias,
        "dense": dense,
        "denseBias": dense_bias,
        "seed": seed,
    }
    return model_parameters, holdout_receipt


def atomic_write(path: Path, document: dict[str, Any]) -> None:
    if path.exists():
        raise FileExistsError(f"immutable trainer output already exists: {path.name}")
    temporary = path.parent / f".{path.name}.{uuid.uuid4()}.partial"
    encoded = (canonical_json(document) + "\n").encode("utf-8")
    descriptor = os.open(
        temporary,
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
        0o600,
    )
    try:
        remaining = memoryview(encoded)
        while remaining:
            written = os.write(descriptor, remaining)
            if written < 1:
                raise OSError("trainer output write made no progress")
            remaining = remaining[written:]
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    try:
        os.link(temporary, path, follow_symlinks=False)
    finally:
        os.unlink(temporary)
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--api-origin", required=True)
    parser.add_argument("--token-file", required=True, type=absolute_path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--snapshot-id")
    mode.add_argument("--publication-file", type=absolute_path,
                      help="Publish retained output without repeating training")
    parser.add_argument("--output", type=absolute_path)
    parser.add_argument("--tree-sha256")
    parser.add_argument("--trainer-image-digest")
    parser.add_argument("--trained-at", type=canonical_datetime)
    parser.add_argument("--model-version")
    parser.add_argument("--publish", action="store_true", help="Publish the current snapshot-bound model through the authenticated API")
    arguments = parser.parse_args()
    parsed_origin = urllib.parse.urlparse(arguments.api_origin)
    if (
        parsed_origin.scheme not in ("https", "http")
        or parsed_origin.username
        or parsed_origin.password
        or parsed_origin.path not in ("", "/")
        or parsed_origin.query
        or parsed_origin.fragment
        or (parsed_origin.scheme == "http" and parsed_origin.hostname not in (
            "127.0.0.1", "localhost", "api"
        ))
    ):
        parser.error("API origin must be exact credential-free HTTPS or private development HTTP")
    arguments.api_origin = arguments.api_origin.rstrip("/")
    if arguments.publication_file is not None:
        if any(value is not None for value in (arguments.output, arguments.tree_sha256,
                                               arguments.trainer_image_digest, arguments.trained_at,
                                               arguments.model_version)) or arguments.publish:
            parser.error("retained publication cannot include training options")
        return arguments
    if any(value is None for value in (arguments.output, arguments.tree_sha256,
                                      arguments.trainer_image_digest, arguments.trained_at)):
        parser.error("training requires output, tree-sha256, trainer-image-digest and trained-at")
    try:
        uuid.UUID(arguments.snapshot_id)
    except ValueError:
        parser.error("snapshot-id must be a UUID")
    if arguments.model_version is not None and (
        not arguments.model_version.strip()
        or len(arguments.model_version) > 255
        or any(character.isspace() for character in arguments.model_version)
    ):
        parser.error("model-version must be one bounded non-whitespace identifier")
    if not arguments.output.is_dir():
        parser.error("output must be an existing directory")
    if not isinstance(arguments.tree_sha256, str) or len(arguments.tree_sha256) != 64 or any(
        character not in "0123456789abcdef" for character in arguments.tree_sha256
    ):
        parser.error("tree-sha256 must be lowercase SHA-256")
    if (
        not isinstance(arguments.trainer_image_digest, str)
        or not arguments.trainer_image_digest.startswith("sha256:")
        or len(arguments.trainer_image_digest) != 71
        or any(character not in "0123456789abcdef" for character in arguments.trainer_image_digest[7:])
    ):
        parser.error("trainer-image-digest must be a sha256 OCI digest")
    return arguments


def publish_model(origin: str, token: str, publication: dict[str, Any]) -> None:
    if (not isinstance(publication, dict) or set(publication) != {"model", "receipt", "receiptSha256"}
            or not isinstance(publication["model"], dict) or not isinstance(publication["receipt"], dict)):
        raise ValueError("invalid retained model publication")
    model_sha256 = sha256(canonical_json(publication["model"]).encode("utf-8"))
    receipt_sha256 = sha256(canonical_json(publication["receipt"]).encode("utf-8"))
    version = publication["model"].get("modelVersion")
    if (not isinstance(version, str) or not version or publication["receipt"].get("modelVersion") != version
            or publication["receipt"].get("modelSha256") != model_sha256
            or publication["receiptSha256"] != receipt_sha256):
        raise ValueError("retained publication does not match its canonical digests")
    result = api_json(origin, "/internal/v2/rockdev/detector-models", token, publication)
    if (result.get("modelVersion") != version or result.get("modelSha256") != model_sha256
            or result.get("receiptSha256") != receipt_sha256):
        raise ValueError("model publication acknowledgement differs from retained artifacts")


def main() -> None:
    arguments = parse_arguments()
    token = read_token(arguments.token_file)
    if arguments.publication_file is not None:
        with os.fdopen(os.open(arguments.publication_file, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
            metadata = os.fstat(stream.fileno())
            if (not stat.S_ISREG(metadata.st_mode) or not 2 <= metadata.st_size <= 4_194_304
                    or metadata.st_mode & 0o077):
                raise ValueError("publication must be one bounded owner-only regular file")
            encoded = stream.read(4_194_305)
        if len(encoded) > 4_194_304:
            raise ValueError("publication exceeds its byte bound")
        publication = json.loads(encoded.decode("utf-8"))
        publish_model(arguments.api_origin, token, publication)
        print(canonical_json({"modelVersion": publication["model"]["modelVersion"], "published": True}))
        return
    snapshot = load_snapshot(
        arguments.api_origin, arguments.snapshot_id, token
    )
    parameters, holdout = train(snapshot)
    version = arguments.model_version or (
        "rockdev-compact-cnn-" + snapshot["snapshotSha256"][:16]
    )
    model = {
        "schemaVersion": 1,
        "contract": "topomare.rockdev.terrain-cnn.v1",
        "modelVersion": version,
        "inputSize": 16,
        "channelOrder": list(CHANNELS),
        "filters": [{
            "bias": float(parameters["filterBias"][index]),
            "kernels": {
                channel: [float(value) for value in parameters["kernels"][index, channel_index].reshape(-1)]
                for channel_index, channel in enumerate(CHANNELS)
            },
        } for index in range(FILTERS)],
        "denseWeights": [float(value) for value in parameters["dense"]],
        "denseBias": float(parameters["denseBias"][0]),
    }
    model_sha256 = sha256(canonical_json(model).encode("utf-8"))
    training_blocks = sorted({
        item["spatialBlock"] for item in snapshot["items"] if item["partition"] == "TRAIN"
    })
    holdout_blocks = sorted({
        item["spatialBlock"] for item in snapshot["items"] if item["partition"] == "HOLDOUT"
    })
    trainer_sha256 = sha256(Path(__file__).read_bytes())
    receipt = {
        "schemaVersion": 1,
        "contract": "topomare.rockdev.detector-training-receipt.v1",
        "modelVersion": version,
        "sourceReleaseIds": snapshot["sourceReleaseIds"],
        "snapshotId": snapshot["snapshotId"],
        "snapshotSha256": snapshot["snapshotSha256"],
        "split": {
            "algorithm": "sha256-block-mod3-v1",
            "blockSizeMetres": 2000,
            "trainingBlocks": training_blocks,
            "holdoutBlocks": holdout_blocks,
        },
        "code": {
            "treeSha256": arguments.tree_sha256,
            "trainerSha256": trainer_sha256,
        },
        "trainerImageDigest": arguments.trainer_image_digest,
        "hyperparameters": {
            "filters": FILTERS,
            "kernelSize": 3,
            "epochs": EPOCHS,
            "batchSize": BATCH_SIZE,
            "learningRate": LEARNING_RATE,
            "l2": L2,
            "loss": "class-balanced-binary-cross-entropy",
            "optimizer": "adam",
        },
        "thresholds": {"heuristic": 0.35, "model": 0.5, "ensemble": 0.55},
        "holdout": holdout,
        "seed": parameters["seed"],
        "modelSha256": model_sha256,
        "trainedAt": arguments.trained_at,
    }
    receipt_sha256 = sha256(canonical_json(receipt).encode("utf-8"))
    publication = {"model": model, "receipt": receipt, "receiptSha256": receipt_sha256}
    model_path = arguments.output / f"model-{model_sha256}.json"
    receipt_path = arguments.output / f"training-{receipt_sha256}.json"
    publication_path = arguments.output / f"publication-{receipt_sha256}.json"
    atomic_write(model_path, model)
    atomic_write(receipt_path, receipt)
    atomic_write(publication_path, publication)
    if arguments.publish:
        publish_model(arguments.api_origin, token, publication)
    print(canonical_json({
        "snapshotId": snapshot["snapshotId"],
        "modelVersion": version,
        "modelFile": model_path.name,
        "trainingReceiptFile": receipt_path.name,
        "publicationFile": publication_path.name,
        "published": arguments.publish,
        "holdout": holdout,
    }))


if __name__ == "__main__":
    main()
