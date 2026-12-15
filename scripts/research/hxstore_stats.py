"""Mac-only research probe. No text extraction, folder listing, writes or API access.

See docs/2026-12-14-hxstore-feasibility.zh-CN.md for sources and limits.
Counts are structural observations over all revisions, never ACL decisions.
"""
from collections import Counter, defaultdict
import ctypes
import json
import os
import stat
import struct
import sys
import zlib

BLOCK = bytes.fromhex("056a703b6445025d")
MAX_BLOCK = 32 << 20
CHUNK = 1 << 20
DETAIL_WITH_FOLDER_REFERENCE = 0x60F
DETAIL_FOLDER_OFFSET = 908
TAGS = {
    0x49: {0x19D0, 0x1A12}, 0x4D: {0x4D0, 0x4D8}, 0x4F: {0x430, 0x431},
    0xC9: {0x60F, 0x610}, 0xCA: {0x74E, 0x752, 0x762}, 0x16A: {0x318, 0x31E},
}
# Apple's compression.h, raw LZ4, not Apple's framed stream.
decode = ctypes.CDLL("/usr/lib/libcompression.dylib").compression_decode_buffer
decode.argtypes = (ctypes.c_void_p, ctypes.c_size_t, ctypes.c_char_p,
                   ctypes.c_size_t, ctypes.c_void_p, ctypes.c_int)
decode.restype = ctypes.c_size_t


def word(data, offset):
    return struct.unpack_from("<I", data, offset)[0]


def direct_slots(fd, size, counts):
    # Compare BOTH candidate checkpoint areas. Their order and overflow
    # resolution are unknown. Membership is evidence about blocks only.
    area_bytes = 65536 * 5
    hdr = os.pread(fd, 128, 0)
    if len(hdr) != 128:
        return None
    a, b = struct.unpack_from("<Q24xQ", hdr, 0x58)
    if a < 128 or b != a + area_bytes or b + area_bytes > size:
        return None
    area_a = os.pread(fd, area_bytes, a)
    area_b = os.pread(fd, area_bytes, b)
    if len(area_a) != area_bytes or len(area_b) != area_bytes:
        return None
    positions = defaultdict(int)
    counts["differing_slot_offsets"] = 0
    for (left,), (right,) in zip(struct.iter_unpack("<Ix", area_a), struct.iter_unpack("<Ix", area_b)):
        if left != right:
            counts["differing_slot_offsets"] += 1
        if left:
            positions[left * 256] |= 1
        if right:
            positions[right * 256] |= 2
    return positions


def blocks(fd, size, counts, slots=None):
    for start in range(0, size, CHUNK):
        buf = os.pread(fd, CHUNK + len(BLOCK) - 1, start)
        pos = buf.find(BLOCK)
        while pos >= 0:
            offset = start + pos - 8
            pos = buf.find(BLOCK, pos + 1)
            if offset < 64:
                continue
            counts["candidates"] += 1
            hdr = os.pread(fd, 40, offset)
            if len(hdr) != 40 or hdr[8:16] != BLOCK:
                counts["short_or_changed"] += 1
                continue
            if zlib.crc32(hdr[4:32]) != word(hdr, 0):
                counts["bad_header_crc"] += 1
                continue
            kind, packed, length, constant = struct.unpack_from("<4I", hdr, 16)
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
            if zlib.crc32(src, zlib.crc32(hdr[8:])) != word(hdr, 4):
                counts["bad_payload_crc"] += 1
                continue
            # The API returns destination capacity on truncation. Reserve one extra byte.
            dst = ctypes.create_string_buffer(length + 1)
            if decode(dst, length + 1, src, packed, None, 0x101) != length:
                counts["bad_decompression"] += 1
                continue
            counts["valid"] += 1
            direct_index = slots.get(offset, 0) if slots is not None else None
            if direct_index is not None:
                category = ("neither", "only_a", "only_b", "both")[direct_index]
                counts["direct_" + category] += 1
            yield dst[:length], direct_index


def envelopes(buf):
    # Layout independent of whether the first record starts immediately or after a prefix.
    at = buf.find(b"\x05\x00", 4)
    while 0 <= at <= len(buf) - 12:
        tag, length, zero, cls = struct.unpack_from("<HIHH", buf, at + 2)
        if zero or not 12 <= tag <= length <= len(buf) - at or word(buf, at - 4) != length:
            at = buf.find(b"\x05\x00", at + 1)
            continue
        yield cls, tag, memoryview(buf)[at:at + length]
        at = buf.find(b"\x05\x00", at + length + 4)


def bounded_text_slot(obj, tag, offset):
    # Check the region described by two integers. Never load the text.
    start = tag + word(obj, 104) + word(obj, offset)
    size = word(obj, offset + 4) & 0x7fffffff
    return size > 2 and size % 2 == 0 and start + size <= len(obj)


