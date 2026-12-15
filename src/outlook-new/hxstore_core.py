"""Mac New Outlook HxStore.hxd read-only validation prototype & privacy-preserving auditor.

Research-only module grounded in HxCore.framework ObjectGen headers (Outlook 16.115.3)
and existing Mail Assistant ACL semantics. Never modifies Outlook stores, never accesses
the network, and never emits real email addresses, folder names, subjects, bodies, or paths
in audit JSON output.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict, deque
import ctypes
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import html as html_lib
from html.parser import HTMLParser
import json
import os
import re
import stat
import struct
import sys
import zlib

BLOCK_MAGIC = bytes.fromhex("056a703b6445025d")
TRAILER = bytes.fromhex("0000000000010000000001")
HEAD_SIZE = 15
MAX_BLOCK = 32 << 20
CHUNK_SIZE = 1 << 20
MAX_BODY_BYTES = 16 << 20
INDEX_SLOTS = 65536
INDEX_AREA_BYTES = INDEX_SLOTS * 5

TICKS_UNIX_EPOCH = 621_355_968_000_000_000
MAX_UNUSED_TICKS = 0x2BCA2875F4373FFF

# Official HxObjectType constants (HxObjectTypes.g.h)
CLS_ACCOUNT = 0x49
CLS_MAIL_ACCOUNT_DATA = 0x4A
CLS_VIEW = 0x4D
CLS_CONVERSATION_HEADER = 0x4F
CLS_PERSON = 0x55
CLS_MESSAGE_HEADER = 0xC9
CLS_MESSAGE_DATA = 0xCA
CLS_TO_RECIPIENT_COLL = 0xCC
CLS_CC_RECIPIENT_COLL = 0xCD
CLS_BCC_RECIPIENT_COLL = 0xCE
CLS_ATTACHMENT_HEADER = 0x16A

KNOWN_TAGS = {
    CLS_ACCOUNT: {0x19D0, 0x1A12},
    CLS_MAIL_ACCOUNT_DATA: {0x6CA},
    CLS_VIEW: {0x4D0, 0x4D8},
    CLS_CONVERSATION_HEADER: {0x430, 0x431},
    CLS_PERSON: {0x15E},
    CLS_MESSAGE_HEADER: {0x60F, 0x610},
    CLS_MESSAGE_DATA: {0x74E, 0x752, 0x762},
    CLS_ATTACHMENT_HEADER: {0x318, 0x31E},
}

# HxViewType well-known values observed on disk
VIEW_KIND_MAP = {
    0x61: "inbox",
    0x63: "archive",
    0x64: "drafts",
    0x65: "sentItems",
    0x67: "deletedItems",
    0x7A: "generic",
}

SPECIAL_KIND_KEYS = {
    "inbox": "inbox",
    "drafts": "drafts",
    "sentItems": "sentItems",
    "deletedItems": "deletedItems",
}

EMAIL_RE = re.compile(r"^[^\s@<>\"'\x00-\x1f\x7f]+@[^\s@<>\"'\x00-\x1f\x7f]+\.[^\s@<>\"'\x00-\x1f\x7f]+$")
UNSAFE_FOLDER_SEGMENT_RE = re.compile(r"[/\\\x00-\x1f\x7f]")
BARE_GUID_32_RE = re.compile(r"^\{?[0-9a-fA-F]{32}\}?$")
BARE_GUID_36_RE = re.compile(r"^\{?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}?$")
THREAD_SUBJ_PREFIX_RE = re.compile(r"^(?:(?:re|fw|fwd|回复|答复|转发)\s*[:：]\s*)+", re.IGNORECASE)

_LIBCOMPRESSION_DECODE = None
try:
    _libcomp = ctypes.CDLL("/usr/lib/libcompression.dylib")
    _decode_fn = _libcomp.compression_decode_buffer
    _decode_fn.argtypes = (
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_char_p,
        ctypes.c_size_t,
        ctypes.c_void_p,
        ctypes.c_int,
    )
    _decode_fn.restype = ctypes.c_size_t
    _LIBCOMPRESSION_DECODE = _decode_fn
except OSError:
    _LIBCOMPRESSION_DECODE = None


class PrototypeError(Exception):
    """Structured error mirroring Mail Assistant ExchangeError codes."""

    def __init__(self, code: str, reason: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.code = code
        self.reason = reason
        self.message = message
        self.details = dict(details or {})


def _u16(buf: bytes | memoryview, offset: int) -> int:
    return struct.unpack_from("<H", buf, offset)[0]


def _u32(buf: bytes | memoryview, offset: int) -> int:
    return struct.unpack_from("<I", buf, offset)[0]


def _u64(buf: bytes | memoryview, offset: int) -> int:
    return struct.unpack_from("<Q", buf, offset)[0]


def lz4_raw_decompress(src: bytes, expected_len: int) -> bytes | None:
    """Strict pure-Python raw LZ4 block decoder with exact length & input consumption checks."""
    if expected_len <= 0:
        return None
    out = bytearray()
    i = 0
    n = len(src)
    while i < n:
        token = src[i]
        i += 1
        lit_len = token >> 4
        if lit_len == 15:
            while True:
                if i >= n:
                    return None
                extra = src[i]
                i += 1
                lit_len += extra
                if extra != 255:
                    break
        if i + lit_len > n or len(out) + lit_len > expected_len:
            return None
        if lit_len:
            out.extend(src[i : i + lit_len])
            i += lit_len
        if i == n:
            break
        if i + 2 > n:
            return None
        dist = src[i] | (src[i + 1] << 8)
        i += 2
        if dist == 0 or dist > len(out):
            return None
        match_len = (token & 0x0F) + 4
        if (token & 0x0F) == 15:
            while True:
                if i >= n:
                    return None
                extra = src[i]
                i += 1
                match_len += extra
                if extra != 255:
                    break
        if len(out) + match_len > expected_len:
            return None
        # Byte-by-byte copy preserves overlapping run-length semantics.
        for _ in range(match_len):
            out.append(out[-dist])
    if len(out) != expected_len or i != n:
        return None
    return bytes(out)


def decompress_lz4_block(src: bytes, expected_len: int, *, use_native: bool = True) -> bytes | None:
    """Decompress raw LZ4 block via Apple libcompression (with strict pure-Python fallback)."""
    if expected_len <= 0 or expected_len > MAX_BLOCK:
        return None
    if use_native and _LIBCOMPRESSION_DECODE is not None:
        # Reserve 1 extra byte because libcompression returns dst_size on truncation.
        dst = ctypes.create_string_buffer(expected_len + 1)
        written = _LIBCOMPRESSION_DECODE(dst, expected_len + 1, src, len(src), None, 0x101)
        if written != expected_len:
            return None
        return dst.raw[:expected_len]
    return lz4_raw_decompress(src, expected_len)


def read_checkpoint_index(fd: int, size: int) -> tuple[dict[int, int] | None, dict[str, int]]:
    """Parse candidate checkpoint areas A and B without assuming which area is live."""
    counts = Counter()
    hdr = os.pread(fd, 128, 0)
    if len(hdr) != 128:
        return None, {}
    area_a_off = _u64(hdr, 0x58)
    entries_declared, overflow_declared = struct.unpack_from("<II", hdr, 0x68)
    area_b_off = _u64(hdr, 0x78)
    if (
        area_a_off < 128
        or area_b_off != area_a_off + INDEX_AREA_BYTES
        or area_b_off + INDEX_AREA_BYTES > size
    ):
        return None, {}
    area_a = os.pread(fd, INDEX_AREA_BYTES, area_a_off)
    area_b = os.pread(fd, INDEX_AREA_BYTES, area_b_off)
    if len(area_a) != INDEX_AREA_BYTES or len(area_b) != INDEX_AREA_BYTES:
        return None, {}

    positions: dict[int, int] = defaultdict(int)
    differing = 0
    for (left,), (right,) in zip(struct.iter_unpack("<Ix", area_a), struct.iter_unpack("<Ix", area_b)):
        if left != right:
            differing += 1
        if left:
            positions[left * 256] |= 1
        if right:
            positions[right * 256] |= 2

    counts["index_entries_declared"] = entries_declared
    counts["index_overflow_buckets_declared"] = overflow_declared
    counts["differing_slot_offsets"] = differing
    return positions, dict(counts)


def iter_blocks(fd: int, size: int, slots: dict[int, int] | None, counts: Counter):
    """Scan and CRC/LZ4-verify Nostromo blocks from an open snapshot descriptor."""
    for start in range(0, size, CHUNK_SIZE):
        buf = os.pread(fd, CHUNK_SIZE + len(BLOCK_MAGIC) - 1, start)
        pos = buf.find(BLOCK_MAGIC)
        while pos >= 0:
            offset = start + pos - 8
            pos = buf.find(BLOCK_MAGIC, pos + 1)
            if offset < 64:
                continue
            counts["candidates"] += 1
            hdr = os.pread(fd, 40, offset)
            if len(hdr) != 40 or hdr[8:16] != BLOCK_MAGIC:
                counts["short_or_changed"] += 1
                continue
            if zlib.crc32(hdr[4:32]) != _u32(hdr, 0):
                counts["bad_header_crc"] += 1
                continue
            kind, packed, length, constant = struct.unpack_from("<4I", hdr, 16)
            if kind == 16:
                # Type 16 is an auxiliary journal stream (not LZ4 message objects).
                counts["type_16_journal_blocks"] += 1
                continue
            if kind != 8 or constant != 4:
                counts["other_layout"] += 1
                continue
            if not (0 < length <= MAX_BLOCK and 0 < packed <= MAX_BLOCK):
                counts["size_rejected"] += 1
                continue
            src = os.pread(fd, packed, offset + 40)
            if len(src) != packed:
                counts["short_or_changed"] += 1
                continue
            if zlib.crc32(src, zlib.crc32(hdr[8:])) != _u32(hdr, 4):
                counts["bad_payload_crc"] += 1
                continue
            payload = decompress_lz4_block(src, length)
            if payload is None:
                counts["bad_decompression"] += 1
                continue
            counts["valid"] += 1
            direct_index = slots.get(offset, 0) if slots is not None else None
            if direct_index is not None:
                category = ("neither", "only_a", "only_b", "both")[direct_index]
                counts["direct_" + category] += 1
            yield offset, payload, direct_index


def iter_envelopes(payload: bytes):
    """Walk object framings sequentially and flag objects recovered after unknown gaps."""
    i = 0
    n = len(payload)
    prev_end = -1
    while i + 16 <= n:
        if payload[i + 4 : i + 6] != b"\x05\x00":
            i += 1
            continue
        outer_len = _u32(payload, i)
        tag, inner_len, zero, cls = struct.unpack_from("<HIHH", payload, i + 6)
        if zero != 0 or outer_len != inner_len or not (12 <= tag <= inner_len <= n - (i + 4)):
            i += 1
            continue
        is_clean_start = (
            i == 0
            or (prev_end == -1 and i == HEAD_SIZE)
            or (prev_end >= 0 and (i == prev_end or (i == prev_end + len(TRAILER) and payload[prev_end:i] == TRAILER)))
        )
        resynced = not is_clean_start
        yield cls, tag, memoryview(payload)[i + 4 : i + 4 + inner_len], i, resynced
        prev_end = i + 4 + inner_len
        i = prev_end


def read_utf16_slot(obj: bytes | memoryview, tag: int, slot_offset: int) -> tuple[str, bool]:
    """Safely decode an optional UTF-16LE string slot. Never reads offset 0 when length is 0."""
    if len(obj) < tag or slot_offset + 8 > tag or tag < 108:
        return "", False
    lead = _u32(obj, 104)
    base = tag + lead
    rel = _u32(obj, slot_offset)
    n = _u32(obj, slot_offset + 4) & 0x7FFFFFFF
    if n == 0:
        return "", True
    if n < 2 or n % 2 != 0:
        return "", False
    start = base + rel
    end = start + n
    if start < tag or end > len(obj):
        return "", False
    raw = bytes(obj[start:end])
    if raw[-2:] != b"\x00\x00":
        return "", False
    try:
        text = raw[:-2].decode("utf-16-le", errors="strict")
    except UnicodeDecodeError:
        return "", False
    if "\x00" in text:
        return "", False
    return text, True


def read_dotnet_ticks(obj: bytes | memoryview, offset: int) -> str | None:
    """Decode .NET UTC ticks (100ns since 0001-01-01) into ISO-8601 UTC string."""
    if offset + 8 > len(obj):
        return None
    v = _u64(obj, offset)
    if v == 0 or v == MAX_UNUSED_TICKS or v < TICKS_UNIX_EPOCH:
        return None
    unix_secs = (v - TICKS_UNIX_EPOCH) // 10_000_000
    dt = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=unix_secs)
    if dt.year < 1990 or dt.year > 2100:
        return None
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def normalize_folder_path(folder_path: str) -> str:
    if not isinstance(folder_path, str):
        return ""
    cleaned = folder_path.strip().replace("\\", "/")
    cleaned = re.sub(r"/+", "/", cleaned)
    return cleaned.strip("/")


def is_valid_folder_segment(raw_name: str) -> bool:
    if not isinstance(raw_name, str):
        return False
    if UNSAFE_FOLDER_SEGMENT_RE.search(raw_name):
        return False
    trimmed = raw_name.strip()
    if not trimmed or trimmed in {".", ".."}:
        return False
    return True


def is_folder_allowed(folder_path: str, access: dict | None) -> tuple[bool, str | None]:
    """Mirror src/security/permissions.js isFolderAllowed semantics."""
    if not isinstance(access, dict):
        return False, "missing_policy"
    if access.get("emergencyLock") is True:
        return False, "emergency_lock"
    norm_target = normalize_folder_path(folder_path)
    if not norm_target:
        return False, "empty_path"
    raw_folders = access.get("folders")
    configured = [normalize_folder_path(str(x)) for x in (raw_folders or [])]
    configured = [x for x in configured if x]
    mode = "whitelist" if access.get("mode") == "whitelist" else "blacklist"
    if mode == "whitelist":
        if norm_target in configured:
            return True, None
        return False, "not_in_whitelist"
    for denied in configured:
        if norm_target == denied or norm_target.startswith(f"{denied}/"):
            return False, "in_blacklist"
    return True, None


def is_valid_email(value: str) -> bool:
    return bool(isinstance(value, str) and EMAIL_RE.match(value.strip()))


def is_bare_guid(name: str) -> bool:
    clean = name.strip()
    return bool(BARE_GUID_32_RE.match(clean) or BARE_GUID_36_RE.match(clean))


def normalize_thread_subject(subject: str) -> str:
    return THREAD_SUBJ_PREFIX_RE.sub("", subject.strip()).strip().lower()


class _VisibleTextExtractor(HTMLParser):
    """Best-effort visible text extractor ignoring head/script/style/hidden markup."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]):
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        style = attr_map.get("style", "").lower().replace(" ", "")
        is_hidden = (
            t in {"head", "script", "style"}
            or "hidden" in attr_map
            or "display:none" in style
            or "visibility:hidden" in style
            or "mso-hide:all" in style
        )
        if self._skip_depth > 0 or is_hidden:
            self._skip_depth += 1
        elif t in {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4"}:
            self._parts.append("\n")

    def handle_endtag(self, tag: str):
        if self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str):
        if self._skip_depth == 0 and data:
            self._parts.append(data)

    def get_text(self) -> str:
        raw = html_lib.unescape("".join(self._parts))
        lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in raw.splitlines()]
        return "\n".join(ln for ln in lines if ln)


