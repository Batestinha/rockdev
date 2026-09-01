from __future__ import annotations

import errno
import importlib.util
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock


MODULE_PATH = Path(__file__).resolve().parents[1] / "acquire-dgt-cdd.py"
SPECIFICATION = importlib.util.spec_from_file_location("rockdev_acquire_dgt_cdd", MODULE_PATH)
if SPECIFICATION is None or SPECIFICATION.loader is None:
    raise RuntimeError("could not load acquire-dgt-cdd.py")
ACQUISITION = importlib.util.module_from_spec(SPECIFICATION)
sys.modules[SPECIFICATION.name] = ACQUISITION
SPECIFICATION.loader.exec_module(ACQUISITION)


class OutputStorageTests(unittest.TestCase):
    def statvfs(self, *, flags: int = 0, available_bytes: int) -> SimpleNamespace:
        return SimpleNamespace(
            f_flag=flags,
            f_bavail=available_bytes // 4096,
            f_frsize=4096,
        )

    def test_accepts_writable_storage_with_required_capacity(self) -> None:
        available = ACQUISITION.MINIMUM_OUTPUT_FREE_BYTES + 4096
        with mock.patch.object(
            ACQUISITION.os,
            "statvfs",
            return_value=self.statvfs(available_bytes=available),
        ):
            self.assertEqual(
                ACQUISITION.validate_output_storage(Path("/acquisition")),
                available,
            )

    def test_rejects_read_only_storage(self) -> None:
        with mock.patch.object(
            ACQUISITION.os,
            "statvfs",
            return_value=self.statvfs(
                flags=os.ST_RDONLY,
                available_bytes=ACQUISITION.MINIMUM_OUTPUT_FREE_BYTES,
            ),
        ):
            with self.assertRaisesRegex(ACQUISITION.AcquisitionError, "read-only"):
                ACQUISITION.validate_output_storage(Path("/acquisition"))

    def test_rejects_storage_below_the_free_space_floor(self) -> None:
        with mock.patch.object(
            ACQUISITION.os,
            "statvfs",
            return_value=self.statvfs(
                available_bytes=ACQUISITION.MINIMUM_OUTPUT_FREE_BYTES - 4096,
            ),
        ):
            with self.assertRaisesRegex(ACQUISITION.AcquisitionError, "128 GiB"):
                ACQUISITION.validate_output_storage(Path("/acquisition"))

    def test_fatal_storage_errors_are_not_retried_as_transport_errors(self) -> None:
        with self.assertRaisesRegex(ACQUISITION.AcquisitionError, "fatal output-storage"):
            ACQUISITION.raise_for_storage_error(OSError(errno.EIO, "I/O error"), "item-1")

    def test_download_write_pacing_caps_the_average_rate(self) -> None:
        with (
            mock.patch.object(ACQUISITION.time, "monotonic", return_value=100.25),
            mock.patch.object(ACQUISITION.time, "sleep") as sleep,
        ):
            ACQUISITION.pace_download_writes(
                100.0,
                ACQUISITION.DOWNLOAD_WRITE_RATE_BYTES_PER_SECOND,
            )
        sleep.assert_called_once_with(0.75)


class DownloadRedirectBoundaryTests(unittest.TestCase):
    @staticmethod
    def response(*urls: str) -> SimpleNamespace:
        entries = [SimpleNamespace(url=url) for url in urls]
        return SimpleNamespace(history=entries[:-1], url=entries[-1].url)

    def test_accepts_reviewed_lidar_object_storage(self) -> None:
        ACQUISITION.validate_download_chain(
            self.response(
                "https://cdd.dgterritorio.gov.pt/dgt-be/download/item",
                "https://stor-001.a.acnca.pt:9000/bucket/object?signature=redacted",
            ),
            "MDT-50cm",
        )

    def test_accepts_reviewed_orthophoto_object_storage(self) -> None:
        ACQUISITION.validate_download_chain(
            self.response(
                "https://cdd.dgterritorio.gov.pt/dgt-be/download/item",
                "https://stratus.d.incd.pt:8080/orto/sheet.tif?signature=redacted",
            ),
            "ORTOS-2025",
        )

    def test_rejects_orthophoto_storage_for_lidar(self) -> None:
        with self.assertRaisesRegex(ACQUISITION.AcquisitionError, "approved storage"):
            ACQUISITION.validate_download_chain(
                self.response(
                    "https://cdd.dgterritorio.gov.pt/dgt-be/download/item",
                    "https://stratus.d.incd.pt:8080/orto/sheet.tif",
                ),
                "MDT-50cm",
            )

    def test_rejects_wrong_orthophoto_port_or_path(self) -> None:
        for redirected_url in (
            "https://stratus.d.incd.pt/orto/sheet.tif",
            "https://stratus.d.incd.pt:8080/other/sheet.tif",
            "https://sub.stratus.d.incd.pt:8080/orto/sheet.tif",
        ):
            with self.subTest(redirected_url=redirected_url):
                with self.assertRaisesRegex(ACQUISITION.AcquisitionError, "approved storage"):
                    ACQUISITION.validate_download_chain(
                        self.response(
                            "https://cdd.dgterritorio.gov.pt/dgt-be/download/item",
                            redirected_url,
                        ),
                        "ORTOS-2025",
                    )

    def test_rejects_unapproved_initial_path_and_fragments(self) -> None:
        for initial_url in (
            "https://cdd.dgterritorio.gov.pt/other/item",
            "https://cdd.dgterritorio.gov.pt/dgt-be/download/item#fragment",
        ):
            with self.subTest(initial_url=initial_url):
                with self.assertRaisesRegex(ACQUISITION.AcquisitionError, "approved storage"):
                    ACQUISITION.validate_download_chain(
                        self.response(initial_url),
                        "ORTOS-2025",
                    )


if __name__ == "__main__":
    unittest.main()
