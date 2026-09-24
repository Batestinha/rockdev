#!/usr/bin/env python3
"""Retain official 1:200k/1:1M downloads and their statistics-form receipts.

The operator profile is a private JSON file accepted by complete-lneg-downloads.py.
Originals are stored by hash; this tool never fabricates a georeference.
"""
import argparse
import datetime
import hashlib
from html.parser import HTMLParser
import http.cookiejar
import importlib.util
import json
import os
from pathlib import Path
import re
import tempfile
import time
import urllib.parse
import urllib.request


def helper():
    spec = importlib.util.spec_from_file_location("lneg_downloads", Path(__file__).with_name("complete-lneg-downloads.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.requests = []

    def handle_starttag(self, tag, attrs):
        href = dict(attrs).get("href") or ""
        if tag == "a" and "/RequestDownload?" in href:
            self.requests.append(href)


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 ** 2), b""):
            value.update(block)
    return value.hexdigest()


def ascii_url(valid, url):
    parts = urllib.parse.urlsplit(valid(url))
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc,
        urllib.parse.quote(parts.path, safe="/%:@"),
        urllib.parse.quote(parts.query, safe="=&%/:?+"), parts.fragment))


def request(opener, valid, url, data=None, maximum=4 * 1024 ** 2):
    headers = {"User-Agent": "RockDev-LNEG-location-maps/1", "X-Requested-With": "XMLHttpRequest"}
    with opener.open(urllib.request.Request(ascii_url(valid, url), data=data, headers=headers), timeout=60) as response:
        valid(response.url)
        if int(response.headers.get("Content-Length", "0")) > maximum:
            raise ValueError("Official response exceeds its byte bound")
        body = response.read(maximum + 1)
        if len(body) > maximum:
            raise ValueError("Official response exceeds its byte bound")
        return body