def html_to_text(raw_html: str) -> str:
    if not raw_html:
        return ""
    parser = _VisibleTextExtractor()
    parser.feed(raw_html)
    parser.close()
    return parser.get_text()


def _clean_rel_files_subpath(rel_path: str) -> str | None:
    if not isinstance(rel_path, str) or not rel_path.startswith("~/Files/"):
        return None
    sub = rel_path[len("~/Files/") :]
    if not sub or "\\" in sub or ":" in sub or "\x00" in sub:
        return None
    parts = sub.split("/")
    if any(not p or p in {".", ".."} for p in parts):
        return None
    return "/".join(parts)


def read_profile_efm_body(profile_root: str | None, rel_path: str, max_bytes: int = MAX_BODY_BYTES) -> tuple[str | None, str | None]:
    """Read an external EFMData gzipped HTML file safely under <profile_root>/Files/."""
    import gzip

    clean_sub = _clean_rel_files_subpath(rel_path)
    if clean_sub is None:
        return None, "invalid_efm_path"
    if not profile_root:
        return None, "missing_profile_root"

    files_base = os.path.realpath(os.path.join(profile_root, "Files"))
    if not os.path.isdir(files_base):
        return None, "efm_file_missing"

    candidate = os.path.join(files_base, *clean_sub.split("/"))
    if os.path.islink(candidate):
        return None, "invalid_efm_path"
    target_real = os.path.realpath(candidate)
    try:
        if os.path.commonpath([files_base, target_real]) != files_base:
            return None, "invalid_efm_path"
    except ValueError:
        return None, "invalid_efm_path"

    if not os.path.isfile(target_real):
        return None, "efm_file_missing"

    try:
        fd = os.open(target_real, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                return None, "invalid_efm_path"
            chunks = []
            total = 0
            while total <= max_bytes + 1:
                block = os.read(fd, 65536)
                if not block:
                    break
                chunks.append(block)
                total += len(block)
            raw = b"".join(chunks)
        finally:
            os.close(fd)
    except OSError:
        return None, "efm_unreadable"

    if len(raw) >= 2 and raw[:2] == b"\x1f\x8b":
        try:
            raw = gzip.decompress(raw)
        except OSError:
            return None, "efm_corrupt_gzip"
    if len(raw) > max_bytes:
        return None, "efm_too_large"
    try:
        return raw.decode("utf-8", errors="strict"), None
    except UnicodeDecodeError:
        return None, "efm_invalid_utf8"


@dataclass
class VersionedCopy:
    key: int
    cls: int
    tag: int
    stamp: int
    resynced: bool
    block_offset: int
    payload_pos: int
    direct_index: int | None
    data: dict
    conflict_signature: tuple


def _select_winner(copies: list[VersionedCopy]) -> tuple[VersionedCopy | None, bool]:
    """Select the newest clean copy by (+112) storageSequenceNumber; fail closed on tied conflicts."""
    if not copies:
        return None, False
    clean = [c for c in copies if not c.resynced]
    pool = clean if clean else copies
    max_stamp = max(c.stamp for c in pool)
    top = [c for c in pool if c.stamp == max_stamp]
    sigs = {c.conflict_signature for c in top}
    if len(sigs) > 1:
        return None, True
    # Identical conflict_signature: deterministically prefer later block/payload position.
    winner = max(top, key=lambda c: (c.block_offset, c.payload_pos))
    return winner, False


def _decode_account(tag: int, obj: bytes | memoryview, bad_strings: Counter) -> dict:
    """Decode HxAccount (0x49) for 0x19D0 and 0x1A12 layouts via dual-copy SMTP confirmation."""
    if tag == 0x19D0:
        a1, ok1 = read_utf16_slot(obj, tag, 5532)
        a2, ok2 = read_utf16_slot(obj, tag, 5556)
        if not ok1:
            bad_strings["account"] += 1
        if not ok2:
            bad_strings["account"] += 1
        a1, a2 = a1.strip(), a2.strip()
        if ok1 and ok2 and a1 and is_valid_email(a1) and a1.lower() == a2.lower():
            return {"email": a1.lower(), "smtp_unverified": False}
        return {"email": "", "smtp_unverified": True}

    if tag == 0x1A12:
        lead = _u32(obj, 104)
        base = tag + lead
        candidates = set()
        scan_start = max(128, 5400)
        scan_end = tag - 32
        for off in range(scan_start, scan_end + 1, 4):
            rel1 = _u32(obj, off)
            len1 = _u32(obj, off + 4) & 0x7FFFFFFF
            rel2 = _u32(obj, off + 24)
            len2 = _u32(obj, off + 28) & 0x7FFFFFFF
            if len1 == 0 or len2 == 0 or len1 != len2 or rel1 == rel2:
                continue
            if base + rel1 + len1 > len(obj) or base + rel2 + len2 > len(obj):
                continue
            s1, ok1 = read_utf16_slot(obj, tag, off)
            s2, ok2 = read_utf16_slot(obj, tag, off + 24)
            if ok1 and ok2:
                s1, s2 = s1.strip(), s2.strip()
                if s1 and is_valid_email(s1) and s1.lower() == s2.lower():
                    candidates.add(s1.lower())
        if len(candidates) == 1:
            return {"email": next(iter(candidates)), "smtp_unverified": False}
        return {"email": "", "smtp_unverified": True}

    return {"email": "", "smtp_unverified": True}


def _read_object_guid(obj: bytes | memoryview, offset: int = 12) -> str | None:
    if offset + 16 > len(obj):
        return None
    raw = bytes(obj[offset : offset + 16])
    return raw.hex() if any(raw) else None


def _read_ref_guid(obj: bytes | memoryview, offset: int, expected_type: int) -> str | None:
    # Cola reference property: u16 version, u16 target type, 16-byte target GUID.
    if offset + 20 > len(obj):
        return None
    if _u16(obj, offset + 2) != expected_type:
        return None
    raw = bytes(obj[offset + 4 : offset + 20])
    return raw.hex() if any(raw) else None


def _decode_mail_account_data(tag: int, obj: bytes | memoryview) -> dict:
    account_key = _u32(obj, 88) if tag == 0x6CA and len(obj) >= 92 else 0
    root_view_guid = _read_ref_guid(obj, 0x560, CLS_VIEW) if tag == 0x6CA else None
    return {
        "account_key": account_key,
        "guid": _read_object_guid(obj),
        "root_view_guid": root_view_guid,
    }


def _decode_view(tag: int, obj: bytes | memoryview, bad_strings: Counter) -> dict:
    shift = 8 if tag == 0x4D8 else 0
    parent_key = _u32(obj, 32)
    # HxObject.parentId (above) is the storage owner on real caches; hierarchy lives in
    # HxView.parentView (Cola reference at 0x320 / 0x318 for older 0x4D0 layout).
    parent_view_guid = _read_ref_guid(obj, 0x318 + shift, CLS_VIEW)
    name, ok = read_utf16_slot(obj, tag, 1088 + shift)
    if not ok:
        bad_strings["view"] += 1
    raw_kind = _u32(obj, 1160 + shift) if len(obj) >= 1164 + shift else 0
    kind_label = VIEW_KIND_MAP.get(raw_kind, f"unknown:0x{raw_kind:x}")
    return {
        "guid": _read_object_guid(obj),
        "parent_key": parent_key,
        "parent_view_guid": parent_view_guid,
        "name": name,
        "name_valid": ok,
        "raw_kind": raw_kind,
        "kind_label": kind_label,
    }


def _decode_conversation_header(tag: int, obj: bytes | memoryview, bad_strings: Counter) -> dict:
    latest_message_key = _u32(obj, 292)
    f1 = _u32(obj, 532)
    f2 = _u32(obj, 552)
    view_key = f1 if (f1 > 0 and f1 == f2) else 0
    received_time = read_dotnet_ticks(obj, 224)
    read_val = _u32(obj, 740)
    is_read = True if read_val == 0 else (False if read_val == 1 else None)
    imp_val = _u32(obj, 752)
    importance = {0: "low", 1: "normal", 2: "high"}.get(imp_val, "normal")
    sender_name, ok_sn = read_utf16_slot(obj, tag, 884)
    subject, ok_subj = read_utf16_slot(obj, tag, 900)
    preview, ok_prev = read_utf16_slot(obj, tag, 920)
    sender_address, ok_sa = read_utf16_slot(obj, tag, 940)
    for ok in (ok_sn, ok_subj, ok_prev, ok_sa):
        if not ok:
            bad_strings["conversation_header"] += 1
    flag_state = "unknown"
    if tag == 0x430 and len(obj) > 1033:
        flag_state = {0: "none", 1: "complete", 2: "flagged"}.get(obj[1033], "unknown")
    return {
        "latest_message_key": latest_message_key,
        "view_key": view_key,
        "received_time": received_time,
        "is_read": is_read,
        "importance": importance,
        "sender_name": sender_name,
        "subject": subject,
        "preview": preview,
        "sender_address": sender_address,
        "flag_state": flag_state,
    }


def _decode_message_header(tag: int, obj: bytes | memoryview, bad_strings: Counter) -> dict:
    received_time = read_dotnet_ticks(obj, 288)
    sent_time = read_dotnet_ticks(obj, 728)
    view_key = 0
    view_ref_unverified = True
    if tag == 0x60F and len(obj) >= 916:
        raw_v = _u64(obj, 908)
        if raw_v != 0 and (raw_v >> 32) == 0:
            view_key = raw_v & 0xFFFFFFFF
            view_ref_unverified = False
    in_reply_to, ok_irt = read_utf16_slot(obj, tag, 1212)
    message_id, ok_mid = read_utf16_slot(obj, tag, 1228)
    item_class, ok_cls = read_utf16_slot(obj, tag, 1236)
    for ok in (ok_irt, ok_mid, ok_cls):
        if not ok:
            bad_strings["message_header"] += 1
    return {
        "view_key": view_key,
        "view_ref_unverified": view_ref_unverified,
        "received_time": received_time,
        "sent_time": sent_time,
        "in_reply_to": in_reply_to.strip(),
        "internet_message_id": message_id.strip(),
        "item_class": item_class.strip(),
    }


def _decode_message_data(tag: int, obj: bytes | memoryview) -> dict:
    if len(obj) < tag:
        return {"body_kind": "preview_only", "inline_html": None, "efm_path": None}
    lead = _u32(obj, 104)
    base = tag + lead
    best_html: tuple[bool, int, str] | None = None
    best_efm: tuple[bool, int, str] | None = None

    for off in range(0, tag - 7, 4):
        rel = _u32(obj, off)
        raw_len = _u32(obj, off + 4)
        n = raw_len & 0x7FFFFFFF
        if n == 0 or base + rel + n > len(obj):
            continue
        flagged = bool(raw_len & 0x80000000)
        raw_bytes = bytes(obj[base + rel : base + rel + n])

        stripped = raw_bytes.lstrip(b" \t\r\n")
        if stripped.startswith(b"\xef\xbb\xbf"):
            stripped = stripped[3:].lstrip(b" \t\r\n")
        if stripped.startswith(b"<"):
            trimmed = raw_bytes.rstrip(b"\x00")
            try:
                html_str = trimmed.decode("utf-8", errors="strict")
                cand = (flagged, n, html_str)
                if best_html is None or cand[:2] > best_html[:2]:
                    best_html = cand
                continue
            except UnicodeDecodeError:
                pass

        if n >= 18 and n % 2 == 0 and raw_bytes[-2:] == b"\x00\x00":
            try:
                path_str = raw_bytes[:-2].decode("utf-16-le", errors="strict")
                if "\x00" not in path_str and path_str.startswith("~/Files/"):
                    cand = (flagged, n, path_str)
                    if best_efm is None or cand[:2] > best_efm[:2]:
                        best_efm = cand
            except UnicodeDecodeError:
                pass

    if best_html is not None:
        return {"body_kind": "inline_html", "inline_html": best_html[2], "efm_path": None}
    if best_efm is not None:
        return {"body_kind": "external_efm", "inline_html": None, "efm_path": best_efm[2]}
    return {"body_kind": "preview_only", "inline_html": None, "efm_path": None}


def _decode_person(tag: int, obj: bytes | memoryview, bad_strings: Counter) -> dict:
    parent_key = _u32(obj, 32)
    name, ok_n = read_utf16_slot(obj, tag, 292)
    address, ok_a = read_utf16_slot(obj, tag, 300)
    if not ok_n or not ok_a:
        bad_strings["person"] += 1
    kind_raw = _u32(obj, 316) if len(obj) >= 320 else 0
    return {
        "parent_message_key": parent_key,
        "name": name.strip(),
        "address": address.strip(),
        "kind_raw": kind_raw,
    }


def _decode_attachment(tag: int, obj: bytes | memoryview, bad_strings: Counter) -> dict:
    message_key = _u32(obj, 380) if len(obj) >= 384 else 0
    if tag == 0x318:
        size = _u32(obj, 568)
        name, ok_n = read_utf16_slot(obj, tag, 608)
        download_status = _u32(obj, 624)
        path, ok_p = read_utf16_slot(obj, tag, 648)
        if not ok_n or not ok_p:
            bad_strings["attachment"] += 1
        return {
            "message_key": message_key,
            "size": size,
            "name": name.strip(),
            "download_status": download_status,
            "downloaded": download_status == 2,
            "path": path.strip(),
            "is_inline": is_bare_guid(name) if name.strip() else False,
            "partial_layout": False,
        }
    return {
        "message_key": message_key,
        "size": 0,
        "name": "",
        "download_status": 5,
        "downloaded": False,
        "path": "",
        "is_inline": False,
        "partial_layout": True,
    }


@dataclass
class ValidatedFolderTree:
    account_key: int
    account_email: str
    root_key: int
    safe_by_key: dict[int, dict] = field(default_factory=dict)
    unsafe_by_key: dict[int, dict] = field(default_factory=dict)
    virtual_view_keys: set[int] = field(default_factory=set)
    other_account_view_keys: set[int] = field(default_factory=set)
    special_folders: dict[str, int | None] = field(default_factory=dict)


class NostromoReader:
    """Low-level verified snapshot reader for HxStore.hxd."""

    @staticmethod
    def open_verified_snapshot(path: str) -> dict:
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except OSError as exc:
            return {"status": "read_error", "errno": exc.errno}

        try:
            before = os.fstat(fd)
            if not stat.S_ISREG(before.st_mode):
                return {"status": "not_regular"}
            hdr = os.pread(fd, 64, 0)
            if len(hdr) < 64 or hdr[:8] != b"Nostromo":
                return {"status": "invalid_header"}
            if hdr[8] != ord("i") or _u64(hdr, 56) != 4096:
                return {"status": "unsupported_layout"}

            block_counts = Counter()
            slots, index_info = read_checkpoint_index(fd, before.st_size)
            decoded_blocks = list(iter_blocks(fd, before.st_size, slots, block_counts))

            after = os.fstat(fd)
            current = os.stat(path, follow_symlinks=False)

            def _sig(s):
                return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)

            if _sig(before) != _sig(after) or _sig(before) != _sig(current):
                return {"status": "changed_during_read"}

            return {
                "status": "ok" if block_counts["valid"] > 0 else "no_verified_blocks",
                "file_size_bytes": before.st_size,
                "blocks": dict(block_counts),
                "index": index_info if slots is not None else None,
                "decoded_blocks": decoded_blocks,
            }
        except OSError as exc:
            return {"status": "read_error", "errno": exc.errno}
        finally:
            os.close(fd)


