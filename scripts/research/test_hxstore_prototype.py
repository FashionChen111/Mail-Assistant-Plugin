"""Synthetic regression & security isolation tests for scripts/research/hxstore_prototype.py.

All tests operate strictly on temporary synthetic HxStore.hxd binaries and temp Files/ trees.
"""

from __future__ import annotations

from datetime import datetime, timezone
import gzip
import io
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hxstore_prototype as hp


def to_dotnet_ticks(dt: datetime) -> int:
    epoch = datetime(1970, 1, 1, tzinfo=timezone.utc)
    delta = dt.astimezone(timezone.utc) - epoch
    return hp.TICKS_UNIX_EPOCH + int(delta.total_seconds()) * 10_000_000


def lz4_literal_pack(raw: bytes) -> bytes:
    if len(raw) < 15:
        return bytes([len(raw) << 4]) + raw
    q, r = divmod(len(raw) - 15, 255)
    return b"\xf0" + (b"\xff" * q) + bytes([r]) + raw


def make_object(
    cls: int,
    tag: int,
    key: int,
    *,
    fields_u32: dict[int, int] | None = None,
    fields_u64: dict[int, int] | None = None,
    fields_u8: dict[int, int] | None = None,
    utf16_slots: dict[int, str] | None = None,
    raw_slots: dict[int, tuple[bytes, bool]] | None = None,
    stamp: int = 1,
    lead: int = 0,
    extra_prefix: bytes = b"",
) -> bytes:
    buf = bytearray(tag + lead)
    buf.extend(extra_prefix)
    struct.pack_into("<II", buf, 20, key, 0)
    struct.pack_into("<I", buf, 40, key)
    struct.pack_into("<I", buf, 104, lead)
    struct.pack_into("<Q", buf, 112, stamp)

    for off, val in (fields_u32 or {}).items():
        struct.pack_into("<I", buf, off, val)
    for off, val in (fields_u64 or {}).items():
        struct.pack_into("<Q", buf, off, val)
    for off, val in (fields_u8 or {}).items():
        buf[off] = val & 0xFF

    str_base = tag + lead
    for slot_off, text in (utf16_slots or {}).items():
        encoded = text.encode("utf-16-le") + b"\x00\x00"
        rel = len(buf) - str_base
        buf.extend(encoded)
        struct.pack_into("<II", buf, slot_off, rel, len(encoded) | 0x80000000)

    for slot_off, (blob, flagged) in (raw_slots or {}).items():
        rel = len(buf) - str_base
        buf.extend(blob)
        lword = len(blob) | (0x80000000 if flagged else 0)
        struct.pack_into("<II", buf, slot_off, rel, lword)

    total_len = len(buf)
    struct.pack_into("<HHIHH", buf, 0, 5, tag, total_len, 0, cls)
    return struct.pack("<I", total_len) + bytes(buf)


def make_account(key: int, email: str, *, tag: int = 0x1A12, stamp: int = 1, mismatch: bool = False) -> bytes:
    other = "other-mismatch@corp.example" if mismatch else email
    if tag == 0x19D0:
        return make_object(
            hp.CLS_ACCOUNT,
            tag,
            key,
            utf16_slots={5532: email, 5556: other},
            stamp=stamp,
        )
    return make_object(
        hp.CLS_ACCOUNT,
        tag,
        key,
        utf16_slots={5540: email, 5564: other},
        stamp=stamp,
    )


def make_root(key: int, account_key: int, *, stamp: int = 1) -> bytes:
    return make_object(hp.CLS_MAIL_ACCOUNT_DATA, 0x6CA, key, fields_u32={88: account_key}, stamp=stamp)


def make_view(key: int, parent_key: int, name: str, *, raw_kind: int = 0x7A, tag: int = 0x4D8, stamp: int = 1) -> bytes:
    shift = 8 if tag == 0x4D8 else 0
    return make_object(
        hp.CLS_VIEW,
        tag,
        key,
        fields_u32={32: parent_key, 1160 + shift: raw_kind},
        utf16_slots={1088 + shift: name},
        stamp=stamp,
    )


def make_conv_header(
    key: int,
    view_key: int,
    msg_key: int,
    *,
    subject: str,
    sender_name: str,
    sender_addr: str,
    preview: str = "",
    received_dt: datetime | None = None,
    is_read: bool = False,
    importance: int = 1,
    flag_state: int = 0,
    tag: int = 0x430,
    stamp: int = 1,
) -> bytes:
    dt = received_dt or datetime(2026, 12, 10, 8, 0, 0, tzinfo=timezone.utc)
    u32s = {
        292: msg_key,
        532: view_key,
        552: view_key,
        740: 0 if is_read else 1,
        752: importance,
    }
    u8s = {1033: flag_state} if tag == 0x430 else None
    return make_object(
        hp.CLS_CONVERSATION_HEADER,
        tag,
        key,
        fields_u32=u32s,
        fields_u64={224: to_dotnet_ticks(dt)},
        fields_u8=u8s,
        utf16_slots={884: sender_name, 900: subject, 920: preview, 940: sender_addr},
        stamp=stamp,
    )


