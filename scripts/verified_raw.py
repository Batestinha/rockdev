"""Open an immutable raw inode using a retained verification record.

Stat identity is deliberately not a corruption detector. Periodic chunk scrubs
check unchanged storage; a changed inode always needs a new content check.
"""
import hashlib
import json
import os
from pathlib import Path
import stat
from contextlib import contextmanager


def identity(info):
    return {"device": str(info.st_dev), "inode": str(info.st_ino), "size": str(info.st_size),
            "mtimeNs": str(info.st_mtime_ns), "ctimeNs": str(info.st_ctime_ns),
            "uid": info.st_uid, "mode": info.st_mode}


def record_at(directory, sha):
    path = Path(directory) / (sha + ".json")
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_size > 96 * 1024:
            raise ValueError("unsafe raw verification record")
        record = json.load(stream)
    if record.get("contract") != "topomare.rockdev.verified-raw-file.v1" or record.get("sha256") != sha:
        raise ValueError("raw verification record differs from its key")
    return record


@contextmanager
def open_raw(root, relative, asset, retained=None, record_directories=()):
    if Path(relative).is_absolute() or any(p in ("", ".", "..") for p in relative.split("/")):
        raise ValueError("unsafe raw source path")
    current = Path(root)
    for part in relative.split("/"):
        current /= part
        if current.is_symlink():
            raise ValueError("raw source symlinks are forbidden")
    descriptor = os.open(current, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_size != asset["byteSize"] or not 0 < before.st_size <= 2 * 1024 ** 3:
            raise ValueError("raw source size differs from its receipt")
        records = list(retained or [])
        for directory in record_directories:
            record = record_at(directory, asset["sha256"])
            if record:
                records.append(record)
        record = next((r for r in records if r.get("sha256") == asset["sha256"] and
                       r.get("byteSize") == asset["byteSize"] and r.get("identity") == identity(before)), None)
        if record is None:
            # Compatibility for old fixtures/imports. Production workers supply
            # a cached record after one bounded verification, before invoking us.
            digest = hashlib.sha256()
            while data := os.read(descriptor, 1024 ** 2):
                digest.update(data)
            if digest.hexdigest() != asset["sha256"] or identity(before) != identity(os.fstat(descriptor)):
                raise ValueError("raw source checksum differs from its receipt")
            os.lseek(descriptor, 0, os.SEEK_SET)
        yield descriptor, record
        if identity(before) != identity(os.fstat(descriptor)):
            raise ValueError("raw source changed during use")
    finally:
        os.close(descriptor)
