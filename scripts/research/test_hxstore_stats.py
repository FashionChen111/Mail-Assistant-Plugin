"""Synthetic data only. Run with python3 -B -m unittest discover -s scripts/research."""
import json
from pathlib import Path
import struct
import tempfile
import unittest
import zlib

import hxstore_stats as hx


def record(cls, tag, key, fields=None, text=""):
    data = bytearray(tag)
    data.extend(text.encode("utf-16le"))
    struct.pack_into("<HHIHH", data, 0, 5, tag, len(data), 0, cls)
    for off, value in {20: key, 40: key, **(fields or {})}.items():
        struct.pack_into("<I", data, off, value)
    return struct.pack("<I", len(data)) + data


def folder(key, parent, label="收件箱"):
    size = len(label.encode("utf-16le")) + 2
    return record(77, 1240, key, {32: parent, 1100: size}, label + "\0")


def header(key, folder_id, detail):
    return record(79, 1073, key, {292: detail, 532: folder_id, 552: folder_id})


def summarize_records(records):
    return hx.summarize((item, None) for item in records)


def store(records, delta=0, pad=0):
    raw = bytes(15) + bytes.fromhex("0000000000010000000001").join(records)
    q, r = divmod(len(raw) - 15, 255)
    packed = b"\xf0" + b"\xff" * q + bytes([r]) + raw
    hdr = bytearray(64)
    hdr[:9] = b"Nostromoi"
    struct.pack_into("<Q", hdr, 56, 4096)
    block = bytearray(40) + packed
    struct.pack_into("<QIIII", block, 8, 0x5D0245643B706A05, 8, len(packed), len(raw) + delta, 4)
    struct.pack_into("<I", block, 4, zlib.crc32(block[8:]))
    struct.pack_into("<I", block, 0, zlib.crc32(block[4:32]))
    return hdr + bytes(pad) + block