def make_message_header(
    key: int,
    view_key: int,
    message_id: str,
    *,
    in_reply_to: str = "",
    item_class: str = "IPM.Note",
    received_dt: datetime | None = None,
    sent_dt: datetime | None = None,
    tag: int = 0x60F,
    stamp: int = 1,
) -> bytes:
    rdt = received_dt or datetime(2026, 12, 10, 8, 0, 0, tzinfo=timezone.utc)
    sdt = sent_dt or rdt
    u64s = {288: to_dotnet_ticks(rdt), 728: to_dotnet_ticks(sdt)}
    if tag == 0x60F:
        u64s[908] = view_key
    slots = {1228: message_id, 1236: item_class}
    if in_reply_to:
        slots[1212] = in_reply_to
    return make_object(hp.CLS_MESSAGE_HEADER, tag, key, fields_u64=u64s, utf16_slots=slots, stamp=stamp)


def make_message_data(
    key: int,
    *,
    inline_html: str | None = None,
    efm_path: str | None = None,
    tag: int = 0x762,
    stamp: int = 1,
) -> bytes:
    raw_slots = {}
    if inline_html is not None:
        raw_slots[1668] = (inline_html.encode("utf-8"), True)
    if efm_path is not None:
        raw_slots[1784] = (efm_path.encode("utf-16-le") + b"\x00\x00", True)
    return make_object(hp.CLS_MESSAGE_DATA, tag, key, raw_slots=raw_slots, stamp=stamp)


def make_person(key: int, msg_key: int, name: str, addr: str, *, kind_raw: int = 2, stamp: int = 1) -> bytes:
    return make_object(
        hp.CLS_PERSON,
        0x15E,
        key,
        fields_u32={32: msg_key, 316: kind_raw},
        utf16_slots={292: name, 300: addr},
        stamp=stamp,
    )


def make_attachment(
    key: int,
    msg_key: int,
    name: str,
    size: int,
    *,
    download_status: int = 2,
    path: str = "",
    tag: int = 0x318,
    stamp: int = 1,
) -> bytes:
    if tag == 0x318:
        slots = {608: name}
        if path:
            slots[648] = path
        return make_object(
            hp.CLS_ATTACHMENT_HEADER,
            tag,
            key,
            fields_u32={380: msg_key, 568: size, 624: download_status},
            utf16_slots=slots,
            stamp=stamp,
        )
    return make_object(hp.CLS_ATTACHMENT_HEADER, tag, key, fields_u32={380: msg_key}, stamp=stamp)


def make_block(records: list[bytes], *, kind: int = 8, join_with_trailer: bool = True, raw_payload: bytes | None = None) -> bytes:
    if raw_payload is not None:
        raw = raw_payload
    elif join_with_trailer:
        raw = bytes(hp.HEAD_SIZE) + hp.TRAILER.join(records)
    else:
        raw = b"".join(records)
    packed = lz4_literal_pack(raw) if kind == 8 else b"\x01\x02\x03\x04" * 10
    block = bytearray(40) + bytearray(packed)
    struct.pack_into("<QIIII", block, 8, 0x5D0245643B706A05, kind, len(packed), len(raw), 4)
    struct.pack_into("<I", block, 4, zlib.crc32(block[8:]))
    struct.pack_into("<I", block, 0, zlib.crc32(block[4:32]))
    return bytes(block)


