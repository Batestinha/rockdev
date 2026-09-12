"""Focused transport checks; numerical parity remains in the existing TS tests."""
import importlib.util
import io
import contextlib
import json
import pathlib
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location(
    "trainer", pathlib.Path(__file__).parents[1] / "train-terrain-detector.py")
trainer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trainer)


class TrainerTransportTest(unittest.TestCase):
    def test_retry_publishes_retained_bytes_without_training(self):
        model = {"modelVersion": "fixture"}
        model_sha = trainer.sha256(trainer.canonical_json(model).encode())
        receipt = {"modelVersion": "fixture", "modelSha256": model_sha}
        receipt_sha = trainer.sha256(trainer.canonical_json(receipt).encode())
        publication = {"model": model, "receipt": receipt, "receiptSha256": receipt_sha}
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "publication.json"
            path.write_text(json.dumps(publication), encoding="utf-8")
            path.chmod(0o600)
            arguments = SimpleNamespace(publication_file=path, api_origin="http://api:3300", token_file=None)
            with patch.object(trainer, "parse_arguments", return_value=arguments), \
                    patch.object(trainer, "read_token", return_value="fixture-token"), \
                    patch.object(trainer, "train", side_effect=AssertionError("retry must not train")), \
                    patch.object(trainer, "api_json", return_value={"modelVersion": "fixture", "modelSha256": model_sha,
                                                                 "receiptSha256": receipt_sha}) as api, \
                    contextlib.redirect_stdout(io.StringIO()):
                trainer.main()
                trainer.main()
                self.assertEqual(api.call_count, 2)
                self.assertEqual(api.call_args.args[3], publication)
                self.assertEqual(json.loads(path.read_text()), publication)
                publication["receiptSha256"] = "b" * 64
                with self.assertRaisesRegex(ValueError, "canonical digests"):
                    trainer.publish_model("http://api:3300", "fixture-token", publication)
                self.assertEqual(api.call_count, 2)

    def test_current_snapshot_binding_and_retired_examples(self):
        channels = {name: [0] * 256 for name in trainer.CHANNELS}
        page = {"snapshotId": "snapshot", "snapshotSha256": "a" * 64,
                "areaPlaceId": "area", "areaGeometryRevision": 1, "sourceReleaseId": "source",
                "cutoffAt": "2026-09-12T12:00:00.000Z", "labelCount": 1,
                "positiveCount": 1, "negativeCount": 0,
                "items": [{"ordinal": 0, "sourceKind": "CANDIDATE_LABEL", "candidateEpoch": 4,
                           "truth": True, "spatialBlock": "0:0", "partition": "TRAIN",
                           "channels": channels,
                           "featureSha256": trainer.sha256(trainer.canonical_json(channels).encode())}]}
        with patch.object(trainer, "api_json", return_value=page) as api:
            result = trainer.load_snapshot("http://api:3300", "snapshot", "fixture-token")
            self.assertEqual(result["sourceReleaseIds"], ["source"])
            self.assertEqual(api.call_args.args[1],
                             "/internal/v2/rockdev/detector-training-snapshots/snapshot?cursor=0")
            page["items"][0]["candidateEpoch"] = 1
            with self.assertRaisesRegex(ValueError, "retired examples"):
                trainer.load_snapshot("http://api:3300", "snapshot", "fixture-token")
            page["items"][0]["candidateEpoch"] = 4
            with self.assertRaisesRegex(ValueError, "another snapshot"):
                trainer.load_snapshot("http://api:3300", "different", "fixture-token")

    def test_publication_is_bounded_and_cannot_redirect_credentials(self):
        response = io.BytesIO(b'{"replayed":true}')
        response.headers = {}
        opener = Mock()
        opener.open.return_value = response
        with patch.object(trainer.urllib.request, "build_opener", return_value=opener) as build:
            publication = {"model": {}, "receipt": {}, "receiptSha256": "a" * 64}
            self.assertEqual(trainer.api_json("http://api:3300", "/internal/v2/rockdev/detector-models",
                                             "fixture-token", publication), {"replayed": True})
            request = opener.open.call_args.args[0]
            self.assertEqual(request.get_method(), "POST")
            self.assertEqual(request.data, trainer.canonical_json(publication).encode())
            self.assertEqual(request.get_header("Authorization"), "Bearer fixture-token")
            with self.assertRaisesRegex(ValueError, "cannot redirect"):
                build.call_args.args[0].redirect_request(request, None, 307, "Redirect", {}, "https://elsewhere.test")
            oversized = io.BytesIO(b" " * 16_385)
            oversized.headers = {}
            opener.open.return_value = oversized
            with self.assertRaisesRegex(ValueError, "byte bound"):
                trainer.api_json("http://api:3300", "/internal/v2/rockdev/detector-models", "fixture-token", publication)


if __name__ == "__main__":
    unittest.main()
