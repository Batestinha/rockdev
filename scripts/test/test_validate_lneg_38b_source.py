import importlib.util
import json
import os
import stat
import tempfile
import unittest
import zipfile
from pathlib import Path


SCRIPT = Path(__file__).parents[1] / "validate-lneg-38b-source.py"
SPEC = importlib.util.spec_from_file_location("validate_lneg_38b_source", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class LnegSourceReviewTests(unittest.TestCase):
    def test_rejects_traversal_duplicate_and_symlink_members(self) -> None:
        traversal = zipfile.ZipInfo("../38-B.jpg")
        with self.assertRaisesRegex(MODULE.SourceReviewError, "unsafe"):
            MODULE.validate_inventory([traversal])

        first = zipfile.ZipInfo("38-B.JPG")
        first.file_size = first.compress_size = 1
        duplicate = zipfile.ZipInfo("38-b.jpg")
        duplicate.file_size = duplicate.compress_size = 1
        with self.assertRaisesRegex(MODULE.SourceReviewError, "duplicate"):
            MODULE.validate_inventory([first, duplicate])

        link = zipfile.ZipInfo("38-B.jpg")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        link.file_size = link.compress_size = 1
        with self.assertRaisesRegex(MODULE.SourceReviewError, "regular"):
            MODULE.validate_inventory([link])

    def test_requires_exact_matching_jpg_and_jgw(self) -> None:
        jpg = zipfile.ZipInfo("map/38-B.jpg")
        jpg.file_size = jpg.compress_size = 1
        wrong = zipfile.ZipInfo("map/other.jgw")
        wrong.file_size = wrong.compress_size = 1
        with self.assertRaisesRegex(MODULE.SourceReviewError, "basenames"):
            MODULE.validate_inventory([jpg, wrong])

    def test_extracts_bounded_members_and_emits_redacted_review(self) -> None:
        with tempfile.TemporaryDirectory() as root_text:
            root = Path(root_text)
            archive = root / "source.zip"
            permission = root / "permission.txt"
            permission.write_text("permission evidence")
            permission.chmod(0o600)
            with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
                bundle.writestr("38-B.jpg", b"not-a-real-jpeg")
                bundle.writestr("38-B.jgw", b"1\n0\n0\n-1\n0\n0\n")
                bundle.writestr("metadata.txt", b"reviewed")
            archive.chmod(0o600)
            request = {
                "schemaVersion": 1,
                "contract": "topomare.rockdev.lneg-38b-source-review-request.v1",
                "archivePath": str(archive),
                "permissionPath": str(permission),
                "extractionDirectory": str(root / "extracted"),
                "reviewPath": str(root / "review.json"),
                "sourceId": "arrabida-lneg-cgp50k-38b",
                "sourceVersion": "lneg-cgp50k-38b-v1",
                "sheet": "38-B",
                "scaleDenominator": 50000,
                "publicationYear": 1992,
                "spatialReference": "EPSG:3763",
                "metadataUrl": "https://geoportal.lneg.pt/metadata/38-B",
                "reviewedAt": "2026-09-03T12:00:00Z",
                "reviewedBy": "11111111-1111-4111-8111-111111111111",
                "useRestrictions": ["NON_COMMERCIAL"],
            }

            review = MODULE.extract_and_review(MODULE.validate_request(request))

            self.assertEqual(review["permissionEvidence"]["contentIncluded"], False)
            self.assertNotIn("permission evidence", json.dumps(review))
            self.assertEqual([member["path"] for member in review["members"]],
                             ["38-B.jgw", "38-B.jpg", "metadata.txt"])
            self.assertTrue((root / "extracted" / "38-B.jpg").is_file())
            self.assertTrue((root / "review.json").is_file())


if __name__ == "__main__":
    unittest.main()
