#!/usr/bin/env python3
"""JSON bridge for read-only access to Mac New Outlook's local HxStore.hxd cache."""
from __future__ import annotations

import json
import os
import sys
from collections import Counter
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hxstore_core import HxStoreReadOnlyPrototype, PrototypeError


def parse_iso(value):
    if not value:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None


def open_proto(req):
    store_path = req.get("storePath")
    if not isinstance(store_path, str) or not store_path.strip():
        raise PrototypeError("AUTH_001", "hxstore_not_configured", "未配置新版 Outlook 本地缓存路径 HxStore.hxd")
    proto = HxStoreReadOnlyPrototype(
        store_path,
        profile_root=req.get("profileRoot") or None,
        strict_historical_acl=True,
    )
    if proto.status != "ok":
        if proto.status == "read_error" and proto.snapshot.get("errno") in (1, 13):
            raise PrototypeError(
                "PERM_001",
                "full_disk_access_denied",
                "无法读取新版 Outlook 缓存：请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中授权宿主应用并重启后重试",
            )
        if proto.status == "read_error" and proto.snapshot.get("errno") == 2:
            raise PrototypeError(
                "AUTH_001",
                "hxstore_not_found",
                "未找到新版 Outlook 本地缓存 HxStore.hxd，请确认新版 Outlook 已完成同步",
            )
        raise PrototypeError(
            "NET_001",
            f"hxstore_{proto.status}",
            f"无法读取新版 Outlook 本地缓存（状态：{proto.status}）",
        )
    return proto


def contains_any(values, needle):
    n = needle.lower()
    return any(n in str(v).lower() for v in (values or []))


def filter_records(records, filt):
    to_l = str(filt.get("to") or "").strip().lower()
    cc_l = str(filt.get("cc") or "").strip().lower()
    since = parse_iso(filt.get("sinceIso"))
    until = parse_iso(filt.get("untilIso"))
    unread_only = bool(filt.get("unreadOnly"))
    important_only = bool(filt.get("importantOnly"))
    unread_or_important = bool(filt.get("unreadOrImportant"))
    has_attachments = bool(filt.get("hasAttachments"))

    out = []
    for rec in records:
        if to_l and not contains_any(rec.get("to"), to_l):
            continue
        if cc_l and not contains_any(rec.get("cc"), cc_l):
            continue
        if since is not None or until is not None:
            received = parse_iso(rec.get("received_time"))
            if received is None:
                continue
            if since is not None and received < since:
                continue
            if until is not None and received > until:
                continue
        is_read = rec.get("is_read") is True
        is_high = rec.get("importance") == "high"
        if has_attachments and not rec.get("has_attachments"):
            continue
        if unread_or_important:
            if is_read and not is_high:
                continue
        else:
            if unread_only and is_read:
                continue
            if important_only and not is_high:
                continue
        out.append(rec)
    return out


def handle(req):
    op = req.get("op")
    email = str(req.get("email") or "").strip()
    access = req.get("access") if isinstance(req.get("access"), dict) else {}
    proto = open_proto(req)

    if op == "list_folders":
        include_counts = bool(req.get("includeCounts"))
        tree = proto.build_account_folder_tree(email, access)
        total_counts = Counter()
        unread_counts = Counter()
        if include_counts:
            for mk in proto.messages:
                node, err = proto._check_message_acl(mk, tree, access)
                if err is not None or node is None:
                    continue
                total_counts[node["id"]] += 1
                rec = proto._build_message_record(mk, node, tree, load_efm=False)
                if rec.get("is_read") is False:
                    unread_counts[node["id"]] += 1
        folders = []
        for vk in sorted(tree.safe_by_key):
            node = tree.safe_by_key[vk]
            parent_node = tree.safe_by_key.get(node["parent_key"])
            item = {
                "id": node["id"],
                "name": node["name"],
                "path": node["path"],
                "kind": node["kind"],
                "allowed": node["allowed"],
                "parent_id": parent_node["id"] if parent_node else None,
                "is_root_child": node["parent_key"] == tree.root_key,
            }
            if include_counts and node["allowed"]:
                item["total_count"] = total_counts.get(node["id"], 0)
                item["unread_count"] = unread_counts.get(node["id"], 0)
            folders.append(item)
        return {"folders": folders}

    if op == "find_items":
        filt = req.get("filter") if isinstance(req.get("filter"), dict) else {}
        query = str(filt.get("query") or "").strip() or None
        subject = str(filt.get("subject") or "").strip() or None
        sender = str(filt.get("from") or "").strip() or None
        records = proto.search_emails(
            email,
            access,
            folder=req.get("folder"),
            query=query,
            subject=subject,
            sender=sender,
            limit=100000,
        )
        records = filter_records(records, filt)
        limit = max(0, int(filt.get("limit") or 20))
        return {"items": records[:limit], "total": len(records)}

    if op == "get_item":
        rec = proto.read_email(email, access, req.get("emailId"), require_full_body=False)
        return {"item": rec}

    if op == "get_thread":
        records = proto.get_thread(email, access, req.get("emailId"))
        return {"items": records}

    raise PrototypeError("NET_001", "invalid_op", f"未知的新版 Outlook 缓存操作: {op}")


def main(argv):
    if len(argv) < 3:
        sys.stderr.write("usage: hxstore_bridge.py <request.json> <response.json>\n")
        return 2
    req_path, out_path = argv[1], argv[2]
    try:
        with open(req_path, "r", encoding="utf-8") as fh:
            req = json.load(fh)
        try:
            result = {"ok": True, "data": handle(req)}
        except PrototypeError as exc:
            details = dict(exc.details or {})
            details["reason"] = exc.reason
            result = {
                "ok": False,
                "error": {
                    "code": exc.code,
                    "reason": exc.reason,
                    "message": exc.message,
                    "details": details,
                },
            }
        except Exception as exc:  # noqa: BLE001 - bridge boundary must always produce JSON
            result = {
                "ok": False,
                "error": {
                    "code": "NET_001",
                    "reason": "hxstore_bridge_error",
                    "message": f"读取新版 Outlook 缓存失败：{str(exc)[:300]}",
                    "details": {"reason": "hxstore_bridge_error"},
                },
            }
        with open(out_path, "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False)
        return 0
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write(str(exc)[:1000])
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