def folder_chain(folder, parents):
    seen = set()
    while folder in parents and len(parents[folder]) == 1 and folder not in seen:
        seen.add(folder)
        folder = next(iter(parents[folder]))
    if folder in parents or not folder:
        return None, seen
    return folder, seen


def summarize(indexed_payloads):
    counts = Counter()
    parents = defaultdict(set)
    headers = defaultdict(set)
    details_in_direct_blocks = set()
    details_in_both_indexes = set()
    detail_folder_refs = defaultdict(set)
    detail_folders_in_both_indexes = set()
    headers_in_both_indexes = set()
    index_available = False
    root_refs, attachment_refs = defaultdict(set), defaultdict(set)
    missing_names, subjects, previews = set(), set(), set()
    accounts, root_objects, details, bodies = set(), set(), set(), set()
    for payload, direct_index in indexed_payloads:
        index_available |= direct_index is not None
        for cls, tag, obj in envelopes(payload):
            counts["envelopes"] += 1
            # 0x4a is a reported folder-set root, distinct from the 0x49
            # account. +88 is a candidate reference in the observed 0x6ca layout.
            if cls == 0x4A:
                if tag >= 44 and word(obj, 20) and word(obj, 20) == word(obj, 40):
                    root = word(obj, 20)
                    root_objects.add(root)
                    root_refs[root].add(word(obj, 88) if tag == 0x6CA else None)
                    counts["root_copies"] += 1
                else:
                    counts["unconfirmed_root_objects"] += 1
                continue
            if cls not in TAGS:
                continue
            if tag not in TAGS[cls]:
                counts["unknown_relevant_layouts"] += 1
                if cls == 0x49:
                    counts["unknown_account_layouts"] += 1
                continue
            key = word(obj, 20)
            if not key:
                counts["missing_keys"] += 1
                continue
            if key != word(obj, 40):
                counts["mismatched_keys"] += 1
                continue
            if cls == 0x49:
                accounts.add(key)
            elif cls == 0x4D:
                parents[key].add(word(obj, 32))
                if not bounded_text_slot(obj, tag, 1096 if tag == 0x4D8 else 1088):
                    missing_names.add(key)
            elif cls == 0x4F:
                counts["header_copies"] += 1
                if bounded_text_slot(obj, tag, 900):
                    subjects.add(key)
                if bounded_text_slot(obj, tag, 920):
                    previews.add(key)
                folder = word(obj, 532)
                if not folder or folder != word(obj, 552):
                    counts["unconfirmed_folder_copies"] += 1
                    folder = 0
                detail = word(obj, 292)
                headers[key].add((folder, detail))
                if direct_index == 3:
                    headers_in_both_indexes.add((key, folder, detail))
            elif cls == 0xC9:
                details.add(key)
                # On 0x60f this is the same word as the 0xc7 item's folder
                # reference. A different detail layout leaves it unresolved.
                folder = (struct.unpack_from("<Q", obj, DETAIL_FOLDER_OFFSET)[0]
                          if tag == DETAIL_WITH_FOLDER_REFERENCE else None)
                detail_folder_refs[key].add(folder)
                if direct_index:
                    details_in_direct_blocks.add(key)
                if direct_index == 3:
                    details_in_both_indexes.add(key)
                    detail_folders_in_both_indexes.add((key, folder))
            elif cls == 0xCA:
                bodies.add(key)
            elif cls == 0x16A:
                counts["attachment_objects"] += 1
                attachment_refs[key].add(word(obj, 380))

    # Never rank accounts by size. A missing parent might be a missing folder.
    # Keep conflicting revisions unresolved rather than guessing which one is live.
    by_detail = defaultdict(set)
    folders_in_both_indexes = defaultdict(set)
    referenced_details = set()
    unresolved = set()
    incomplete_names = set()
    roots = set()
    for header, links in headers.items():
        referenced_details.update(detail for _, detail in links)
        if len(links) != 1:
            counts["conflicting_headers"] += 1
            unresolved.update(d for _, d in links)
            continue
        folder, detail = next(iter(links))
        if folder not in parents or detail not in details:
            counts["missing_folder_or_detail"] += 1
            counts["missing_folder"] += int(folder not in parents)
            counts["missing_detail"] += int(detail not in details)
            unresolved.add(detail)
            continue
        root, chain = folder_chain(folder, parents)
        if root is None:
            counts["ambiguous_chains"] += 1
            unresolved.add(detail)
            continue
        if not chain.isdisjoint(missing_names):
            incomplete_names.add(detail)
        roots.add(root)
        by_detail[detail].add((root, folder))
        if (header, folder, detail) in headers_in_both_indexes:
            folders_in_both_indexes[detail].add(folder)
        counts["linked_headers"] += 1
    # A structural match is not confirmation of mailbox ownership or liveness.
    matched = {r: next(iter(refs)) for r, refs in root_refs.items()
               if len(refs) == 1 and refs <= accounts}
    unique = {d for d, locations in by_detail.items() if len(locations) == 1} - unresolved
    named = {d for d in unique - incomplete_names if next(iter(by_detail[d]))[0] in matched}
    without_header = details - referenced_details

    # Report the detail's folder field independently of the header path.
    # Check every observed copy and keep header disagreements visible.
    detail_folder_candidates = {}
    for detail, folder_refs in detail_folder_refs.items():
        if len(folder_refs) != 1:
            continue
        folder = next(iter(folder_refs))
        if folder not in parents:
            continue
        root, chain = folder_chain(folder, parents)
        if root in matched and chain.isdisjoint(missing_names):
            detail_folder_candidates[detail] = (root, folder)

    candidates_without_header = without_header & detail_folder_candidates.keys()
    candidates_with_header = detail_folder_candidates.keys() & by_detail.keys()
    matching_header = {
        d for d in candidates_with_header if detail_folder_candidates[d] in by_detail[d]
    }
    counts.update({
        "roots_with_account_reference": len(matched),
        "distinct_referenced_accounts": len(set(matched.values())),
        "linked_roots_with_account_reference": len(roots & matched.keys()),
        "header_keys_with_subject_slot": len(subjects),
        "header_keys_with_preview_slot": len(previews),
        "linked_with_unresolved_copy": len(by_detail.keys() & unresolved),
        "single_location_no_unresolved_copy": len(unique),
        "single_location_with_name_slots_and_root_ref": len(named),
        "attachment_keys": len(attachment_refs),
        "attachment_keys_with_detail_ref": sum(len(s) == 1 and s <= details for s in attachment_refs.values()),
        "account_keys": len(accounts), "folder_keys": len(parents),
        "header_keys": len(headers), "detail_keys": len(details), "body_keys": len(bodies),
        "linked_detail_keys": len(by_detail), "linked_with_body_object": len(by_detail.keys() & bodies),
        "multiple_locations": sum(len(v) > 1 for v in by_detail.values()),
        "details_without_header_ref": len(without_header),
        "details_without_header_ref_with_body_object": len(without_header & bodies),
        "details_with_folder_candidate": len(detail_folder_candidates),
        "details_with_folder_candidate_without_header_ref": len(candidates_without_header),
        "detail_folder_candidates_matching_header": len(matching_header),
        "detail_folder_candidates_disagreeing_with_header": len(candidates_with_header - matching_header),
        "multi_location_details_with_corroborating_folder": sum(
            len(by_detail[d]) > 1 for d in matching_header),
        "detail_folder_candidate_roots": len({root for root, _ in detail_folder_candidates.values()}),
        "candidate_roots": len(roots), "root_object_keys": len(root_objects),
        "roots_matching_root_objects": len(roots & root_objects),
    })
    if index_available:
        counts.update({
            "details_without_header_ref_in_both_indexes": len(without_header & details_in_both_indexes),
            "details_without_header_ref_without_direct_index": len(without_header - details_in_direct_blocks),
            "detail_folder_candidates_without_header_ref_in_both_indexes": sum(
                (d, detail_folder_candidates[d][1]) in detail_folders_in_both_indexes
                for d in candidates_without_header),
            "multiple_locations_in_both_indexes": sum(len(v) > 1 for v in folders_in_both_indexes.values()),
        })
    return dict(counts)