class HxStoreReadOnlyPrototype:
    """Read-only prototype evaluating Mac New Outlook cache parsing and ACL isolation."""

    def __init__(
        self,
        store_path: str,
        *,
        profile_root: str | None = None,
        strict_historical_acl: bool = True,
    ):
        self.store_path = store_path
        self.profile_root = profile_root if profile_root is not None else os.path.dirname(os.path.abspath(store_path))
        self.strict_historical_acl = strict_historical_acl
        self.snapshot = NostromoReader.open_verified_snapshot(store_path)
        self.status = self.snapshot["status"]

        self.tags_seen: dict[int, set[str]] = defaultdict(set)
        self.unknown_relevant_layouts = Counter()
        self.bad_strings = Counter()
        self.resynced_kept = 0
        self.resynced_skipped = 0
        self.ambiguous_revision_conflicts: dict[tuple[int, int], bool] = {}

        self._copies: dict[tuple[int, int], list[VersionedCopy]] = defaultdict(list)
        self._recipients_by_msg: dict[int, dict[str, list[dict]]] = defaultdict(lambda: {"to": [], "cc": [], "bcc": []})
        self._attachments_by_msg: dict[int, list[dict]] = defaultdict(list)

        self.accounts: dict[int, dict] = {}
        self.roots: dict[int, dict] = {}
        self.views: dict[int, dict] = {}
        self.conv_headers: dict[int, dict] = {}
        self.messages: dict[int, dict] = {}
        self.message_data: dict[int, dict] = {}
        self.historical_message_views: dict[int, set[int]] = defaultdict(set)
        self.unverified_message_view_copies: set[int] = set()
        self.message_conv_headers: dict[int, list[dict]] = defaultdict(list)
        self.virtual_view_keys: set[int] = set()
        self._view_guid_to_key: dict[str, int] = {}
        self._root_view_to_root: dict[int, int] = {}
        self._use_parent_view = False

        if self.status == "ok":
            self._parse_all_objects()

    def _parse_all_objects(self):
        # Track recipient collections belonging to each message by collection key/parent
        recipient_copies: dict[tuple[int, int, int], list[VersionedCopy]] = defaultdict(list)
        attachment_copies: dict[int, list[VersionedCopy]] = defaultdict(list)

        for block_off, payload, direct_index in self.snapshot["decoded_blocks"]:
            for cls, tag, obj, pos, resynced in iter_envelopes(payload):
                if cls not in KNOWN_TAGS:
                    continue
                self.tags_seen[cls].add(f"0x{tag:x}")
                if tag not in KNOWN_TAGS[cls]:
                    self.unknown_relevant_layouts[cls] += 1
                    if resynced:
                        self.resynced_skipped += 1
                    continue
                if len(obj) < 44:
                    if resynced:
                        self.resynced_skipped += 1
                    continue
                key = _u32(obj, 20)
                if key == 0 or key != _u32(obj, 40):
                    if resynced:
                        self.resynced_skipped += 1
                    continue
                stamp = _u64(obj, 112) if len(obj) >= 120 else 0

                if resynced:
                    self.resynced_kept += 1

                if cls == CLS_ACCOUNT:
                    decoded = _decode_account(tag, obj, self.bad_strings)
                    sig = (decoded["email"], decoded["smtp_unverified"])
                    self._copies[(cls, key)].append(
                        VersionedCopy(key, cls, tag, stamp, resynced, block_off, pos, direct_index, decoded, sig)
                    )
                elif cls == CLS_MAIL_ACCOUNT_DATA:
                    decoded = _decode_mail_account_data(tag, obj)
                    sig = (decoded["account_key"], decoded["root_view_guid"])
                    self._copies[(cls, key)].append(
                        VersionedCopy(key, cls, tag, stamp, resynced, block_off, pos, direct_index, decoded, sig)
                    )
                elif cls == CLS_VIEW:
                    decoded = _decode_view(tag, obj, self.bad_strings)
                    sig = (
                        decoded["guid"],
                        decoded["parent_view_guid"],
                        decoded["parent_key"],
                        decoded["name"],
                        decoded["raw_kind"],
                    )
                    self._copies[(cls, key)].append(
                        VersionedCopy(key, cls, tag, stamp, resynced, block_off, pos, direct_index, decoded, sig)
                    )
                elif cls == CLS_CONVERSATION_HEADER:
                    decoded = _decode_conversation_header(tag, obj, self.bad_strings)
                    sig = (decoded["view_key"], decoded["latest_message_key"])
                    self._copies[(cls, key)].append(
                        VersionedCopy(key, cls, tag, stamp, resynced, block_off, pos, direct_index, decoded, sig)
                    )
                elif cls == CLS_MESSAGE_HEADER:
                    decoded = _decode_message_header(tag, obj, self.bad_strings)
                    if decoded["view_key"] > 0:
                        self.historical_message_views[key].add(decoded["view_key"])
                    elif decoded["view_ref_unverified"]:
                        self.unverified_message_view_copies.add(key)
                    sig = (decoded["view_key"], decoded["view_ref_unverified"])
                    self._copies[(cls, key)].append(
                        VersionedCopy(key, cls, tag, stamp, resynced, block_off, pos, direct_index, decoded, sig)
                    )
                elif cls == CLS_MESSAGE_DATA:
                    decoded = _decode_message_data(tag, obj)
                    sig = (decoded["body_kind"], decoded["efm_path"] or "")
                    self._copies[(cls, key)].append(
                        VersionedCopy(key, cls, tag, stamp, resynced, block_off, pos, direct_index, decoded, sig)
                    )
                elif cls == CLS_PERSON:
                    decoded = _decode_person(tag, obj, self.bad_strings)
                    sig = (decoded["parent_message_key"], decoded["address"], decoded["name"], decoded["kind_raw"])
                    recipient_copies[(key, decoded["parent_message_key"], decoded["kind_raw"])].append(
                        VersionedCopy(key, cls, tag, stamp, resynced, block_off, pos, direct_index, decoded, sig)
                    )
                elif cls == CLS_ATTACHMENT_HEADER:
                    decoded = _decode_attachment(tag, obj, self.bad_strings)
                    sig = (decoded["message_key"], decoded["name"], decoded["size"], decoded["download_status"])
                    attachment_copies[key].append(
                        VersionedCopy(key, cls, tag, stamp, resynced, block_off, pos, direct_index, decoded, sig)
                    )

        # Resolve winning revisions per (cls, key).
        for (cls, key), copy_list in self._copies.items():
            winner, conflict = _select_winner(copy_list)
            if conflict:
                self.ambiguous_revision_conflicts[(cls, key)] = True
                continue
            assert winner is not None
            data = dict(winner.data)
            data["key"] = key
            data["tag"] = winner.tag
            data["stamp"] = winner.stamp
            data["resynced"] = winner.resynced
            if cls == CLS_ACCOUNT:
                self.accounts[key] = data
            elif cls == CLS_MAIL_ACCOUNT_DATA:
                self.roots[key] = data
            elif cls == CLS_VIEW:
                self.views[key] = data
            elif cls == CLS_CONVERSATION_HEADER:
                self.conv_headers[key] = data
                if data["latest_message_key"]:
                    self.message_conv_headers[data["latest_message_key"]].append(data)
            elif cls == CLS_MESSAGE_HEADER:
                self.messages[key] = data
            elif cls == CLS_MESSAGE_DATA:
                self.message_data[key] = data

        for (_, msg_key, _), copies in recipient_copies.items():
            winner, conflict = _select_winner(copies)
            if winner and not conflict and msg_key:
                d = winner.data
                bucket = {1: "to", 2: "to", 3: "cc", 4: "bcc"}.get(d["kind_raw"], "to")
                formatted = f"{d['name']} <{d['address']}>" if (d["name"] and d["address"]) else (d["address"] or d["name"])
                if formatted:
                    self._recipients_by_msg[msg_key][bucket].append({"name": d["name"], "address": d["address"], "display": formatted})

        for att_key, copies in attachment_copies.items():
            winner, conflict = _select_winner(copies)
            if winner and not conflict and winner.data["message_key"]:
                att = dict(winner.data)
                att["key"] = att_key
                self._attachments_by_msg[att["message_key"]].append(att)

        self._resolve_view_refs()
        self._detect_virtual_views()

    def _resolve_view_refs(self):
        self._view_guid_to_key = {
            data["guid"]: key for key, data in self.views.items() if data.get("guid")
        }
        self._root_view_to_root = {}
        for root_key, root in self.roots.items():
            guid = root.get("root_view_guid")
            view_key = self._view_guid_to_key.get(guid) if guid else None
            if view_key is not None:
                self._root_view_to_root[view_key] = root_key
        self._use_parent_view = bool(
            self._root_view_to_root
            or any(v.get("parent_view_key") or v.get("parent_view_guid") for v in self.views.values())
        )
        for data in self.views.values():
            guid = data.get("parent_view_guid")
            data["parent_view_key"] = self._view_guid_to_key.get(guid, 0) if guid else 0

    def _view_parent_ref(self, view_key: int) -> int:
        """Resolved direct parent (view key, root key, or 0 when ParentView is unresolved)."""
        data = self.views[view_key]
        if not self._use_parent_view:
            return data["parent_key"]
        if data.get("parent_view_guid"):
            return data.get("parent_view_key", 0)
        if view_key in self._root_view_to_root:
            return self._root_view_to_root[view_key]
        return data["parent_key"]

    def _detect_virtual_views(self):
        """Identify virtual 0x7a views (e.g. To Me) whose 0x4F headers point to messages stored elsewhere.

        Real user folders also use kind 0x7a, so a folder is only treated as virtual when every
        referenced message has a known physical view elsewhere (no matching message and no child
        folders). This keeps real folders that merely contain stale headers for moved messages.
        """
        parent_views = set()
        if self._use_parent_view:
            for view_key, v in self.views.items():
                ref = v.get("parent_view_key") or 0
                if ref in self.views:
                    parent_views.add(ref)
        else:
            parent_views = {
                v["parent_key"] for v in self.views.values()
                if v.get("parent_key") in self.views
            }
        matching_views = set()
        mismatching_views = set()
        for conv in self.conv_headers.values():
            vk = conv["view_key"]
            mk = conv["latest_message_key"]
            if not vk or not mk:
                continue
            view = self.views.get(vk)
            msg = self.messages.get(mk)
            if not view or not msg:
                continue
            if view["raw_kind"] != 0x7A:
                continue
            msg_vk = msg["view_key"]
            if msg_vk <= 0:
                continue
            if msg_vk == vk:
                matching_views.add(vk)
            elif msg_vk in self.views:
                mismatching_views.add(vk)
        for vk in mismatching_views:
            if vk in matching_views or vk in parent_views:
                continue
            self.virtual_view_keys.add(vk)

    def _resolve_root_for_view(self, view_key: int) -> tuple[int | None, str | None]:
        """Trace ParentView (or legacy parent_key) chain to an owning HxMailAccountData root."""
        seen = set()
        cur = view_key
        while True:
            if self._use_parent_view and cur in self._root_view_to_root:
                root_key = self._root_view_to_root[cur]
                if (CLS_MAIL_ACCOUNT_DATA, root_key) in self.ambiguous_revision_conflicts:
                    return None, "ambiguous_revision_conflict"
                return root_key, None
            if cur in seen:
                return None, "cycle"
            if (CLS_VIEW, cur) in self.ambiguous_revision_conflicts:
                return None, "ambiguous_revision_conflict"
            if cur not in self.views:
                if cur in self.roots:
                    if (CLS_MAIL_ACCOUNT_DATA, cur) in self.ambiguous_revision_conflicts:
                        return None, "ambiguous_revision_conflict"
                    return cur, None
                return None, "unknown_parent"
            seen.add(cur)
            if self._use_parent_view:
                if self.views[cur].get("parent_view_guid") and not self.views[cur].get("parent_view_key"):
                    return None, "unknown_parent"
                cur = self._view_parent_ref(cur)
                if cur == 0:
                    return None, "unknown_parent"
            else:
                cur = self.views[cur]["parent_key"]

    def build_account_folder_tree(self, target_email: str, access: dict | None = None) -> ValidatedFolderTree:
        if isinstance(access, dict) and access.get("emergencyLock") is True:
            raise PrototypeError("PERM_001", "emergency_lock", "邮箱访问已处于紧急锁定状态，Agent 无权访问本地 Outlook 邮箱")

        if self.status != "ok":
            raise PrototypeError("NET_001", self.status, f"无法读取有效的本地 Outlook 缓存（状态：{self.status}）")

        clean_email = (target_email or "").strip().lower()
        if not clean_email:
            raise PrototypeError("AUTH_001", "missing_local_email", "未配置本地 Outlook 绑定的 Exchange 邮箱地址")
        if not is_valid_email(clean_email):
            raise PrototypeError("AUTH_001", "invalid_local_email", "本地 Outlook 绑定的 Exchange 邮箱地址格式无效")

        # Fail closed if any 0x49 account object has revision conflicts.
        for (cls, _), _ in self.ambiguous_revision_conflicts.items():
            if cls == CLS_ACCOUNT:
                raise PrototypeError("PERM_001", "ambiguous_revision_conflict", "账号对象存在未决版本冲突，已拒绝访问")

        matched_accounts = [
            acc for acc in self.accounts.values()
            if not acc["smtp_unverified"] and acc["email"] == clean_email
        ]
        if not matched_accounts:
            has_unverified = any(acc["smtp_unverified"] for acc in self.accounts.values())
            reason = "account_smtp_unverified" if has_unverified else "account_not_found"
            raise PrototypeError("AUTH_001", reason, "未能在 HxStore 中权威验证目标邮箱对应的账号身份")
        if len(matched_accounts) > 1:
            raise PrototypeError("AUTH_001", "account_ambiguous", "HxStore 中存在多个相同邮箱地址的账号对象，无法安全绑定")

        account_key = matched_accounts[0]["key"]

        # Fail closed if target account owns multiple 0x4A roots (e.g., folder-tree rebuild coexistence).
        if any(cls == CLS_MAIL_ACCOUNT_DATA for (cls, _) in self.ambiguous_revision_conflicts):
            raise PrototypeError("PERM_001", "ambiguous_account_root", "目录根对象存在版本冲突，已拒绝访问")

        account_roots = [r for r in self.roots.values() if r["account_key"] == account_key]
        if not account_roots:
            raise PrototypeError("AUTH_001", "account_root_not_found", "未找到目标账号对应的邮箱目录根")
        if len(account_roots) > 1:
            raise PrototypeError(
                "PERM_001",
                "ambiguous_account_root",
                "检测到同一账号存在多套目录根（可能正在重建目录树），已拒绝访问",
            )
        bound_root_key = account_roots[0]["key"]

        tree = ValidatedFolderTree(
            account_key=account_key,
            account_email=clean_email,
            root_key=bound_root_key,
            virtual_view_keys=set(self.virtual_view_keys),
        )

        # Resolve physical views belonging to the bound root vs other accounts / unsafe views.
        candidate_paths: dict[int, str] = {}
        parent_map: dict[int, int] = {}

        # First mark conflict views that couldn't finish resolving into self.views.
        for (cls, vk) in self.ambiguous_revision_conflicts:
            if cls == CLS_VIEW:
                tree.unsafe_by_key[vk] = {"key": vk, "reason": "ambiguous_revision_conflict"}

        for vk, v in self.views.items():
            if vk in self.virtual_view_keys:
                continue
            if self._use_parent_view and vk in self._root_view_to_root:
                # RootView is the mailbox container, not a user folder (matches EWS MsgFolderRoot).
                continue
            root_key, err_reason = self._resolve_root_for_view(vk)
            if err_reason:
                tree.unsafe_by_key[vk] = {"key": vk, "reason": err_reason}
                continue
            if root_key != bound_root_key:
                tree.other_account_view_keys.add(vk)
                tree.unsafe_by_key[vk] = {"key": vk, "reason": "cross_account"}
                continue

            direct_parent = self._view_parent_ref(vk)
            if self._use_parent_view and direct_parent in self._root_view_to_root:
                direct_parent = self._root_view_to_root[direct_parent]
            if self._use_parent_view and (
                direct_parent == 0
                or (self.views.get(direct_parent, {}).get("parent_view_guid")
                    and not self.views.get(direct_parent, {}).get("parent_view_key")
                    and direct_parent not in self._root_view_to_root)
            ):
                tree.unsafe_by_key[vk] = {"key": vk, "reason": "unknown_parent"}
                continue
            parent_map[vk] = direct_parent

            # Walk segments up to the account root / RootView container.
            segments: list[str] = []
            cur = vk
            unsafe_reason = None
            visited = set()
            while cur != bound_root_key:
                if self._use_parent_view and cur in self._root_view_to_root:
                    if self._root_view_to_root[cur] != bound_root_key:
                        unsafe_reason = "cross_account"
                    break
                if cur in visited or cur not in self.views:
                    unsafe_reason = "cycle" if cur in visited else "unknown_parent"
                    break
                visited.add(cur)
                node = self.views[cur]
                if not node["name_valid"] or not is_valid_folder_segment(node["name"]):
                    unsafe_reason = "separator_ambiguity"
                    break
                segments.append(node["name"].strip())
                cur = self._view_parent_ref(cur)
            if unsafe_reason:
                tree.unsafe_by_key[vk] = {"key": vk, "reason": unsafe_reason}
                continue

            full_path = normalize_folder_path("/".join(reversed(segments)))
            if not full_path:
                tree.unsafe_by_key[vk] = {"key": vk, "reason": "separator_ambiguity"}
                continue
            candidate_paths[vk] = full_path

        # Duplicate path detection (case-insensitive) + propagate to descendants.
        by_lower: dict[str, list[int]] = defaultdict(list)
        for vk, path in candidate_paths.items():
            by_lower[path.lower()].append(vk)
        dup_ids = {vk for ids in by_lower.values() if len(ids) > 1 for vk in ids}
        if dup_ids:
            for vk in list(candidate_paths.keys()):
                cur = vk
                seen = set()
                while cur in parent_map and cur not in seen:
                    if cur in dup_ids:
                        tree.unsafe_by_key[vk] = {"key": vk, "reason": "duplicate_path"}
                        candidate_paths.pop(vk, None)
                        break
                    seen.add(cur)
                    cur = parent_map[cur]

        for vk, path in candidate_paths.items():
            v = self.views[vk]
            allowed, deny_reason = is_folder_allowed(path, access) if access is not None else (True, None)
            node = {
                "id": f"ol:f:v1:{account_key}:{vk}",
                "key": vk,
                "parent_key": parent_map.get(vk, v["parent_key"]),
                "name": v["name"].strip(),
                "path": path,
                "kind": v["kind_label"],
                "is_root_child": parent_map.get(vk, v["parent_key"]) == bound_root_key,
                "allowed": allowed,
                "deny_reason": deny_reason,
            }
            tree.safe_by_key[vk] = node
            if v["kind_label"] in SPECIAL_KIND_KEYS and node["is_root_child"]:
                tree.special_folders[SPECIAL_KIND_KEYS[v["kind_label"]]] = vk

        return tree

    def _resolve_live_view_key(self, msg: dict, tree: ValidatedFolderTree) -> tuple[int | None, str | None]:
        """Determine the live physical folder key for a HxMessageHeader (0xC9)."""
        mk = msg["key"]
        if (CLS_MESSAGE_HEADER, mk) in self.ambiguous_revision_conflicts:
            return None, "ambiguous_revision_conflict"
        if msg["view_key"] > 0:
            return msg["view_key"], None
        # Fallback for 0x610 layout (no +908 field): require unique non-virtual 0x4F corroboration.
        phys_views = {
            c["view_key"]
            for c in self.message_conv_headers.get(mk, [])
            if c["view_key"] > 0 and c["view_key"] not in tree.virtual_view_keys
        }
        if len(phys_views) == 1:
            return next(iter(phys_views)), None
        return None, "unknown_folder"

    def _check_message_acl(
        self,
        mk: int,
        tree: ValidatedFolderTree,
        access: dict | None,
    ) -> tuple[dict | None, str | None]:
        """Return (safe_folder_node, error_reason). Returns error_reason on any unsafe/denied/historical leak."""
        if isinstance(access, dict) and access.get("emergencyLock") is True:
            return None, "emergency_lock"
        if mk not in self.messages:
            if (CLS_MESSAGE_HEADER, mk) in self.ambiguous_revision_conflicts:
                return None, "ambiguous_revision_conflict"
            return None, "item_not_found"

        msg = self.messages[mk]
        live_vk, err = self._resolve_live_view_key(msg, tree)
        if err:
            return None, err

        if live_vk in tree.unsafe_by_key:
            return None, tree.unsafe_by_key[live_vk]["reason"]
        safe_folder = tree.safe_by_key.get(live_vk)
        if not safe_folder:
            return None, "unknown_folder"
        if access is not None and not safe_folder["allowed"]:
            return None, safe_folder["deny_reason"] or "folder_denied"

        if self.strict_historical_acl:
            if mk in self.unverified_message_view_copies:
                return None, "historical_location_conflict"
            hist_views = set(self.historical_message_views.get(mk, set()))
            for conv in self.message_conv_headers.get(mk, []):
                vk = conv["view_key"]
                if vk > 0 and vk not in tree.virtual_view_keys:
                    hist_views.add(vk)
            for h_vk in hist_views:
                if h_vk in tree.unsafe_by_key:
                    return None, "historical_location_conflict"
                h_folder = tree.safe_by_key.get(h_vk)
                if not h_folder:
                    return None, "historical_location_conflict"
                if access is not None and not h_folder["allowed"]:
                    return None, "historical_location_conflict"

        return safe_folder, None

    def _build_message_record(self, mk: int, folder_node: dict, tree: ValidatedFolderTree, *, load_efm: bool = False) -> dict:
        msg = self.messages[mk]
        md = self.message_data.get(mk, {"body_kind": "preview_only", "inline_html": None, "efm_path": None})
        convs = [c for c in self.message_conv_headers.get(mk, []) if c["view_key"] == folder_node["key"]]
        if not convs:
            convs = self.message_conv_headers.get(mk, [])
        conv = max(convs, key=lambda c: c["stamp"]) if convs else None

        body_html = md["inline_html"]
        body_kind = md["body_kind"]
        efm_error = None
        if body_kind == "external_efm" and load_efm and md["efm_path"]:
            body_html, efm_error = read_profile_efm_body(self.profile_root, md["efm_path"])

        preview = conv["preview"] if conv else ""
        body_text = html_to_text(body_html) if body_html else preview
        recips = self._recipients_by_msg.get(mk, {"to": [], "cc": [], "bcc": []})
        atts = self._attachments_by_msg.get(mk, [])
        has_real_atts = any(not a["is_inline"] for a in atts)

        return {
            "id": f"ol:m:v1:{tree.account_key}:{folder_node['key']}:{mk}",
            "detail_key": mk,
            "folder": folder_node["path"],
            "folder_id": folder_node["id"],
            "internet_message_id": msg["internet_message_id"],
            "in_reply_to": msg["in_reply_to"],
            "item_class": msg["item_class"],
            "subject": conv["subject"] if conv else "",
            "sender_name": conv["sender_name"] if conv else "",
            "sender_address": conv["sender_address"] if conv else "",
            "preview": preview,
            "body_kind": body_kind,
            "body_html": body_html,
            "body_text": body_text,
            "efm_error": efm_error,
            "received_time": msg["received_time"] or (conv["received_time"] if conv else None) or "",
            "sent_time": msg["sent_time"] or "",
            "is_read": conv["is_read"] if conv else None,
            "importance": conv["importance"] if conv else "normal",
            "flag_state": conv["flag_state"] if conv else "unknown",
            "to": [r["display"] for r in recips["to"]],
            "cc": [r["display"] for r in recips["cc"]],
            "bcc": [r["display"] for r in recips["bcc"]],
            "has_attachments": has_real_atts,
            "attachments": [
                {
                    "name": a["name"],
                    "size": a["size"],
                    "is_inline": a["is_inline"],
                    "downloaded": a["downloaded"],
                    "download_status": a["download_status"],
                    "partial_layout": a["partial_layout"],
                }
                for a in atts
            ],
            "has_conv_header": mk in self.message_conv_headers,
        }

    def list_folders(self, target_email: str, access: dict, *, include_counts: bool = False) -> list[dict]:
        tree = self.build_account_folder_tree(target_email, access)
        counts_by_vk = Counter()
        if include_counts:
            for mk in self.messages:
                folder_node, err = self._check_message_acl(mk, tree, access)
                if err is None and folder_node is not None:
                    counts_by_vk[folder_node["key"]] += 1

        out = []
        for vk in sorted(tree.safe_by_key):
            node = tree.safe_by_key[vk]
            item = {
                "id": node["id"],
                "name": node["name"],
                "path": node["path"],
                "kind": node["kind"],
                "allowed": node["allowed"],
            }
            if include_counts and node["allowed"]:
                item["total_count"] = counts_by_vk[vk]
            out.append(item)
        return out

    def _resolve_target_folder(self, tree: ValidatedFolderTree, access: dict, folder: str | int | None) -> int | None:
        if folder is None or (isinstance(folder, str) and folder.strip() in {"", "*", "ALL", "all"}):
            return None
        if isinstance(folder, int):
            vk = folder
        elif isinstance(folder, str) and folder.startswith("ol:f:v1:"):
            parts = folder.split(":")
            if len(parts) != 5 or not parts[3].isdigit() or not parts[4].isdigit():
                raise PrototypeError("EMAIL_001", "invalid_id", "文件夹 ID 格式无效")
            if int(parts[3]) != tree.account_key:
                raise PrototypeError("PERM_001", "cross_account", "目标文件夹不属于当前绑定的 Exchange 账号")
            vk = int(parts[4])
        else:
            norm = normalize_folder_path(str(folder)).lower()
            matches = [k for k, v in tree.safe_by_key.items() if v["path"].lower() == norm]
            if not matches:
                # Check if an unsafe folder had this name/path? Keep fail-closed as folder_not_found.
                raise PrototypeError("EMAIL_001", "folder_not_found", "指定的文件夹不存在")
            vk = matches[0]

        if vk in tree.unsafe_by_key:
            reason = tree.unsafe_by_key[vk]["reason"]
            raise PrototypeError("PERM_001", reason, f"文件夹存在安全异常（{reason}），已拒绝访问")
        node = tree.safe_by_key.get(vk)
        if not node:
            raise PrototypeError("EMAIL_001", "folder_not_found", "指定的文件夹不存在")
        if not node["allowed"]:
            raise PrototypeError("PERM_001", node["deny_reason"] or "folder_denied", "该文件夹被设置为隐私保护，Agent 无权访问")
        return vk

    def list_recent_emails(
        self,
        target_email: str,
        access: dict,
        *,
        folder: str | int | None = None,
        limit: int = 20,
    ) -> list[dict]:
        tree = self.build_account_folder_tree(target_email, access)
        target_vk = self._resolve_target_folder(tree, access, folder)
        results = []
        for mk in sorted(self.messages):
            folder_node, err = self._check_message_acl(mk, tree, access)
            if err is not None or folder_node is None:
                continue
            if target_vk is not None and folder_node["key"] != target_vk:
                continue
            results.append(self._build_message_record(mk, folder_node, tree, load_efm=False))
        results.sort(key=lambda r: (r["received_time"], r["detail_key"]), reverse=True)
        return results[: max(0, int(limit))]

    def search_emails(
        self,
        target_email: str,
        access: dict,
        *,
        folder: str | int | None = None,
        query: str | None = None,
        subject: str | None = None,
        sender: str | None = None,
        limit: int = 20,
    ) -> list[dict]:
        tree = self.build_account_folder_tree(target_email, access)
        target_vk = self._resolve_target_folder(tree, access, folder)
        q_l = query.strip().lower() if query and query.strip() else ""
        s_l = subject.strip().lower() if subject and subject.strip() else ""
        snd_l = sender.strip().lower() if sender and sender.strip() else ""

        results = []
        for mk in sorted(self.messages):
            folder_node, err = self._check_message_acl(mk, tree, access)
            if err is not None or folder_node is None:
                continue
            if target_vk is not None and folder_node["key"] != target_vk:
                continue
            rec = self._build_message_record(mk, folder_node, tree, load_efm=bool(q_l))
            if s_l and s_l not in rec["subject"].lower():
                continue
            if snd_l and snd_l not in rec["sender_name"].lower() and snd_l not in rec["sender_address"].lower():
                continue
            if q_l:
                haystack = "\n".join([rec["subject"], rec["sender_name"], rec["sender_address"], rec["preview"], rec["body_text"]]).lower()
                if q_l not in haystack:
                    continue
            results.append(rec)

        results.sort(key=lambda r: (r["received_time"], r["detail_key"]), reverse=True)
        return results[: max(0, int(limit))]

    def _parse_email_id(self, email_id: int | str, tree: ValidatedFolderTree) -> int:
        if isinstance(email_id, int):
            return email_id
        raw = str(email_id or "").strip()
        if raw.isdigit():
            return int(raw)
        if raw.startswith("ol:m:v1:"):
            parts = raw.split(":")
            if len(parts) in {6, 7} and parts[3].isdigit() and parts[4].isdigit() and parts[5].isdigit():
                if len(parts) == 7 and not re.fullmatch(r"[0-9a-f]{16}", parts[6]):
                    raise PrototypeError("EMAIL_001", "invalid_id", "邮件 ID 格式无效")
                acc = int(parts[3])
                if acc != tree.account_key:
                    raise PrototypeError("PERM_001", "cross_account", "目标邮件不属于当前绑定的 Exchange 账号")
                return int(parts[5])
        raise PrototypeError("EMAIL_001", "invalid_id", "邮件 ID 格式无效")

    def read_email(
        self,
        target_email: str,
        access: dict,
        email_id: int | str,
        *,
        require_full_body: bool = False,
    ) -> dict:
        tree = self.build_account_folder_tree(target_email, access)
        mk = self._parse_email_id(email_id, tree)
        folder_node, err = self._check_message_acl(mk, tree, access)
        if err is not None or folder_node is None:
            if err == "item_not_found":
                raise PrototypeError("EMAIL_001", "item_not_found", "指定的邮件不存在或已被移除")
            raise PrototypeError("PERM_001", err or "folder_denied", f"邮件所属目录受限或归属不明（{err}）")

        rec = self._build_message_record(mk, folder_node, tree, load_efm=True)
        if require_full_body and (rec["body_kind"] == "preview_only" or rec["efm_error"] is not None):
            raise PrototypeError(
                "EMAIL_001",
                "PARTIALLY_DOWNLOADED",
                "该邮件在本地新版 Outlook 缓存中仅保留摘要或缺少外置正文文件",
                {"efm_error": rec["efm_error"], "body_kind": rec["body_kind"]},
            )
        return rec

    def _same_account_messages_for_threading(self, tree: ValidatedFolderTree) -> list[int]:
        """Collect all message keys belonging to bound_account_key BEFORE folder ACL filtering."""
        out = []
        for mk, msg in self.messages.items():
            live_vk, err = self._resolve_live_view_key(msg, tree)
            if live_vk is not None:
                root_key, _ = self._resolve_root_for_view(live_vk)
                if root_key == tree.root_key:
                    out.append(mk)
                    continue
            # Also include messages whose historical or conv view touched bound_root_key
            touched_bound = False
            for h_vk in self.historical_message_views.get(mk, set()):
                rk, _ = self._resolve_root_for_view(h_vk)
                if rk == tree.root_key:
                    touched_bound = True
                    break
            if touched_bound or err == "ambiguous_revision_conflict":
                out.append(mk)
        return out

    def get_thread(self, target_email: str, access: dict, email_id: int | str) -> list[dict]:
        tree = self.build_account_folder_tree(target_email, access)
        seed_mk = self._parse_email_id(email_id, tree)
        seed_folder, seed_err = self._check_message_acl(seed_mk, tree, access)
        if seed_err is not None or seed_folder is None:
            if seed_err == "item_not_found":
                raise PrototypeError("EMAIL_001", "item_not_found", "指定的邮件不存在")
            raise PrototypeError("PERM_001", seed_err or "folder_denied", "无权访问该邮件所在目录")

        # Build undirected reply graph over all messages in the same account BEFORE ACL filtering.
        account_mks = self._same_account_messages_for_threading(tree)
        by_mid: dict[str, list[int]] = defaultdict(list)
        adj: dict[int, set[int]] = defaultdict(set)
        for mk in account_mks:
            mid = self.messages[mk]["internet_message_id"].lower()
            if mid:
                by_mid[mid].append(mk)

        for mk in account_mks:
            irt = self.messages[mk]["in_reply_to"].lower()
            if irt and irt in by_mid:
                for parent_mk in by_mid[irt]:
                    if parent_mk != mk:
                        adj[mk].add(parent_mk)
                        adj[parent_mk].add(mk)
            mid = self.messages[mk]["internet_message_id"].lower()
            if mid and len(by_mid[mid]) > 1:
                for peer in by_mid[mid]:
                    if peer != mk:
                        adj[mk].add(peer)
                        adj[peer].add(mk)

        # BFS connected component starting at seed_mk
        component = []
        seen = {seed_mk}
        q = deque([seed_mk])
        while q:
            cur = q.popleft()
            component.append(cur)
            for nxt in adj.get(cur, ()):
                if nxt not in seen:
                    seen.add(nxt)
                    q.append(nxt)

        records = []
        for mk in component:
            folder_node, err = self._check_message_acl(mk, tree, access)
            if err is not None or folder_node is None:
                raise PrototypeError(
                    "PERM_001",
                    "THREAD_RESTRICTED",
                    "线程中包含未知、历史冲突或受限目录中的邮件，整条线程拒绝访问",
                    {"blocked_reason": err},
                )
            records.append(self._build_message_record(mk, folder_node, tree, load_efm=False))

        records.sort(key=lambda r: (r["received_time"], r["detail_key"]))
        return records

    def export_eml(self, target_email: str, access: dict, email_id: int | str):
        tree = self.build_account_folder_tree(target_email, access)
        mk = self._parse_email_id(email_id, tree)
        folder_node, err = self._check_message_acl(mk, tree, access)
        if err is not None or folder_node is None:
            if err == "item_not_found":
                raise PrototypeError("EMAIL_001", "item_not_found", "指定的邮件不存在")
            raise PrototypeError("PERM_001", err or "folder_denied", "无权导出受限目录中的邮件")
        raise PrototypeError(
            "EMAIL_001",
            "RAW_MIME_UNAVAILABLE_IN_HXSTORE",
            "新版 Outlook 本地 HxStore 缓存不保存原始 RFC 5322 MIME 内容，无法进行无损 EML 导出或自动备份",
        )

    def build_privacy_safe_audit(self, target_email: str | None = None) -> dict:
        """Produce a strictly redacted numeric/enum audit report with zero PII/content strings."""
        if self.status != "ok":
            return {
                "status": self.status,
                "errno": self.snapshot.get("errno"),
                "blocks": self.snapshot.get("blocks"),
                "index": self.snapshot.get("index"),
            }

        smtp_verified_accounts = sum(1 for a in self.accounts.values() if not a["smtp_unverified"])
        smtp_unverified_accounts = sum(1 for a in self.accounts.values() if a["smtp_unverified"])
        target_clean = (target_email or "").strip().lower()
        target_provided = bool(target_clean)

        binding_status = "target_not_provided"
        matched_account_roots = 0
        physical_views = 0
        unsafe_views = 0
        if target_provided:
            try:
                tree = self.build_account_folder_tree(target_clean, {"mode": "blacklist", "folders": [], "emergencyLock": False})
                binding_status = "verified_unique"
                matched_account_roots = 1
                physical_views = len(tree.safe_by_key)
                unsafe_views = len(tree.unsafe_by_key)
            except PrototypeError as exc:
                binding_status = exc.reason
                matched_acc = [
                    a["key"] for a in self.accounts.values()
                    if not a["smtp_unverified"] and a["email"] == target_clean
                ]
                if len(matched_acc) == 1:
                    matched_account_roots = sum(1 for r in self.roots.values() if r["account_key"] == matched_acc[0])
        else:
            physical_views = max(0, len(self.views) - len(self.virtual_view_keys))
            unsafe_views = sum(1 for (cls, _) in self.ambiguous_revision_conflicts if cls == CLS_VIEW)

        # Count coverage & structural health strictly without emitting identifiers or strings.
        with_0x4f = sum(1 for mk in self.messages if mk in self.message_conv_headers)
        without_0x4f = len(self.messages) - with_0x4f
        multi_0x4f_views = sum(
            1
            for mk in self.messages
            if len({c["view_key"] for c in self.message_conv_headers.get(mk, []) if c["view_key"] > 0}) > 1
        )
        multi_phys_hist = sum(1 for vks in self.historical_message_views.values() if len(vks) > 1)
        hist_conflicts = 0
        if target_provided and binding_status == "verified_unique":
            # Evaluate strict vs latest under an isolated whitelist of just Inbox to measure conflict frequency safely,
            # or count multi-physical-location messages + unverified copies.
            hist_conflicts = sum(
                1
                for mk in self.messages
                if len(self.historical_message_views.get(mk, set())) > 1 or mk in self.unverified_message_view_copies
            )
        else:
            hist_conflicts = sum(
                1
                for mk in self.messages
                if len(self.historical_message_views.get(mk, set())) > 1 or mk in self.unverified_message_view_copies
            )

        body_kinds = Counter()
        efm_existing = 0
        efm_missing = 0
        for mk in self.messages:
            md = self.message_data.get(mk)
            if not md:
                body_kinds["preview_only"] += 1
                continue
            body_kinds[md["body_kind"]] += 1
            if md["body_kind"] == "external_efm" and md["efm_path"]:
                sub = _clean_rel_files_subpath(md["efm_path"])
                if sub and self.profile_root:
                    full = os.path.join(os.path.realpath(os.path.join(self.profile_root, "Files")), *sub.split("/"))
                    if os.path.isfile(full):
                        efm_existing += 1
                    else:
                        efm_missing += 1

        att_total = 0
        att_downloaded = 0
        att_not_downloaded = 0
        att_inline_guid = 0
        att_partial_layout = 0
        for atts in self._attachments_by_msg.values():
            for a in atts:
                att_total += 1
                if a["partial_layout"]:
                    att_partial_layout += 1
                elif a["is_inline"]:
                    att_inline_guid += 1
                elif a["downloaded"]:
                    att_downloaded += 1
                else:
                    att_not_downloaded += 1

        if target_provided:
            readonly_state = (
                "partial_readonly" if binding_status == "verified_unique" else "blocked_identity_unverified"
            )
        else:
            readonly_state = (
                "partial_readonly" if smtp_verified_accounts > 0 else "blocked_identity_unverified"
            )

        tool_readiness = {
            "exchange_list_folders": readonly_state,
            "exchange_list_recent_emails": readonly_state,
            "exchange_search_emails": readonly_state,
            "exchange_read_email": readonly_state,
            "exchange_get_thread": readonly_state,
            "exchange_download_attachment": (
                "blocked_partial_layout" if att_partial_layout > 0 and att_downloaded == 0 else readonly_state
            ),
            "exchange_save_email": "blocked_missing_mime",
            "backup_eml": "blocked_missing_mime",
            "exchange_create_folder": "blocked_no_write",
            "exchange_save_draft": "blocked_no_write",
            "exchange_reply_draft": "blocked_no_write",
            "exchange_forward_draft": "blocked_no_write",
            "exchange_update_draft": "blocked_no_write",
            "exchange_delete_draft": "blocked_no_write",
            "exchange_move_email": "blocked_no_write",
            "exchange_mark_email": "blocked_no_write",
            "exchange_delete_email": "blocked_no_write",
        }

        return {
            "status": "ok",
            "container": {
                "file_size_bytes": self.snapshot["file_size_bytes"],
                **self.snapshot["blocks"],
                "index": self.snapshot["index"],
            },
            "objects": {
                "tags_observed": {f"0x{cls:x}": sorted(tags) for cls, tags in sorted(self.tags_seen.items())},
                "unknown_relevant_layouts": {f"0x{cls:x}": cnt for cls, cnt in sorted(self.unknown_relevant_layouts.items())},
                "bad_strings": dict(self.bad_strings),
                "resynced_kept": self.resynced_kept,
                "resynced_skipped": self.resynced_skipped,
                "ambiguous_revision_conflicts": len(self.ambiguous_revision_conflicts),
            },
            "identity_and_views": {
                "accounts_total": len(self.accounts),
                "accounts_smtp_verified": smtp_verified_accounts,
                "accounts_smtp_unverified": smtp_unverified_accounts,
                "roots_total": len(self.roots),
                "target_email_provided": target_provided,
                "target_account_roots_count": matched_account_roots,
                "target_account_binding_status": binding_status,
                "views_total": len(self.views),
                "physical_views": physical_views,
                "virtual_views_detected": len(self.virtual_view_keys),
                "unsafe_views_count": unsafe_views,
            },
            "messages_and_coverage": {
                "conversation_headers_0x4f": len(self.conv_headers),
                "message_headers_0xc9": len(self.messages),
                "messages_with_0x4f_ref": with_0x4f,
                "messages_without_0x4f_ref": without_0x4f,
                "messages_with_multiple_0x4f_views": multi_0x4f_views,
                "messages_with_multiple_physical_locations": multi_phys_hist,
                "historical_location_conflicts": hist_conflicts,
                "body_inline_html": body_kinds["inline_html"],
                "body_external_efm": body_kinds["external_efm"],
                "body_preview_only": body_kinds["preview_only"],
                "body_efm_existing_files": efm_existing,
                "body_efm_missing_files": efm_missing,
                "attachments_total": att_total,
                "attachments_downloaded": att_downloaded,
                "attachments_not_downloaded": att_not_downloaded,
                "attachments_inline_guid": att_inline_guid,
                "attachments_partial_layout": att_partial_layout,
            },
            "tool_readiness": tool_readiness,
        }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Read-only HxStore.hxd prototype & zero-PII structural audit."
    )
    parser.add_argument("store_path", help="Path to authorized local HxStore.hxd snapshot")
    parser.add_argument(
        "--audit-json",
        action="store_true",
        help="Emit zero-PII numeric/enum JSON audit report to stdout",
    )
    parser.add_argument(
        "--profile-root",
        default=None,
        help="Optional profile root directory containing Files/S0/ (defaults to HxStore parent dir)",
    )
    parser.add_argument(
        "--no-strict-historical",
        action="store_true",
        help="Disable strict historical-copy ACL guard (for comparison only)",
    )
    args = parser.parse_args(argv)

    target_email = os.environ.get("HXD_TARGET_EMAIL")
    proto = HxStoreReadOnlyPrototype(
        args.store_path,
        profile_root=args.profile_root,
        strict_historical_acl=not args.no_strict_historical,
    )
    report = proto.build_privacy_safe_audit(target_email=target_email)
    print(json.dumps(report, sort_keys=True, ensure_ascii=False))
    return 0 if report.get("status") == "ok" else 1


if __name__ == "__main__":
    sys.exit(main())
