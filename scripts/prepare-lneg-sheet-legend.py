#!/usr/bin/env python3
"""Prepare one official LNEG sheet for human legend review; never publish OCR output."""
import argparse
import hashlib
import json
import pathlib
import re
import subprocess
import tempfile
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
INVENTORY = ROOT / 'services/api/src/rockdev/lneg-sheet-inventory.json'
MAX_PDF = 60 * 1024 * 1024


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('code', help='Published sheet code from the portal inventory')
    parser.add_argument('--output', type=pathlib.Path, required=True,
                        help='Directory for a private OCR review packet')
    args = parser.parse_args()
    inventory = json.loads(INVENTORY.read_text())
    sheet = next((item for item in inventory['sheets'] if item['code'] == args.code), None)
    if sheet is None or not re.fullmatch(r'[0-9]{2}-[A-D]{1,2}(?:_[0-9]{2}-[A-D])?', args.code):
        parser.error('sheet code is absent from the published inventory')
    if not sheet['published'] or sheet['sourcePdf'] is None:
        parser.error('LNEG has not published a PDF for this indexed sheet')
    url = sheet['sourcePdf']
    if url != f'https://geoportal.lneg.pt/download/maps/50k/sheets/{args.code}.pdf':
        parser.error('sheet PDF URL is outside the official allowlist')
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='lneg-sheet-') as temporary:
        pdf = pathlib.Path(temporary) / 'source.pdf'
        digest = hashlib.sha256()
        with urllib.request.urlopen(urllib.request.Request(url, headers={'Accept': 'application/pdf'}), timeout=30) as response, pdf.open('wb') as target:
            if response.headers.get_content_type() != 'application/pdf':
                raise ValueError('LNEG source did not return a PDF')
            size = 0
            while chunk := response.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_PDF:
                    raise ValueError('LNEG PDF exceeds the review byte limit')
                digest.update(chunk)
                target.write(chunk)
        image = pathlib.Path(temporary) / 'page'
        subprocess.run(['pdftoppm', '-f', '1', '-l', '1', '-singlefile', '-scale-to', '4000',
                        '-png', str(pdf), str(image)], check=True, timeout=120,
                       stdout=subprocess.DEVNULL)
        ocr = subprocess.run(['tesseract', str(image) + '.png', 'stdout', '-l', 'por+eng'],
                             check=True, timeout=120, capture_output=True, text=True).stdout
    (output / f'{args.code}-ocr.txt').write_text(ocr)
    proposal = {'code': args.code, 'sourcePage': sheet['sourcePage'], 'sourcePdf': url,
                'sourcePdfSha256': digest.hexdigest(), 'sourceByteSize': size,
                'status': 'OCR_DRAFT_NOT_VERIFIED', 'sourceSymbolCount': None,
                'rightsEvidenceUrl': None, 'entries': []}
    (output / f'{args.code}-review.json').write_text(json.dumps(proposal, ensure_ascii=False, indent=2) + '\n')
    print(f"Prepared {args.code}: SHA-256 {digest.hexdigest()}, {size} bytes. OCR is not a verified legend.")


if __name__ == '__main__':
    main()
