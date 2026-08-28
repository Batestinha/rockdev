#!/usr/bin/env python3

import json
import os
import re
import stat
import subprocess
import sys


def fail(code: str) -> None:
    print(code, file=sys.stderr)
    raise SystemExit(70)


path = "/run/secrets/mergin-operator-credential"
try:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
except OSError:
    fail("mergin_operator_bootstrap_credential_unavailable")

try:
    metadata = os.fstat(descriptor)
    if (
        not stat.S_ISREG(metadata.st_mode)
        or stat.S_IMODE(metadata.st_mode) != 0o600
        or metadata.st_size < 2
        or metadata.st_size > 16 * 1024
    ):
        fail("mergin_operator_bootstrap_credential_metadata_invalid")
    raw = os.read(descriptor, 16 * 1024 + 1)
finally:
    os.close(descriptor)

try:
    credential = json.loads(raw.decode("utf-8"))
except (UnicodeDecodeError, json.JSONDecodeError):
    fail("mergin_operator_bootstrap_credential_invalid_json")

if not isinstance(credential, dict) or set(credential) != {"login", "password"}:
    fail("mergin_operator_bootstrap_credential_shape_invalid")
login = credential["login"]
password = credential["password"]
email = os.environ.get("CONTACT_EMAIL", "")
if (
    not isinstance(login, str)
    or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._@+-]{0,254}", login)
    or not isinstance(password, str)
    or not 32 <= len(password) <= 4096
    or not isinstance(email, str)
    or not re.fullmatch(r"[^\s@]+@[^\s@]+", email)
    or len(email) > 320
):
    fail("mergin_operator_bootstrap_credential_value_invalid")

result = subprocess.run(
    [
        "flask",
        "user",
        "create",
        login,
        password,
        "--is-admin",
        "--email",
        email,
    ],
    check=False,
)
if result.returncode != 0:
    fail("mergin_operator_bootstrap_create_failed")

print('{"schemaVersion":"rockdev.mergin-operator-bootstrap.v1","status":"created"}')