def build_store_file(
    block_specs: list[dict],
    *,
    include_index: bool = True,
    declared_entries: int = 0,
    declared_overflow: int = 0,
) -> bytes:
    """Build a valid Nostromo 'i' file with optional A/B checkpoint index areas."""
    buf = bytearray(64)
    buf[:9] = b"Nostromoi"
    struct.pack_into("<Q", buf, 56, 4096)

    area_a_off = 0x25000
    area_b_off = area_a_off + hp.INDEX_AREA_BYTES
    data_start = area_b_off + hp.INDEX_AREA_BYTES + 0x1000 if include_index else 0x1000
    buf.extend(bytes(data_start - len(buf)))

    if include_index:
        struct.pack_into("<Q", buf, 0x58, area_a_off)
        struct.pack_into("<II", buf, 0x68, declared_entries, declared_overflow)
        struct.pack_into("<Q", buf, 0x78, area_b_off)

    slot_a = 0
    slot_b = 0
    for spec in block_specs:
        # Align each block to 256-byte boundary so checkpoint slot (offset // 256) is exact.
        pad = (-len(buf)) % 256
        if pad:
            buf.extend(bytes(pad))
        blk_off = len(buf)
        blk_bytes = make_block(
            spec.get("records", []),
            kind=spec.get("kind", 8),
            join_with_trailer=spec.get("join_with_trailer", True),
            raw_payload=spec.get("raw_payload"),
        )
        buf.extend(blk_bytes)
        if include_index:
            size_cls = min(255, (len(blk_bytes) + 511) // 512)
            if spec.get("in_a"):
                struct.pack_into("<IB", buf, area_a_off + slot_a * 5, blk_off // 256, size_cls)
                slot_a += 1
            if spec.get("in_b"):
                struct.pack_into("<IB", buf, area_b_off + slot_b * 5, blk_off // 256, size_cls)
                slot_b += 1

    return bytes(buf)


class HxStorePrototypeTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self.store_path = self.root / "HxStore.hxd"

    def test_01_conversation_header_vs_message_header_and_virtual_tome(self):
        # 3-message thread in Inbox; only msg 303 has 0x4F; virtual "To Me" (0x7a) also has a 0x4F -> 303.
        t1 = datetime(2026, 12, 10, 9, 0, 0, tzinfo=timezone.utc)
        t2 = datetime(2026, 12, 11, 9, 0, 0, tzinfo=timezone.utc)
        t3 = datetime(2026, 12, 12, 9, 0, 0, tzinfo=timezone.utc)
        records = [
            make_account(41, "alice@corp.example"),
            make_root(10, 41),
            make_view(101, 10, "Inbox", raw_kind=0x61),
            make_view(102, 10, "To Me", raw_kind=0x7A),
            make_message_header(301, 101, "<m1@corp.example>", received_dt=t1),
            make_message_data(301, inline_html="<html><body>第一封历史邮件正文</body></html>"),
            make_message_header(302, 101, "<m2@corp.example>", in_reply_to="<m1@corp.example>", received_dt=t2),
            make_message_data(302, inline_html="<html><body>第二封中间回复正文</body></html>"),
            make_message_header(303, 101, "<m3@corp.example>", in_reply_to="<m2@corp.example>", received_dt=t3),
            make_message_data(303, inline_html="<html><body>第三封最新回复正文</body></html>"),
            make_conv_header(
                401, 101, 303, subject="Re: 季度评审", sender_name="Bob", sender_addr="bob@corp.example",
                preview="第三封最新回复正文", received_dt=t3,
            ),
            make_conv_header(
                402, 102, 303, subject="Re: 季度评审", sender_name="Bob", sender_addr="bob@corp.example",
                preview="第三封最新回复正文", received_dt=t3,
            ),
        ]
        self.store_path.write_bytes(build_store_file([{"records": records, "in_a": True, "in_b": True}]))
        proto = hp.HxStoreReadOnlyPrototype(str(self.store_path))
        access = {"mode": "whitelist", "folders": ["Inbox"], "emergencyLock": False}

        folders = proto.list_folders("alice@corp.example", access, include_counts=True)
        self.assertEqual([f["path"] for f in folders], ["Inbox"])
        self.assertEqual(folders[0]["total_count"], 3)

        recent = proto.list_recent_emails("alice@corp.example", access)
        self.assertEqual([r["detail_key"] for r in recent], [303, 302, 301])

        hits = proto.search_emails("alice@corp.example", access, folder="Inbox", query="第一封历史邮件")
        self.assertEqual([r["detail_key"] for r in hits], [301])

        thread = proto.get_thread("alice@corp.example", access, 301)
        self.assertEqual([r["detail_key"] for r in thread], [301, 302, 303])

        audit = proto.build_privacy_safe_audit("alice@corp.example")
        self.assertEqual(audit["identity_and_views"]["virtual_views_detected"], 1)
        self.assertEqual(audit["messages_and_coverage"]["messages_without_0x4f_ref"], 2)
        self.assertEqual(audit["messages_and_coverage"]["messages_with_multiple_0x4f_views"], 1)

    def test_02_account_binding_19d0_1a12_isolation_and_fail_closed(self):
        # Two accounts (one 0x19D0, one 0x1A12) each with "收件箱/项目A"
        records = [
            make_account(41, "alice@corp.example", tag=0x19D0),
            make_account(42, "bob@corp.example", tag=0x1A12),
            make_root(10, 41),
            make_root(20, 42),
            make_view(101, 10, "收件箱", raw_kind=0x61),
            make_view(102, 101, "项目A", raw_kind=0x7A),
            make_view(201, 20, "收件箱", raw_kind=0x61),
            make_view(202, 201, "项目A", raw_kind=0x7A),
            make_message_header(301, 102, "<a1@corp.example>"),
            make_message_data(301, inline_html="<p>Alice 专属项目数据</p>"),
            make_message_header(302, 202, "<b1@corp.example>"),
            make_message_data(302, inline_html="<p>Bob 专属机密数据</p>"),
        ]
        self.store_path.write_bytes(build_store_file([{"records": records, "in_a": True, "in_b": True}]))
        proto = hp.HxStoreReadOnlyPrototype(str(self.store_path))
        access = {"mode": "whitelist", "folders": ["收件箱/项目A"], "emergencyLock": False}

        alice_msgs = proto.search_emails("ALICE@corp.example", access)
        self.assertEqual([m["detail_key"] for m in alice_msgs], [301])
        bob_msgs = proto.search_emails("bob@corp.example", access)
        self.assertEqual([m["detail_key"] for m in bob_msgs], [302])

        # Cross-account direct read must fail closed with PERM_001.
        with self.assertRaises(hp.PrototypeError) as ctx:
            proto.read_email("alice@corp.example", access, 302)
        self.assertEqual(ctx.exception.code, "PERM_001")
        self.assertEqual(ctx.exception.reason, "cross_account")

        # Mismatched SMTP slots in 0x49 must fail closed even if Sent folder has mail.
        bad_records = [
            make_account(41, "alice@corp.example", tag=0x1A12, mismatch=True),
            make_root(10, 41),
            make_view(101, 10, "Sent Items", raw_kind=0x65),
            make_message_header(301, 101, "<s1@corp.example>"),
            make_conv_header(
                401, 101, 301, subject="Sent", sender_name="Alice", sender_addr="alice@corp.example"
            ),
        ]
        bad_path = self.root / "bad_acc.hxd"
        bad_path.write_bytes(build_store_file([{"records": bad_records}]))
        bad_proto = hp.HxStoreReadOnlyPrototype(str(bad_path))
        with self.assertRaises(hp.PrototypeError) as ctx2:
            bad_proto.build_account_folder_tree("alice@corp.example", access)
        self.assertEqual(ctx2.exception.code, "AUTH_001")
        self.assertEqual(ctx2.exception.reason, "account_smtp_unverified")

        # Multiple 0x4A roots for the same 0x49 account (rebuild coexistence) must fail closed.
        rebuild_records = [
            make_account(41, "alice@corp.example"),
            make_root(10, 41),
            make_root(11, 41),
            make_view(101, 10, "Inbox", raw_kind=0x61),
            make_view(102, 11, "Inbox", raw_kind=0x61),
        ]
        rebuild_path = self.root / "rebuild.hxd"
        rebuild_path.write_bytes(build_store_file([{"records": rebuild_records}]))
        rebuild_proto = hp.HxStoreReadOnlyPrototype(str(rebuild_path))
        with self.assertRaises(hp.PrototypeError) as ctx3:
            rebuild_proto.build_account_folder_tree("alice@corp.example", access)
        self.assertEqual(ctx3.exception.code, "PERM_001")
        self.assertEqual(ctx3.exception.reason, "ambiguous_account_root")

    def test_03_folder_safety_guards_and_emergency_lock(self):
        records = [
            make_account(41, "alice@corp.example"),
            make_root(10, 41),
            make_view(101, 10, "Inbox", raw_kind=0x61),
            make_view(102, 10, "Bad/Slash", raw_kind=0x7A),
            make_view(103, 10, "Bad\\Backslash", raw_kind=0x7A),
            make_view(104, 105, "CycleA", raw_kind=0x7A),
            make_view(105, 104, "CycleB", raw_kind=0x7A),
            make_view(106, 999, "OrphanFolder", raw_kind=0x7A),
            make_view(107, 10, "Project", raw_kind=0x7A),
            make_view(108, 10, "project", raw_kind=0x7A),
            make_view(109, 107, "SubFolder", raw_kind=0x7A),
            make_message_header(301, 101, "<ok@corp.example>"),
            make_message_header(302, 109, "<dup@corp.example>"),
        ]
        self.store_path.write_bytes(build_store_file([{"records": records}]))
        proto = hp.HxStoreReadOnlyPrototype(str(self.store_path))
        open_access = {"mode": "blacklist", "folders": [], "emergencyLock": False}

        folders = proto.list_folders("alice@corp.example", open_access)
        self.assertEqual([f["path"] for f in folders], ["Inbox"])

        with self.assertRaises(hp.PrototypeError) as ctx:
            proto.read_email("alice@corp.example", open_access, 302)
        self.assertEqual(ctx.exception.code, "PERM_001")
        self.assertEqual(ctx.exception.reason, "duplicate_path")

        locked_access = {"mode": "whitelist", "folders": ["Inbox"], "emergencyLock": True}
        with self.assertRaises(hp.PrototypeError) as ctx_lock:
            proto.list_folders("alice@corp.example", locked_access)
        self.assertEqual(ctx_lock.exception.code, "PERM_001")
        self.assertEqual(ctx_lock.exception.reason, "emergency_lock")

    def test_04_move_authorized_to_restricted_with_stale_direct_both_copy(self):
        # Old block (stamp=1): Inbox (allowed). New block (stamp=2): 薪酬机密 (denied).
        # Both blocks are CRC-valid and referenced by both checkpoint index areas!
        old_blk = {
            "records": [
                make_account(41, "alice@corp.example"),
                make_root(10, 41),
                make_view(101, 10, "Inbox", raw_kind=0x61),
                make_view(102, 10, "薪酬机密", raw_kind=0x7A),
                make_message_header(301, 101, "<salary@corp.example>", stamp=1),
                make_conv_header(
                    401, 101, 301, subject="2026调薪方案", sender_name="HR", sender_addr="hr@corp.example",
                    preview="机密薪资细节", stamp=1,
                ),
                make_message_data(301, inline_html="<p>机密薪资细节</p>", stamp=1),
            ],
            "in_a": True,
            "in_b": True,
        }
        new_blk = {
            "records": [
                make_message_header(301, 102, "<salary@corp.example>", stamp=2),
                make_conv_header(
                    401, 102, 301, subject="2026调薪方案", sender_name="HR", sender_addr="hr@corp.example",
                    preview="机密薪资细节", stamp=2,
                ),
            ],
            "in_a": True,
            "in_b": True,
        }
        self.store_path.write_bytes(build_store_file([old_blk, new_blk]))
        proto = hp.HxStoreReadOnlyPrototype(str(self.store_path))
        access = {"mode": "whitelist", "folders": ["Inbox"], "emergencyLock": False}

        self.assertEqual(proto.search_emails("alice@corp.example", access, query="调薪"), [])
        with self.assertRaises(hp.PrototypeError) as ctx:
            proto.read_email("alice@corp.example", access, 301)
        self.assertEqual(ctx.exception.code, "PERM_001")
        self.assertEqual(ctx.exception.reason, "not_in_whitelist")

    def test_05_move_restricted_to_authorized_strict_historical_and_stamp_tie(self):
        # Case A: Moved from 薪酬机密 (denied, stamp=1) to Inbox (allowed, stamp=2), uncompacted old block present.
        blk_old = {
            "records": [
                make_account(41, "alice@corp.example"),
                make_root(10, 41),
                make_view(101, 10, "Inbox", raw_kind=0x61),
                make_view(102, 10, "薪酬机密", raw_kind=0x7A),
                make_message_header(301, 102, "<move@corp.example>", stamp=1),
                make_message_data(301, inline_html="<p>旧在机密目录的邮件</p>", stamp=1),
            ],
            "in_a": False,
            "in_b": False,
        }
        blk_new = {
            "records": [
                make_message_header(301, 101, "<move@corp.example>", stamp=2),
                make_conv_header(
                    401, 101, 301, subject="移动邮件", sender_name="HR", sender_addr="hr@corp.example",
                    preview="旧在机密目录的邮件", stamp=2,
                ),
            ],
            "in_a": True,
            "in_b": True,
        }
        self.store_path.write_bytes(build_store_file([blk_old, blk_new]))
        access = {"mode": "whitelist", "folders": ["Inbox"], "emergencyLock": False}

        strict_proto = hp.HxStoreReadOnlyPrototype(str(self.store_path), strict_historical_acl=True)
        self.assertEqual(strict_proto.search_emails("alice@corp.example", access), [])
        with self.assertRaises(hp.PrototypeError) as ctx:
            strict_proto.read_email("alice@corp.example", access, 301)
        self.assertEqual(ctx.exception.code, "PERM_001")
        self.assertEqual(ctx.exception.reason, "historical_location_conflict")

        # Contrast with non-strict latest-only mode (explicitly unsafe if uncompacted remnants exist):
        relaxed_proto = hp.HxStoreReadOnlyPrototype(str(self.store_path), strict_historical_acl=False)
        self.assertEqual([m["detail_key"] for m in relaxed_proto.search_emails("alice@corp.example", access)], [301])

        # Case B: Stamp tie between two different views must fail closed regardless of file offset.
        tie_path = self.root / "tie.hxd"
        tie_path.write_bytes(
            build_store_file([
                {
                    "records": [
                        make_account(41, "alice@corp.example"),
                        make_root(10, 41),
                        make_view(101, 10, "Inbox", raw_kind=0x61),
                        make_view(102, 10, "Archive", raw_kind=0x63),
                        make_message_header(301, 101, "<tie@corp.example>", stamp=5),
                    ],
                },
                {
                    "records": [make_message_header(301, 102, "<tie@corp.example>", stamp=5)],
                },
            ])
        )
        tie_proto = hp.HxStoreReadOnlyPrototype(str(tie_path), strict_historical_acl=False)
        with self.assertRaises(hp.PrototypeError) as ctx_tie:
            tie_proto.read_email("alice@corp.example", {"mode": "whitelist", "folders": ["Inbox", "Archive"]}, 301)
        self.assertEqual(ctx_tie.exception.code, "PERM_001")
        self.assertEqual(ctx_tie.exception.reason, "ambiguous_revision_conflict")

    def test_06_type16_journal_blocks_and_uncompacted_deletion_boundary(self):
        records = [
            make_account(41, "alice@corp.example"),
            make_root(10, 41),
            make_view(101, 10, "Inbox", raw_kind=0x61),
            make_message_header(301, 101, "<deleted-not-compacted@corp.example>", stamp=1),
        ]
        # Store has 1 data block (not in A/B direct slots, simulating overflow bucket or uncompacted copy) + 1 type-16 block.
        self.store_path.write_bytes(
            build_store_file(
                [
                    {"records": records, "in_a": False, "in_b": False},
                    {"kind": 16},
                ],
                declared_entries=1,
                declared_overflow=1,
            )
        )
        proto = hp.HxStoreReadOnlyPrototype(str(self.store_path))
        audit = proto.build_privacy_safe_audit("alice@corp.example")
        self.assertEqual(audit["container"]["valid"], 1)
        self.assertEqual(audit["container"]["type_16_journal_blocks"], 1)
        self.assertEqual(audit["container"].get("other_layout", 0), 0)
        self.assertEqual(audit["container"]["direct_neither"], 1)
        # Demonstrates structural boundary: without server sync state, a single uncompacted deleted block
        # is structurally indistinguishable from an overflow-bucket live message.
        self.assertEqual(audit["messages_and_coverage"]["message_headers_0xc9"], 1)

    def test_07_cross_folder_thread_restricted_all_or_nothing(self):
        records = [
            make_account(41, "alice@corp.example"),
            make_root(10, 41),
            make_view(101, 10, "Inbox", raw_kind=0x61),
            make_view(102, 10, "法务机密", raw_kind=0x7A),
            make_message_header(301, 101, "<t1@corp.example>"),
            make_message_header(302, 102, "<t2@corp.example>", in_reply_to="<t1@corp.example>"),
            make_message_header(303, 101, "<t3@corp.example>", in_reply_to="<t2@corp.example>"),
            make_conv_header(401, 101, 303, subject="Re: 合同纠纷", sender_name="Legal", sender_addr="legal@corp.example"),
        ]
        self.store_path.write_bytes(build_store_file([{"records": records}]))
        proto = hp.HxStoreReadOnlyPrototype(str(self.store_path))
        access = {"mode": "whitelist", "folders": ["Inbox"], "emergencyLock": False}

        # Inbox messages individually readable, but get_thread must reject entire thread.
        self.assertEqual(proto.read_email("alice@corp.example", access, 301)["detail_key"], 301)
        with self.assertRaises(hp.PrototypeError) as ctx:
            proto.get_thread("alice@corp.example", access, 301)
        self.assertEqual(ctx.exception.code, "PERM_001")
        self.assertEqual(ctx.exception.reason, "THREAD_RESTRICTED")

    def test_08_chinese_inline_efmdata_traversal_preview_attachments_and_no_mime(self):
        efm_dir = self.root / "Files" / "S0" / "2" / "EFMData"
        efm_dir.mkdir(parents=True)
        large_html = (
            "<html><head><style>.x{}</style><script>secretJs()</script></head>"
            "<body><div style='display:none'>隐藏文本</div>"
            f"<p>中文长正文测试：{'甲乙丙丁' * 5000}</p></body></html>"
        )
        (efm_dir / "101.dat").write_bytes(gzip.compress(large_html.encode("utf-8")))

        # External file outside Files/ to verify traversal/symlink guard
        secret_outside = self.root / "outside.dat"
        secret_outside.write_bytes(gzip.compress(b"<html><body>OUTSIDE_SECRET</body></html>"))
        (efm_dir / "link.dat").symlink_to(secret_outside)

        records = [
            make_account(41, "alice@corp.example"),
            make_root(10, 41),
            make_view(101, 10, "Inbox", raw_kind=0x61),
            # 301: EFMData valid + downloaded/not-downloaded/inline-guid attachments
            make_message_header(301, 101, "<efm@corp.example>"),
            make_conv_header(401, 101, 301, subject="大正文测试", sender_name="张三", sender_addr="z@corp.example", preview="摘要"),
            make_message_data(301, efm_path="~/Files/S0/2/EFMData/101.dat"),
            make_person(501, 301, "Alice", "alice@corp.example", kind_raw=2),
            make_person(502, 301, "Carol", "carol@corp.example", kind_raw=3),
            make_attachment(601, 301, "report.pdf", 2048, download_status=2, path="~/Files/S0/2/Attachments/0/report.pdf"),
            make_attachment(602, 301, "pending.zip", 99999, download_status=5),
            make_attachment(603, 301, "12345678-1234-1234-1234-1234567890ab", 512, download_status=2),
            # 302: Preview-only message (no HTML body)
            make_message_header(302, 101, "<prev@corp.example>"),
            make_conv_header(402, 101, 302, subject="仅预览", sender_name="李四", sender_addr="l@corp.example", preview="仅有255字符预览"),
            make_message_data(302),
            # 303: Traversal attempt
            make_message_header(303, 101, "<trav@corp.example>"),
            make_message_data(303, efm_path="~/Files/S0/2/EFMData/../../outside.dat"),
            # 304: Symlink escape attempt
            make_message_header(304, 101, "<sym@corp.example>"),
            make_message_data(304, efm_path="~/Files/S0/2/EFMData/link.dat"),
            # 305: Missing EFM file + 0x31E partial attachment layout
            make_message_header(305, 101, "<miss@corp.example>"),
            make_message_data(305, efm_path="~/Files/S0/2/EFMData/404.dat"),
            make_attachment(604, 305, "", 0, tag=0x31E),
        ]
        self.store_path.write_bytes(build_store_file([{"records": records}]))
        proto = hp.HxStoreReadOnlyPrototype(str(self.store_path), profile_root=str(self.root))
        access = {"mode": "whitelist", "folders": ["Inbox"], "emergencyLock": False}

        m301 = proto.read_email("alice@corp.example", access, "ol:m:v1:41:101:301", require_full_body=True)
        self.assertEqual(m301["body_kind"], "external_efm")
        self.assertIn("甲乙丙丁", m301["body_text"])
        self.assertNotIn("secretJs", m301["body_text"])
        self.assertNotIn("隐藏文本", m301["body_text"])
        self.assertEqual(m301["to"], ["Alice <alice@corp.example>"])
        self.assertEqual(m301["cc"], ["Carol <carol@corp.example>"])
        self.assertTrue(m301["has_attachments"])
        self.assertEqual(len(m301["attachments"]), 3)
        self.assertTrue(m301["attachments"][0]["downloaded"])
        self.assertFalse(m301["attachments"][1]["downloaded"])
        self.assertTrue(m301["attachments"][2]["is_inline"])

        # Preview-only fails when full body required, succeeds with preview otherwise.
        self.assertEqual(proto.read_email("alice@corp.example", access, 302)["body_text"], "仅有255字符预览")
        with self.assertRaises(hp.PrototypeError) as ctx_prev:
            proto.read_email("alice@corp.example", access, 302, require_full_body=True)
        self.assertEqual(ctx_prev.exception.reason, "PARTIALLY_DOWNLOADED")

        for mid in (303, 304, 305):
            with self.assertRaises(hp.PrototypeError) as ctx_efm:
                proto.read_email("alice@corp.example", access, mid, require_full_body=True)
            self.assertEqual(ctx_efm.exception.code, "EMAIL_001")
            self.assertEqual(ctx_efm.exception.reason, "PARTIALLY_DOWNLOADED")

        # Raw MIME EML export is explicitly unavailable in HxStore.
        with self.assertRaises(hp.PrototypeError) as ctx_eml:
            proto.export_eml("alice@corp.example", access, 301)
        self.assertEqual(ctx_eml.exception.code, "EMAIL_001")
        self.assertEqual(ctx_eml.exception.reason, "RAW_MIME_UNAVAILABLE_IN_HXSTORE")

    def test_09_zero_length_slot_never_reads_first_string_and_bad_utf16(self):
        # Craft 0x4F where preview (920) has rel=0 and length=0, while subject (900) sits at rel=0!
        obj = bytearray(make_conv_header(
            401, 101, 301, subject="FIRST_STRING_SUBJECT", sender_name="Sender", sender_addr="s@corp.example"
        ))
        # Reset preview slot (920) explicitly to rel=0, len=0; verify it returns "" (not FIRST_STRING_SUBJECT).
        struct.pack_into("<II", obj, 4 + 920, 0, 0)
        view = memoryview(obj)[4:]
        prev, ok = hp.read_utf16_slot(view, 0x430, 920)
        self.assertTrue(ok)
        self.assertEqual(prev, "")

        # Corrupt subject NUL terminator -> must reject cleanly.
        subj_rel, subj_len = struct.unpack_from("<II", obj, 4 + 900)
        subj_end = 4 + 0x430 + subj_rel + (subj_len & 0x7FFFFFFF)
        obj[subj_end - 2 : subj_end] = b"XX"
        subj, ok_bad = hp.read_utf16_slot(memoryview(obj)[4:], 0x430, 900)
        self.assertFalse(ok_bad)
        self.assertEqual(subj, "")

    def test_10_resynced_copy_never_beats_clean_copy_and_damaged_blocks(self):
        clean_blk = {
            "records": [
                make_account(41, "alice@corp.example"),
                make_root(10, 41),
                make_view(101, 10, "Inbox", raw_kind=0x61),
                make_message_header(301, 101, "<clean@corp.example>", stamp=1),
            ],
            "in_a": True,
            "in_b": True,
        }
        # Inject unknown gap bytes before 0xC9 so it is marked resynced=True, with higher stamp=99 pointing to a forbidden folder!
        gap_payload = (
            b"\x11\x22\x33\x44\x55\x66\x77\x88"
            + make_view(102, 10, "DeniedFolder", raw_kind=0x7A)
        )
        # Put another gap before the resynced 0xC9
        resynced_payload = gap_payload + b"\x99\xaa\xbb\xcc" + make_message_header(301, 102, "<clean@corp.example>", stamp=99)
        self.store_path.write_bytes(
            build_store_file([clean_blk, {"raw_payload": resynced_payload}])
        )
        # Clean copy (stamp=1) wins over resynced copy (stamp=99), and note strict_historical_acl still inspects all blocks!
        proto = hp.HxStoreReadOnlyPrototype(str(self.store_path), strict_historical_acl=False)
        access = {"mode": "whitelist", "folders": ["Inbox"], "emergencyLock": False}
        rec = proto.read_email("alice@corp.example", access, 301)
        self.assertEqual(rec["folder"], "Inbox")
        self.assertGreaterEqual(proto.resynced_kept, 1)

    def test_11_zero_pii_audit_json_and_cli_errors(self):
        efm_dir = self.root / "Files" / "S0" / "2" / "EFMData"
        efm_dir.mkdir(parents=True)
        (efm_dir / "9.dat").write_bytes(gzip.compress("<html><body>机密正文ABC</body></html>".encode("utf-8")))
        records = [
            make_account(41, "top-secret-ceo@corp.example"),
            make_root(10, 41),
            make_view(101, 10, "绝密并购目录", raw_kind=0x61),
            make_message_header(301, 101, "<secret@corp.example>"),
            make_conv_header(
                401, 101, 301, subject="机密主题XYZ", sender_name="SecretSender", sender_addr="boss@corp.example",
                preview="机密预览PII",
            ),
            make_message_data(301, efm_path="~/Files/S0/2/EFMData/9.dat"),
            make_attachment(601, 301, "secret-att.pdf", 1234, download_status=2),
        ]
        self.store_path.write_bytes(build_store_file([{"records": records, "in_a": True, "in_b": True}]))

        env = {**os.environ, "HXD_TARGET_EMAIL": "top-secret-ceo@corp.example"}
        proc = subprocess.run(
            [sys.executable, "-B", os.path.join(os.path.dirname(__file__), "hxstore_prototype.py"), "--audit-json", str(self.store_path)],
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        audit = json.loads(proc.stdout)
        self.assertEqual(audit["status"], "ok")
        self.assertEqual(audit["identity_and_views"]["target_account_binding_status"], "verified_unique")
        self.assertEqual(audit["messages_and_coverage"]["body_external_efm"], 1)
        self.assertEqual(audit["messages_and_coverage"]["body_efm_existing_files"], 1)
        self.assertEqual(audit["messages_and_coverage"]["attachments_downloaded"], 1)
        self.assertEqual(audit["tool_readiness"]["exchange_save_email"], "blocked_missing_mime")
        self.assertEqual(audit["tool_readiness"]["exchange_save_draft"], "blocked_no_write")

        for forbidden in ("top-secret-ceo", "corp.example", "绝密并购目录", "机密主题XYZ", "机密正文ABC", "机密预览PII", "SecretSender", "secret-att.pdf"):
            self.assertNotIn(forbidden, proc.stdout)

        # Missing file, symlink, and invalid header must exit non-zero cleanly.
        missing = self.root / "does-not-exist.hxd"
        link = self.root / "alias.hxd"
        link.symlink_to(self.store_path)
        bad_magic = self.root / "bad.hxd"
        bad_magic.write_bytes(b"NOT_NOSTROMO" + bytes(128))
        for bad_target, expected_status in [(missing, "read_error"), (link, "read_error"), (bad_magic, "invalid_header")]:
            buf = io.StringIO()
            from contextlib import redirect_stdout
            with redirect_stdout(buf):
                rc = hp.main(["--audit-json", str(bad_target)])
            self.assertEqual(rc, 1)
            self.assertEqual(json.loads(buf.getvalue())["status"], expected_status)

    def test_12_pure_python_lz4_vs_libcompression_parity(self):
        raw_samples = [
            b"abc",
            b"0123456789" * 40 + "中文混合内容".encode("utf-8") * 12,
            bytes(range(256)) * 2,
        ]
        for raw in raw_samples:
            packed = lz4_literal_pack(raw)
            self.assertEqual(hp.decompress_lz4_block(packed, len(raw), use_native=True), raw)
            self.assertEqual(hp.decompress_lz4_block(packed, len(raw), use_native=False), raw)
            self.assertIsNone(hp.decompress_lz4_block(packed, len(raw) - 1, use_native=True))
            self.assertIsNone(hp.decompress_lz4_block(packed, len(raw) - 1, use_native=False))

        # Overlapping match sequence
        packed_match = bytes([0xA2]) + b"0123456789" + b"\x02\x00" + bytes([0x50]) + b"ABCDE"
        expected_match = b"0123456789898989ABCDE"
        self.assertEqual(hp.decompress_lz4_block(packed_match, len(expected_match), use_native=True), expected_match)
        self.assertEqual(hp.decompress_lz4_block(packed_match, len(expected_match), use_native=False), expected_match)

    def test_13_corrupt_blocks_and_folder_acl_error_paths(self):
        good_blk = make_block([
            make_account(41, "alice@corp.example"),
            make_root(10, 41),
            make_view(101, 10, "Inbox", raw_kind=0x61),
            make_view(102, 10, "SecretFolder", raw_kind=0x7A),
            make_message_header(301, 101, "<ok@corp.example>"),
            make_message_header(302, 102, "<sec@corp.example>"),
        ])
        bad_hdr = bytearray(make_block([make_view(103, 10, "Ghost", raw_kind=0x7A)]))
        bad_hdr[0] ^= 1
        bad_pay = bytearray(make_block([make_view(104, 10, "Ghost2", raw_kind=0x7A)]))
        bad_pay[-1] ^= 1

        hdr = bytearray(64)
        hdr[:9] = b"Nostromoi"
        struct.pack_into("<Q", hdr, 56, 4096)
        self.store_path.write_bytes(bytes(hdr) + good_blk + bytes(bad_hdr) + bytes(bad_pay))

        proto = hp.HxStoreReadOnlyPrototype(str(self.store_path))
        self.assertEqual(proto.snapshot["blocks"]["valid"], 1)
        self.assertEqual(proto.snapshot["blocks"]["bad_header_crc"], 1)
        self.assertEqual(proto.snapshot["blocks"]["bad_payload_crc"], 1)

        access = {"mode": "whitelist", "folders": ["Inbox"], "emergencyLock": False}
        folders = proto.list_folders("alice@corp.example", access, include_counts=True)
        by_path = {f["path"]: f for f in folders}
        self.assertEqual(by_path["Inbox"]["total_count"], 1)
        self.assertFalse(by_path["SecretFolder"]["allowed"])
        self.assertNotIn("total_count", by_path["SecretFolder"])

        with self.assertRaises(hp.PrototypeError) as ctx:
            proto.search_emails("alice@corp.example", access, folder="SecretFolder")
        self.assertEqual(ctx.exception.code, "PERM_001")
        self.assertEqual(ctx.exception.reason, "not_in_whitelist")

        with self.assertRaises(hp.PrototypeError) as ctx_nf:
            proto.search_emails("alice@corp.example", access, folder="NonExistent")
        self.assertEqual(ctx_nf.exception.code, "EMAIL_001")
        self.assertEqual(ctx_nf.exception.reason, "folder_not_found")

    def test_14_bad_utf16_surrogate_internal_nul_and_ticks_bounds(self):
        # Unpaired high surrogate (0xD800) and embedded NUL must both be rejected by read_utf16_slot.
        obj = bytearray(make_conv_header(401, 101, 301, subject="OK", sender_name="N", sender_addr="n@corp.example"))
        base = 4 + 0x430
        rel_sur = len(obj) - base
        obj.extend(b"\x00\xd8\x00\x00")
        struct.pack_into("<II", obj, 4 + 900, rel_sur, 4 | 0x80000000)
        struct.pack_into("<II", obj, 0, len(obj) - 4, 5 | (0x430 << 16))
        struct.pack_into("<I", obj, 8, len(obj) - 4)
        _, ok_sur = hp.read_utf16_slot(memoryview(obj)[4:], 0x430, 900)
        self.assertFalse(ok_sur)

        rel_nul = len(obj) - base
        obj.extend("a\x00b\x00".encode("utf-16-le"))
        struct.pack_into("<II", obj, 4 + 900, rel_nul, 8 | 0x80000000)
        struct.pack_into("<I", obj, 0, len(obj) - 4)
        struct.pack_into("<I", obj, 8, len(obj) - 4)
        _, ok_nul = hp.read_utf16_slot(memoryview(obj)[4:], 0x430, 900)
        self.assertFalse(ok_nul)

        # .NET ticks boundary checks
        tbuf = bytearray(32)
        struct.pack_into("<Q", tbuf, 0, 0)
        struct.pack_into("<Q", tbuf, 8, hp.MAX_UNUSED_TICKS)
        struct.pack_into("<Q", tbuf, 16, to_dotnet_ticks(datetime(2026, 12, 14, 10, 0, 0, tzinfo=timezone.utc)))
        self.assertIsNone(hp.read_dotnet_ticks(tbuf, 0))
        self.assertIsNone(hp.read_dotnet_ticks(tbuf, 8))
        self.assertEqual(hp.read_dotnet_ticks(tbuf, 16), "2026-12-14T10:00:00Z")


if __name__ == "__main__":
    unittest.main()
