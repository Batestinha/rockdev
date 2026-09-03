#!/usr/bin/env python3
"""Validate and safely extract the protected LNEG 38-B source archive."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import uuid
import zipfile
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any, BinaryIO
from urllib.parse import urlsplit


MAXIMUM_REQUEST_BYTES = 1024 * 1024
MAXIMUM_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024
MAXIMUM_PERMISSION_BYTES = 16 * 1024 * 1024
MAXIMUM_MEMBER_BYTES = 1024 * 1024 * 1024
MAXIMUM_EXPANDED_BYTES = 4 * 1024 * 1024 * 1024
MAXIMUM_MEMBERS = 512
MAXIMUM_COMPRESSION_RATIO = 100
READ_SIZE = 1024 * 1024
SHA256 = re.compile(r"^[0-9a-f]{64}$")


class SourceReviewError(ValueError):
    pass


def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True,
                      separators=(",", ":"))


def stable_metadata(path: Path, maximum: int, owner_private: bool = False) -> os.stat_result:
    metadata = path.stat(follow_symlinks=False)
    if not stat.S_ISREG(metadata.st_mode) or metadata.st_size < 1 or metadata.st_size > maximum:
        raise SourceReviewError(f"{path.name} is not one bounded regular file")
    if owner_private and (metadata.st_uid != os.geteuid() or metadata.st_mode & 0o077):
        raise SourceReviewError(f"{path.name} must be owned by the validator and owner-private")
    return metadata


def hash_stream(stream: BinaryIO, maximum: int) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    while chunk := stream.read(min(READ_SIZE, maximum - size + 1)):
        size += len(chunk)
        if size > maximum:
            raise SourceReviewError("bounded source read exceeded its byte limit")
        digest.update(chunk)
    return digest.hexdigest(), size


def hash_stable_file(path: Path, maximum: int, owner_private: bool = False) -> tuple[str, int]:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(descriptor)
        expected = stable_metadata(path, maximum, owner_private)
        if (before.st_dev, before.st_ino) != (expected.st_dev, expected.st_ino):
            raise SourceReviewError(f"{path.name} changed before it was opened")
        with os.fdopen(os.dup(descriptor), "rb", closefd=True) as stream:
            digest, size = hash_stream(stream, maximum)
        after = os.fstat(descriptor)
        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns,
                before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size,
                                         after.st_mtime_ns, after.st_ctime_ns):
            raise SourceReviewError(f"{path.name} changed while it was read")
        return digest, size
    finally:
        os.close(descriptor)


def safe_member_name(info: zipfile.ZipInfo) -> str:
    name = info.filename
    if not name or "\x00" in name or "\\" in name or name.startswith(("/", "~")):
        raise SourceReviewError("LNEG ZIP contains an unsafe member path")
    path = PurePosixPath(name)
    if path.is_absolute() or any(part in ("", ".", "..") for part in path.parts):
        raise SourceReviewError("LNEG ZIP contains an unsafe member path")
    if any(":" in part for part in path.parts):
        raise SourceReviewError("LNEG ZIP contains a drive-like member path")
    normalized = path.as_posix()
    if len(normalized.encode("utf-8")) > 1024:
        raise SourceReviewError("LNEG ZIP member path exceeds its bound")
    return normalized


def validate_inventory(infos: list[zipfile.ZipInfo]) -> list[tuple[zipfile.ZipInfo, str]]:
    if not infos or len(infos) > MAXIMUM_MEMBERS:
        raise SourceReviewError("LNEG ZIP member count is outside its bound")
    files: list[tuple[zipfile.ZipInfo, str]] = []
    names: set[str] = set()
    expanded = 0
    for info in infos:
        name = safe_member_name(info)
        folded = name.casefold().rstrip("/")
        if folded in names:
            raise SourceReviewError("LNEG ZIP contains duplicate normalized member paths")
        names.add(folded)
        mode = (info.external_attr >> 16) & 0xFFFF
        kind = stat.S_IFMT(mode)
        if kind == stat.S_IFLNK or (kind not in (0, stat.S_IFREG, stat.S_IFDIR)):
            raise SourceReviewError("LNEG ZIP may contain only regular files and directories")
        if info.flag_bits & 0x1:
            raise SourceReviewError("encrypted LNEG ZIP members are not accepted")
        if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise SourceReviewError("LNEG ZIP uses an unreviewed compression method")
        if info.is_dir():
            continue
        if info.file_size < 1 or info.file_size > MAXIMUM_MEMBER_BYTES:
            raise SourceReviewError("LNEG ZIP member size is outside its bound")
        expanded += info.file_size
        if expanded > MAXIMUM_EXPANDED_BYTES:
            raise SourceReviewError("LNEG ZIP expanded size exceeds its run bound")
        if info.compress_size == 0 or info.file_size > info.compress_size * MAXIMUM_COMPRESSION_RATIO:
            raise SourceReviewError("LNEG ZIP member compression ratio exceeds its bound")
        files.append((info, name))
    jpg = [name for _, name in files if Path(name).suffix.lower() in (".jpg", ".jpeg")]
    jgw = [name for _, name in files if Path(name).suffix.lower() == ".jgw"]
    if len(jpg) != 1 or len(jgw) != 1:
        raise SourceReviewError("LNEG 38-B source must contain exactly one JPG/JPEG and one JGW")
    if Path(jpg[0]).stem.casefold() != Path(jgw[0]).stem.casefold():
        raise SourceReviewError("LNEG 38-B JPG and JGW basenames must match")
    return files


def validate_https_url(value: Any) -> str:
    if not isinstance(value, str) or len(value) > 2048:
        raise SourceReviewError("LNEG metadata URL is invalid")
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or
            parsed.password is not None or parsed.fragment):
        raise SourceReviewError("LNEG metadata URL must be credential-free HTTPS")
    return value


def normalized_absolute(value: Any, label: str) -> Path:
    if not isinstance(value, str):
        raise SourceReviewError(f"{label} must be an absolute normalized path")
    path = Path(value)
    if not path.is_absolute() or path.resolve(strict=False) != path or path == Path("/"):
        raise SourceReviewError(f"{label} must be an absolute normalized path")
    return path


def validate_request(document: Any) -> dict[str, Any]:
    keys = {
        "schemaVersion", "contract", "archivePath", "permissionPath",
        "extractionDirectory", "reviewPath", "sourceId", "sourceVersion", "sheet",
        "scaleDenominator", "publicationYear", "spatialReference", "metadataUrl",
        "reviewedAt", "reviewedBy", "useRestrictions",
    }
    if not isinstance(document, dict) or set(document) != keys:
        raise SourceReviewError("LNEG source review request has missing or extra fields")
    if document["schemaVersion"] != 1 or document["contract"] != \
            "topomare.rockdev.lneg-38b-source-review-request.v1":
        raise SourceReviewError("LNEG source review request contract is invalid")
    for key in ("archivePath", "permissionPath", "extractionDirectory", "reviewPath"):
        normalized_absolute(document[key], key)
    if len({document[key] for key in ("archivePath", "permissionPath", "extractionDirectory",
                                      "reviewPath")}) != 4:
        raise SourceReviewError("LNEG source review paths must be distinct")
    if document["sourceId"] != "arrabida-lneg-cgp50k-38b" or \
            document["sourceVersion"] != "lneg-cgp50k-38b-v1" or document["sheet"] != "38-B":
        raise SourceReviewError("LNEG source identity must be the reviewed 38-B release")
    if document["scaleDenominator"] != 50_000 or document["spatialReference"] != "EPSG:3763":
        raise SourceReviewError("LNEG source scale or spatial reference is invalid")
    if not isinstance(document["publicationYear"], int) or not 1900 <= document["publicationYear"] <= 2100:
        raise SourceReviewError("LNEG publication year is invalid")
    validate_https_url(document["metadataUrl"])
    try:
        reviewed_at = datetime.fromisoformat(document["reviewedAt"].replace("Z", "+00:00"))
    except (AttributeError, ValueError) as error:
        raise SourceReviewError("LNEG reviewedAt must be an ISO timestamp") from error
    if reviewed_at.tzinfo is None or not document["reviewedAt"].endswith("Z"):
        raise SourceReviewError("LNEG reviewedAt must be a UTC ISO timestamp")
    try:
        uuid.UUID(document["reviewedBy"])
    except (AttributeError, ValueError) as error:
        raise SourceReviewError("LNEG reviewedBy must be an opaque Platform UUID") from error
    if document["useRestrictions"] != ["NON_COMMERCIAL"]:
        raise SourceReviewError("LNEG 38-B use restrictions must be exactly NON_COMMERCIAL")
    return document


def write_all(descriptor: int, payload: bytes) -> None:
    offset = 0
    while offset < len(payload):
        offset += os.write(descriptor, payload[offset:])


def atomic_json(path: Path, value: Any) -> None:
    payload = (canonical_json(value) + "\n").encode("utf-8")
    temporary = path.parent / f".{path.name}.{uuid.uuid4()}.partial"
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        write_all(descriptor, payload)
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    try:
        os.link(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def extract_and_review(request: dict[str, Any]) -> dict[str, Any]:
    archive = normalized_absolute(request["archivePath"], "archivePath")
    permission = normalized_absolute(request["permissionPath"], "permissionPath")
    destination = normalized_absolute(request["extractionDirectory"], "extractionDirectory")
    review_path = normalized_absolute(request["reviewPath"], "reviewPath")
    if destination.exists() or review_path.exists():
        raise FileExistsError("LNEG immutable extraction or review output already exists")
    if not destination.parent.is_dir() or not review_path.parent.is_dir():
        raise SourceReviewError("LNEG output parents must already exist")
    archive_digest, archive_size = hash_stable_file(archive, MAXIMUM_ARCHIVE_BYTES, True)
    permission_digest, permission_size = hash_stable_file(permission, MAXIMUM_PERMISSION_BYTES, True)
    partial = destination.parent / f".{destination.name}.{uuid.uuid4()}.partial"
    partial.mkdir(mode=0o700)
    members: list[dict[str, Any]] = []
    before = archive.stat(follow_symlinks=False)
    try:
        descriptor = os.open(archive, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            with os.fdopen(os.dup(descriptor), "rb", closefd=True) as stream, zipfile.ZipFile(stream) as bundle:
                inventory = validate_inventory(bundle.infolist())
                for info, name in inventory:
                    target = partial.joinpath(*PurePosixPath(name).parts)
                    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                    digest = hashlib.sha256()
                    size = 0
                    output = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
                    try:
                        with bundle.open(info, "r") as source:
                            while chunk := source.read(min(READ_SIZE, info.file_size - size + 1)):
                                size += len(chunk)
                                if size > info.file_size or size > MAXIMUM_MEMBER_BYTES:
                                    raise SourceReviewError("LNEG ZIP member expanded beyond its inventory")
                                digest.update(chunk)
                                write_all(output, chunk)
                        if size != info.file_size:
                            raise SourceReviewError("LNEG ZIP member size differs from its inventory")
                        os.fsync(output)
                    finally:
                        os.close(output)
                    members.append({"path": name, "sha256": digest.hexdigest(), "byteSize": size})
            after = os.fstat(descriptor)
        finally:
            os.close(descriptor)
        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns,
                before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size,
                                         after.st_mtime_ns, after.st_ctime_ns):
            raise SourceReviewError("LNEG archive changed during extraction")
        os.rename(partial, destination)
    except Exception:
        shutil.rmtree(partial, ignore_errors=True)
        raise
    members.sort(key=lambda member: member["path"].encode("utf-8"))
    raster = next(member for member in members if Path(member["path"]).suffix.lower() in (".jpg", ".jpeg"))
    world = next(member for member in members if Path(member["path"]).suffix.lower() == ".jgw")
    basis = {
        "schemaVersion": 1,
        "contract": "topomare.rockdev.lneg-38b-source-review.v1",
        "sourceId": request["sourceId"],
        "sourceVersion": request["sourceVersion"],
        "sheet": request["sheet"],
        "scaleDenominator": request["scaleDenominator"],
        "publicationYear": request["publicationYear"],
        "spatialReference": request["spatialReference"],
        "metadataUrl": request["metadataUrl"],
        "reviewedAt": request["reviewedAt"],
        "reviewedBy": request["reviewedBy"],
        "useRestrictions": request["useRestrictions"],
        "archive": {"sha256": archive_digest, "byteSize": archive_size},
        "permissionEvidence": {
            "sha256": permission_digest,
            "byteSize": permission_size,
            "storageClass": "PROTECTED_PRIVATE",
            "contentIncluded": False,
        },
        "members": members,
        "rasterMember": raster,
        "worldFileMember": world,
    }
    review = {**basis, "reviewSha256": hashlib.sha256(canonical_json(basis).encode()).hexdigest()}
    atomic_json(review_path, review)
    return review


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True, type=Path)
    arguments = parser.parse_args()
    request_path = arguments.request
    if not request_path.is_absolute() or request_path.resolve() != request_path:
        raise SourceReviewError("LNEG source review request path must be absolute and normalized")
    payload_digest, payload_size = hash_stable_file(request_path, MAXIMUM_REQUEST_BYTES)
    payload = request_path.read_bytes()
    if len(payload) != payload_size or hashlib.sha256(payload).hexdigest() != payload_digest:
        raise SourceReviewError("LNEG source review request changed between reads")
    result = extract_and_review(validate_request(json.loads(payload)))
    print(canonical_json({"reviewSha256": result["reviewSha256"]}))


if __name__ == "__main__":
    main()