def save_original(opener, valid, url, directory, name):
    maximum = (2 * 1024 ** 3 if name.lower().endswith(".zip") else
               512 * 1024 ** 2 if name.lower().endswith(".jpg") else 128 * 1024 ** 2)
    suffix = Path(name).suffix.lower()
    expected = {".zip": b"PK\x03\x04", ".pdf": b"%PDF-", ".jpg": b"\xff\xd8"}[suffix]
    directory.mkdir(parents=True, exist_ok=True)
    partial = directory / (name + ".partial")
    size = 0
    sha = hashlib.sha256()
    started = time.monotonic()
    with opener.open(urllib.request.Request(ascii_url(valid, url), headers={"User-Agent": "RockDev-LNEG-location-maps/1"}), timeout=60) as response, partial.open("wb") as output:
        valid(response.url)
        if int(response.headers.get("Content-Length", "0")) > maximum:
            raise ValueError("Official original exceeds its byte bound")
        while chunk := response.read(1024 ** 2):
            if size == 0 and not chunk.startswith(expected):
                # Several official links labelled JPG serve PNG bytes. Keep
                # the real media type rather than misidentifying the original.
                if suffix == ".jpg" and chunk.startswith(b"\x89PNG\r\n\x1a\n"):
                    suffix = ".png"
                else:
                    raise ValueError("Official response is not the requested original: " +
                                     repr(chunk[:80]) + " from " + response.url)
            size += len(chunk)
            if size > maximum or time.monotonic() - started > 900:
                raise ValueError("Official original exceeds its download budget")
            sha.update(chunk)
            output.write(chunk)
        output.flush()
        os.fsync(output.fileno())
    if not size:
        raise ValueError("Official original is empty")
    value = sha.hexdigest()
    target = directory / ("original-" + value + suffix)
    if target.exists():
        if target.is_symlink() or target.stat().st_size != size or digest(target) != value:
            raise ValueError("Retained original changed")
        partial.unlink()
    else:
        os.chmod(partial, 0o444)
        os.replace(partial, target)
    return {"name": name, "url": url, "sha256": value, "byteSize": size,
            "mediaType": {".png": "image/png", ".jpg": "image/jpeg", ".pdf": "application/pdf", ".zip": "application/zip"}[suffix],
            "file": target.name, "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()}


def acquire(page, profile, root):
    api = helper()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()), api.Redirect())
    html = request(opener, api.official, page).decode("utf-8-sig")
    document = api.Form()
    document.feed(html)
    if not document.modal:
        raise ValueError("Official statistics form is unavailable")
    form_url = api.official(urllib.parse.urljoin(page, document.modal))
    form = api.Form()
    form.feed(request(opener, api.official, form_url).decode("utf-8-sig"))
    if not form.action:
        raise ValueError("Official form action is unavailable")
    fields = api.profile_fields(profile, form)
    result = api.Form()
    result.feed(request(opener, api.official, urllib.parse.urljoin(form_url, form.action),
                        urllib.parse.urlencode(fields).encode()).decode("utf-8-sig"))
    if not any(key == "IsValid" and value.lower() == "true" for key, value in result.hidden):
        raise ValueError("LNEG did not accept the statistics form")
    terms = "\n".join(form.text).encode()
    terms_sha = hashlib.sha256(terms).hexdigest()
    root.mkdir(parents=True, exist_ok=True)
    rights_url = "https://geoportal.lneg.pt/pt/dados_abertos/dadoselevadovalor/"
    rights = request(opener, api.official, rights_url, maximum=1024 ** 2)
    if b"CC BY 4.0" not in rights or b"1:200" not in rights or b"1:1 000" not in rights:
        raise ValueError("LNEG high-value rights page no longer identifies the map datasets")
    rights_sha = hashlib.sha256(rights).hexdigest()
    rights_path = root / ("rights-snapshot-" + rights_sha + ".html")
    if rights_path.exists() and digest(rights_path) != rights_sha:
        raise ValueError("Retained LNEG rights page changed")
    if not rights_path.exists():
        rights_path.write_bytes(rights)
        rights_path.chmod(0o444)
    (root / "rights-receipt.json").write_text(json.dumps({"url": rights_url, "file": rights_path.name,
        "sha256": rights_sha, "byteSize": len(rights), "mediaType": "text/html"}, sort_keys=True) + "\n")
    terms_path = root / ("form-terms-" + terms_sha + ".txt")
    if terms_path.exists() and digest(terms_path) != terms_sha:
        raise ValueError("Retained form terms changed")
    if not terms_path.exists():
        terms_path.write_bytes(terms)
        terms_path.chmod(0o444)
    links = Links()
    links.feed(html)
    for href in links.requests:
        url = api.official(urllib.parse.urljoin(page, href))
        parameters = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
        name = parameters.get("filename", [""])[0]
        if not re.fullmatch(r"[\w .()ª-]+\.(?:zip|pdf|jpg)", name, re.I):
            continue
        code = parameters.get("code", [""])[0]
        scale = "200k" if "200 000" in code else "1m" if "1 000 000" in code else None
        if not scale or scale == "1m" and not (name.lower().endswith((".jpg", ".pdf")) or "geopackage" in name.lower()):
            continue
        sheet = re.search(r"Folha\s*([0-9]+)", name, re.I)
        directory = root / scale / (sheet.group(1) if sheet else "national")
        receipt_path = directory / (hashlib.sha256(url.encode()).hexdigest() + ".json")
        if receipt_path.exists():
            receipt = json.loads(receipt_path.read_bytes())
            retained = directory / receipt["file"]
            if retained.is_symlink() or retained.stat().st_size != receipt["byteSize"] or digest(retained) != receipt["sha256"]:
                raise ValueError("Previously retained original changed")
            print("retained", scale, name, flush=True)
            continue
        binding = json.loads(request(opener, api.official, url))
        if not isinstance(binding.get("url"), str):
            raise ValueError("Official download did not return a file URL")
        download_url = api.official(urllib.parse.urljoin(url, binding["url"]))
        if urllib.parse.urlsplit(download_url).path.lower().endswith("/downloadsurface/files"):
            resolve_url = download_url + ("&" if urllib.parse.urlsplit(download_url).query else "?") + "isDownloadList=true"
            binding = json.loads(request(opener, api.official, resolve_url))
            if not isinstance(binding.get("url"), str):
                raise ValueError("Official file resolution did not return a URL")
            download_url = api.official(urllib.parse.urljoin(resolve_url, binding["url"]))
        record = save_original(opener, api.official, download_url, directory, name)
        record.update({"requestUrl": url, "sourcePage": page, "code": code, "termsSha256": terms_sha})
        with tempfile.NamedTemporaryFile("w", dir=directory, prefix="receipt-", delete=False) as output:
            json.dump(record, output, ensure_ascii=False, sort_keys=True)
            output.write("\n")
            temporary = output.name
        os.replace(temporary, receipt_path)
        print("acquired", scale, name, record["byteSize"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--scale", choices=["200k", "1m", "all"], default="all")
    args = parser.parse_args()
    if args.profile.is_symlink() or args.profile.stat().st_size > 4096:
        raise ValueError("Private operator profile must be a bounded regular file")
    profile = json.loads(args.profile.read_bytes())
    pages = {"200k": "https://geoportal.lneg.pt/dados_abertos/cartografia_geologica/cgp200k",
             "1m": "https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp1m"}
    for scale, page in pages.items():
        if args.scale in (scale, "all"):
            acquire(page, profile, args.output)