def checkpoint_store(left, right):
    # Same message, two intact copies. Block 0 is the earlier location.
    buf = store([])[:64]
    buf.extend(bytes(0xc5000 - len(buf)))
    positions = []
    for rev, location in enumerate([101, 102], start=1):
        buf.extend(bytes(-len(buf) % 512))
        positions.append(len(buf))
        item = record(79, 1073, 3, {112: rev, 292: 4, 532: location, 552: location})
        buf.extend(store([folder(location, 10), item, record(201, 1552, 4)])[64:])
    for field, base, which in [(0x58, 0x25000, left), (0x78, 0x75000, right)]:
        struct.pack_into("<Q", buf, field, base)
        for slot, ordinal in enumerate(which):
            start = positions[ordinal]
            size = 40 + struct.unpack_from("<I", buf, start + 20)[0]
            struct.pack_into("<IB", buf, base + slot * 5, start // 256, (size + 511) // 512)
    return buf


class ProbeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name, "HxStore.hxd")

    def test_two_accounts_same_folder_name_and_multiple_copies(self):
        records = [
            record(73, 6608, 41), record(73, 6608, 42),
            record(74, 128, 10), record(74, 128, 20),
            folder(101, 10), folder(102, 101, "项目"), folder(201, 20),
            folder(103, 10, "其他"), header(301, 102, 501), header(302, 201, 502),
            header(303, 103, 501), header(301, 102, 501),
            record(201, 1551, 501, text="SECRET@example.invalid"),
            record(201, 1552, 502), record(202, 1890, 501),
        ]
        # The block magic straddles the chunk boundary.
        self.path.write_bytes(store(records, pad=hx.CHUNK - 64 - 8 - 3))
        before = self.path.read_bytes()
        result = hx.probe(self.path)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(result["blocks"], {"candidates": 1, "valid": 1})
        stats = result["objects"]
        self.assertEqual(stats["candidate_roots"], 2)
        self.assertEqual(stats["account_keys"], 2)
        self.assertEqual(stats["roots_matching_root_objects"], 2)
        self.assertEqual(stats["header_copies"], 4)
        self.assertEqual(stats["linked_headers"], 3)
        self.assertEqual(stats["linked_detail_keys"], 2)
        self.assertEqual(stats["multiple_locations"], 1)
        self.assertEqual(stats["linked_with_body_object"], 1)
        self.assertNotIn("SECRET", json.dumps(result))
        self.assertTrue(all(type(value) is int for value in stats.values()))

    def test_unresolved_parent_is_not_an_account(self):
        counts = summarize_records([folder(101, 999), header(3, 101, 5), record(201, 1551, 5)])
        self.assertEqual(counts["candidate_roots"], 1)
        self.assertEqual(counts["roots_matching_root_objects"], 0)

    def test_observed_numeric_links_and_unresolved_copy(self):
        base = [
            record(0x49, 0x1A12, 51), record(0x4A, 0x6CA, 10, {88: 51}),
            folder(101, 10), header(1, 101, 5), record(201, 1551, 5),
            record(0x16A, 0x31E, 77, {380: 5}), record(0x16A, 0x31E, 78, {380: 6}),
        ]
        counts = summarize_records(base)
        self.assertEqual(counts["single_location_with_name_slots_and_root_ref"], 1)
        self.assertEqual(counts["attachment_keys_with_detail_ref"], 1)
        self.assertEqual(counts["attachment_keys"], 2)
        missing = summarize_records(base + [header(2, 999, 5)])
        self.assertEqual(missing["linked_with_unresolved_copy"], 1)
        self.assertEqual(missing["single_location_no_unresolved_copy"], 0)
        for extra in [
            record(0x4A, 0x6CA, 10, {88: 52}),
            record(0x4A, 128, 10, {88: 51}),
            record(77, 1240, 101, {32: 10, 1096: 9999, 1100: 4}),
        ]:
            self.assertEqual(summarize_records(base + [extra])["single_location_with_name_slots_and_root_ref"], 0)

    def test_slot_counts_exclude_truncation_and_key_mismatch(self):
        counts = summarize_records([
            record(79, 1072, 1, {904: 0x80000004, 924: 5}, "甲\0"),
            record(79, 1072, 2, {904: 0, 924: 4}, ""),
            record(79, 1072, 3, {40: 4, 924: 4}, "乙\0"),
        ])
        self.assertEqual(counts["header_keys_with_subject_slot"], 1)
        self.assertEqual(counts["header_keys_with_preview_slot"], 0)
        self.assertEqual(counts["mismatched_keys"], 1)

    def test_direct_slots_cannot_establish_current_folder(self):
        # An identical pair of checkpoints can lag behind the newest copy.
        for left, right, differences, membership in [
            ([0], [0], 0, {"direct_both": 1, "direct_neither": 1}),
            ([1], [1], 0, {"direct_both": 1, "direct_neither": 1}),
            ([0], [1], 1, {"direct_only_a": 1, "direct_only_b": 1}),
            ([0, 1], [0, 1], 0, {"direct_both": 2}),
            ([], [], 0, {"direct_neither": 2}),
        ]:
            with self.subTest(left=left, right=right):
                self.path.write_bytes(checkpoint_store(left, right))
                result = hx.probe(self.path)
                self.assertEqual(result["index"], {"differing_slot_offsets": differences})
                self.assertEqual(result["blocks"], {"valid": 2, "candidates": 2, **membership})
                self.assertEqual(result["objects"]["conflicting_headers"], 1)
                self.assertEqual(result["objects"]["linked_detail_keys"], 0)

    def test_unrecognized_index_does_not_mean_empty_index(self):
        data = checkpoint_store([0], [1])
        struct.pack_into("<Q", data, 0x78, len(data) + 1)
        self.path.write_bytes(data)
        result = hx.probe(self.path)
        self.assertIsNone(result["index"])
        self.assertEqual(result["blocks"], {"valid": 2, "candidates": 2})
        self.assertNotIn("details_without_header_ref_in_both_indexes", result["objects"])

    def test_direct_index_counts_without_headers_and_with_multiple_locations(self):
        counts = hx.summarize([
            (record(0x49, 0x1A12, 51) + record(0x4A, 0x6CA, 10, {88: 51}), 3),
            (folder(101, 10) + folder(102, 10), 3),
            (header(3, 101, 5) + record(201, 1551, 5, {908: 101}), 3),
            (header(4, 102, 5), 3),
            (record(201, 1551, 6, {908: 102}) + record(202, 1890, 6), 3),
            (record(201, 1551, 7), 0),
            (record(201, 1551, 8), 1),
            (record(201, 1551, 8), 2),
            (record(201, 1551, 9) + header(10, 999, 9), 3),
        ])
        self.assertEqual(counts["details_without_header_ref"], 3)
        self.assertEqual(counts["details_without_header_ref_with_body_object"], 1)
        self.assertEqual(counts["details_without_header_ref_in_both_indexes"], 1)
        self.assertEqual(counts["details_without_header_ref_without_direct_index"], 1)
        self.assertEqual(counts["multiple_locations_in_both_indexes"], 1)
        self.assertEqual(counts["multi_location_details_with_corroborating_folder"], 1)
        self.assertEqual(counts["detail_folder_candidates_without_header_ref_in_both_indexes"], 1)

    def test_folder_field_does_not_override_disagreements_or_guess_references(self):
        counts = summarize_records([
            record(0x49, 0x1A12, 51), record(0x4A, 0x6CA, 10, {88: 51}),
            folder(101, 10), folder(102, 10), folder(103, 999),
            header(3, 101, 5), record(201, 1551, 5, {908: 102}),
            record(201, 1551, 6, {908: 101}), record(201, 1551, 6, {908: 102}),
            record(201, 1551, 7, {908: 101, 912: 1}),
            record(201, 1552, 8, {908: 101}),
            record(201, 1551, 9, {908: 103}),
            record(201, 1551, 10, {908: 101}),
        ])
        self.assertEqual(counts["details_with_folder_candidate"], 2)
        self.assertEqual(counts["details_with_folder_candidate_without_header_ref"], 1)
        self.assertEqual(counts["detail_folder_candidates_matching_header"], 0)
        self.assertEqual(counts["detail_folder_candidates_disagreeing_with_header"], 1)
        self.assertEqual(counts["linked_detail_keys"], 1)

    def test_one_account_two_root_sets_cannot_imply_two_mailboxes(self):
        counts = summarize_records([
            record(73, 6608, 41), record(74, 128, 10), record(74, 128, 20),
            folder(101, 10), folder(201, 20), header(1, 101, 5), header(2, 201, 6),
            record(201, 1552, 5), record(201, 1552, 6),
        ])
        self.assertEqual(counts["account_keys"], 1)
        self.assertEqual(counts["roots_matching_root_objects"], 2)
        self.assertEqual(counts["linked_detail_keys"], 2)

    def test_conflicts_cycles_and_missing_references(self):
        counts = summarize_records([
            folder(101, 10), folder(101, 20), folder(102, 103), folder(103, 102),
            header(1, 101, 5), header(2, 102, 5), header(3, 104, 5),
            header(4, 101, 5), header(4, 102, 5), record(201, 1552, 5),
            record(79, 1072, 6, {292: 5, 532: 101, 552: 102}), record(79, 1100, 7),
        ])
        self.assertEqual(counts["linked_detail_keys"], 0)
        self.assertEqual(counts["ambiguous_chains"], 2)
        self.assertEqual(counts["conflicting_headers"], 1)
        self.assertEqual(counts["missing_folder_or_detail"], 2)
        self.assertEqual(counts["unconfirmed_folder_copies"], 1)
        self.assertEqual(counts["unknown_relevant_layouts"], 1)

    def test_no_partial_decode_or_bad_checksum(self):
        for delta in (-1, 1):
            self.path.write_bytes(store([folder(101, 10)], delta))
            self.assertEqual(hx.probe(self.path)["blocks"]["bad_decompression"], 1)
        for at, reason in [(64, "bad_header_crc"), (-1, "bad_payload_crc")]:
            data = store([folder(101, 10)])
            data[at] ^= 1
            self.path.write_bytes(data)
            self.assertEqual(hx.probe(self.path)["blocks"][reason], 1)

    def test_unsupported_version_and_symlink(self):
        data = store([folder(101, 10)])
        data[8] = ord("j")
        self.path.write_bytes(data)
        self.assertEqual(hx.probe(self.path), {"status": "unsupported_layout"})
        alias = self.path.with_suffix(".link")
        alias.symlink_to(self.path)
        with self.assertRaises(OSError):
            hx.probe(alias)


if __name__ == "__main__":
    unittest.main()