def probe(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode):
            return {"status": "not_regular"}
        hdr = os.pread(fd, 64, 0)
        if len(hdr) < 64 or hdr[:8] != b"Nostromo":
            return {"status": "invalid_header"}
        if hdr[8] != ord("i") or struct.unpack_from("<Q", hdr, 56)[0] != 4096:
            return {"status": "unsupported_layout"}
        counts = Counter()
        index_counts = Counter()
        slots = direct_slots(fd, before.st_size, index_counts)
        objects = summarize(blocks(fd, before.st_size, counts, slots))
        after = os.fstat(fd)
        current = os.stat(path, follow_symlinks=False)
        def signature(s):
            return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns
        if signature(before) != signature(after) or signature(before) != signature(current):
            return {"status": "changed_during_read"}
        return {"status": "counts_only" if counts["valid"] else "no_verified_blocks",
                "blocks": dict(counts), "objects": objects,
                "index": dict(index_counts) if slots is not None else None}
    finally:
        os.close(fd)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 -B hxstore_stats.py <authorized HxStore.hxd>")
    try:
        report = probe(sys.argv[1])
    except OSError as exc:
        report = {"status": "read_error", "errno": exc.errno}
    print(json.dumps(report, sort_keys=True))
    sys.exit(0 if report["status"] == "counts_only" else 1)
