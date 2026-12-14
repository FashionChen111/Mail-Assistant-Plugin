import { RESULT_END_MARKER, RESULT_START_MARKER } from './runner.js'

/**
 * Pure static JXA (osascript -l JavaScript) bridge for Microsoft Outlook for Mac.
 *
 * Security invariants:
 * - Zero user inputs are interpolated into this script; all parameters are read
 *   from the 0600 JSON file referenced by env var DSH_OUTLOOK_REQ_FILE.
 * - Strictly binds to the exact Exchange account matching `accountEmail`.
 * - Never accesses defaultAccount, app.inbox/drafts/deletedItems, or onMyComputer.
 * - Draft-only and recoverable-delete-only (moves to targetAccount.deletedItems;
 *   never invokes mail transmission or permanent deletion commands).
 * - Never toggles Outlook online/offline state or triggers account/folder sync.
 */
export const OUTLOOK_BRIDGE_SCRIPT = `(function () {
  var START_MARKER = ${JSON.stringify(RESULT_START_MARKER)};
  var END_MARKER = ${JSON.stringify(RESULT_END_MARKER)};

  function emit(obj) {
    return '\\n' + START_MARKER + '\\n' + JSON.stringify(obj) + '\\n' + END_MARKER + '\\n';
  }

  function bridgeError(code, message, reason) {
    var err = new Error(String(message || code));
    err.__bridgeCode = String(code);
    if (reason) err.__bridgeReason = String(reason);
    return err;
  }

  function safe(fn, fallback) {
    try {
      var val = fn();
      return val === undefined || val === null ? fallback : val;
    } catch (_e) {
      return fallback;
    }
  }

  function safeStr(fn, fallback) {
    var v = safe(fn, fallback);
    if (v === undefined || v === null) return fallback === undefined ? '' : fallback;
    return String(v);
  }

  function safeInt(fn) {
    var v = safe(fn, null);
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return (typeof n === 'number' && isFinite(n) && Math.floor(n) === n && n >= 0) ? n : null;
  }

  function safeArray(fn) {
    var v = safe(fn, []);
    if (!v) return [];
    if (Array.isArray(v)) return v;
    if (typeof v.length === 'number') {
      var out = [];
      for (var i = 0; i < v.length; i++) out.push(v[i]);
      return out;
    }
    return [];
  }

  function toTimeMs(val) {
    if (!val) return null;
    if (val instanceof Date) {
      var t = val.getTime();
      return isNaN(t) ? null : t;
    }
    if (typeof val === 'number' && isFinite(val)) return val;
    if (typeof val === 'string') {
      var p = Date.parse(val);
      return isNaN(p) ? null : p;
    }
    return null;
  }

  function toIso(val, fallbackMs) {
    var ms = toTimeMs(val);
    if (ms === null && typeof fallbackMs === 'number' && isFinite(fallbackMs)) ms = fallbackMs;
    if (ms === null) return new Date(0).toISOString();
    return new Date(ms).toISOString();
  }

  // Standard FIPS 180-4 SHA-256 (UTF-8) for matching Node crypto.createHash('sha256')
  function utf8Bytes(str) {
    var bytes = [];
    var s = String(str || '');
    for (var i = 0; i < s.length; i++) {
      var cp = s.charCodeAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
        var lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
          i++;
        }
      }
      if (cp < 0x80) {
        bytes.push(cp);
      } else if (cp < 0x800) {
        bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      } else if (cp < 0x10000) {
        bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      }
    }
    return bytes;
  }

  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256Hex(str) {
    var msg = utf8Bytes(str);
    var bitLenHi = Math.floor((msg.length * 8) / 0x100000000);
    var bitLenLo = (msg.length * 8) >>> 0;
    msg.push(0x80);
    while ((msg.length % 64) !== 56) msg.push(0);
    msg.push((bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff, (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff);
    msg.push((bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff, (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff);

    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    var w = new Array(64);

    for (var offset = 0; offset < msg.length; offset += 64) {
      for (var i = 0; i < 16; i++) {
        w[i] = ((msg[offset + i * 4] << 24) | (msg[offset + i * 4 + 1] << 16) | (msg[offset + i * 4 + 2] << 8) | msg[offset + i * 4 + 3]) >>> 0;
      }
      for (var j = 16; j < 64; j++) {
        var s0 = ((w[j - 15] >>> 7) | (w[j - 15] << 25)) ^ ((w[j - 15] >>> 18) | (w[j - 15] << 14)) ^ (w[j - 15] >>> 3);
        var s1 = ((w[j - 2] >>> 17) | (w[j - 2] << 15)) ^ ((w[j - 2] >>> 19) | (w[j - 2] << 13)) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (var k = 0; k < 64; k++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ ((~e) & g);
        var t1 = (h + S1 + ch + SHA256_K[k] + w[k]) >>> 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    var parts = [h0, h1, h2, h3, h4, h5, h6, h7];
    var hex = '';
    for (var p = 0; p < parts.length; p++) {
      var chunk = parts[p].toString(16);
      while (chunk.length < 8) chunk = '0' + chunk;
      hex += chunk;
    }
    return hex;
  }

  function hashExchangeId(exId) {
    var clean = String(exId || '').trim();
    return clean ? sha256Hex(clean).slice(0, 16) : '';
  }

  function attFingerprint(name, contentType, fileSize) {
    var size = (typeof fileSize === 'number' && isFinite(fileSize) && fileSize >= 0) ? Math.floor(fileSize) : 0;
    return sha256Hex(String(name || '') + '|' + String(contentType || '') + '|' + size).slice(0, 12);
  }

  function normalizePriority(raw) {
    var s = String(raw === undefined || raw === null ? '' : raw).trim().toLowerCase();
    if (s === 'priority high' || s === 'high' || s === 'prhi' || raw === 2) return 'high';
    if (s === 'priority low' || s === 'low' || s === 'prlo' || raw === 4) return 'low';
    return 'normal';
  }

  function readMessageCategories(msg) {
    var cats = safeArray(function () { return msg.categories(); });
    var out = [];
    for (var i = 0; i < cats.length; i++) {
      var name = safeStr(function () { return cats[i].name(); }, '').trim();
      if (name) out.push(name);
    }
    return out;
  }

  function applyOutlookPriority(msg, imp) {
    if (imp === 'high') {
      msg.priority = 'priority high';
    } else if (imp === 'low') {
      msg.priority = 'priority low';
    } else if (imp === 'normal') {
      msg.priority = 'priority normal';
    }
  }

  function applyOutlookCategories(app, msg, names) {
    if (!Array.isArray(names)) return;
    if (names.length === 0) {
      msg.categories = [];
      return;
    }
    var existing = safeArray(function () { return app.categories(); });
    var byLower = {};
    for (var i = 0; i < existing.length; i++) {
      var cName = safeStr(function () { return existing[i].name(); }, '').trim();
      if (cName) byLower[cName.toLowerCase()] = existing[i];
    }
    var createdAny = false;
    for (var j = 0; j < names.length; j++) {
      var targetName = String(names[j] || '').trim();
      if (!targetName) continue;
      var lower = targetName.toLowerCase();
      if (!byLower[lower]) {
        app.categories.push(app.Category({ name: targetName }));
        createdAny = true;
      }
    }
    if (createdAny) {
      existing = safeArray(function () { return app.categories(); });
      byLower = {};
      for (var k = 0; k < existing.length; k++) {
        var cName2 = safeStr(function () { return existing[k].name(); }, '').trim();
        if (cName2) byLower[cName2.toLowerCase()] = existing[k];
      }
    }
    var resolved = [];
    for (var n = 0; n < names.length; n++) {
      var tName = String(names[n] || '').trim();
      if (!tName) continue;
      var found = byLower[tName.toLowerCase()];
      if (found) resolved.push(found);
    }
    msg.categories = resolved;
  }

  function isFlaggedStatus(raw) {
    var s = String(raw === undefined || raw === null ? '' : raw).trim().toLowerCase();
    return s === 'not completed' || s === 'flnc' || raw === 1;
  }

  function extractSenderInfo(senderObj) {
    if (!senderObj) return { name: '', address: '' };
    var addr = safeStr(function () { return typeof senderObj.address === 'function' ? senderObj.address() : senderObj.address; }, '');
    var name = safeStr(function () { return typeof senderObj.name === 'function' ? senderObj.name() : senderObj.name; }, '');
    return { name: name.trim(), address: addr.trim() };
  }

  function extractRecipientEntries(rcpts) {
    var list = safeArray(function () { return rcpts; });
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var ea = safe(function () { return list[i].emailAddress(); }, null);
      if (!ea) continue;
      var addr = safeStr(function () { return typeof ea.address === 'function' ? ea.address() : ea.address; }, '').trim();
      var name = safeStr(function () { return typeof ea.name === 'function' ? ea.name() : ea.name; }, '').trim();
      if (addr || name) out.push({ address: addr || name, name: name });
    }
    return out;
  }

  function normalizeThreadSubject(subject) {
    return String(subject || '')
      .trim()
      .replace(/^(?:(?:re|fw|fwd|回复|答复|转发)\\s*[:：]\\s*)+/i, '')
      .replace(/\\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function parseHeaders(rawHeaders) {
    if (!rawHeaders) return { messageId: '', references: [], threadIndexRoot: '', threadTopic: '' };
    var unfolded = String(rawHeaders).replace(/\\r?\\n[ \\t]+/g, ' ');
    var lines = unfolded.split(/\\r?\\n/);
    var messageId = '';
    var threadIndexRoot = '';
    var threadTopic = '';
    var refs = [];
    var seen = {};
    var inReplyTo = '';

    function pushTokens(val) {
      var tokens = val.match(/<[^>]+>/g) || val.split(/\\s+/);
      for (var t = 0; t < tokens.length; t++) {
        var tok = String(tokens[t] || '').trim();
        if (tok && !seen[tok]) {
          seen[tok] = true;
          refs.push(tok);
        }
      }
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var idx = line.indexOf(':');
      if (idx <= 0) continue;
      var k = line.slice(0, idx).trim().toLowerCase();
      var v = line.slice(idx + 1).trim();
      if (!v) continue;
      if (k === 'message-id' && !messageId) {
        var m = v.match(/<[^>]+>/);
        messageId = m ? m[0].trim() : v;
      } else if (k === 'references') {
        pushTokens(v);
      } else if (k === 'in-reply-to') {
        inReplyTo = inReplyTo ? (inReplyTo + ' ' + v) : v;
      } else if (k === 'thread-index' && !threadIndexRoot) {
        var compact = v.replace(/\\s+/g, '');
        if (compact.length >= 28) threadIndexRoot = compact.slice(0, 30);
      } else if (k === 'thread-topic' && !threadTopic) {
        threadTopic = v;
      }
    }
    if (inReplyTo) pushTokens(inReplyTo);
    return { messageId: messageId, references: refs, threadIndexRoot: threadIndexRoot, threadTopic: threadTopic };
  }

  function isInlineAttachment(name, contentType, bodyHtml) {
    if (!bodyHtml || !name) return false;
    var ct = String(contentType || '').toLowerCase();
    if (ct.indexOf('image/') !== 0) return false;
    var escaped = String(name).replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
    var re = new RegExp('cid:[^"\\'\\\\s>]*' + escaped, 'i');
    return re.test(bodyHtml);
  }

  function readAttachmentsMeta(msg, bodyHtml) {
    var rawAtts = safeArray(function () { return msg.attachments(); });
    var out = [];
    for (var i = 0; i < rawAtts.length; i++) {
      var att = rawAtts[i];
      var name = safeStr(function () { return att.name(); }, '');
      var contentType = safeStr(function () { return att.contentType(); }, 'application/octet-stream') || 'application/octet-stream';
      var fileSize = safeInt(function () { return att.fileSize(); });
      if (fileSize === null) fileSize = 0;
      out.push({
        index: i,
        name: name,
        size: fileSize,
        contentType: contentType,
        isInline: isInlineAttachment(name, contentType, bodyHtml),
        fingerprint: attFingerprint(name, contentType, fileSize)
      });
    }
    return out;
  }

  function prependReplyHtml(prefixHtml, existingHtml) {
    var prefix = String(prefixHtml || '');
    var existing = String(existingHtml || '');
    if (!existing.trim()) return prefix;
    var bodyMatch = existing.match(/<body\\b[^>]*>/i);
    if (bodyMatch && typeof bodyMatch.index === 'number') {
      var pos = bodyMatch.index + bodyMatch[0].length;
      return existing.slice(0, pos) + prefix + '<br/>' + existing.slice(pos);
    }
    return prefix + '<br/>' + existing;
  }

  function toArrayStrict(v) {
    if (!v) return [];
    if (Array.isArray(v)) return v;
    if (typeof v === 'object' && typeof v.length === 'number' && isFinite(v.length) && v.length >= 0) {
      var out = [];
      for (var i = 0; i < v.length; i++) out.push(v[i]);
      return out;
    }
    return [];
  }

  function extractOsaCode(err) {
    if (!err) return null;
    if (typeof err.errorNumber === 'number' && isFinite(err.errorNumber) && Math.floor(err.errorNumber) === err.errorNumber && err.errorNumber < 0) {
      return err.errorNumber;
    }
    var raw = String((err && err.message) ? err.message : err);
    var lines = raw.split(/\\r?\\n/);
    for (var i = lines.length - 1; i >= 0; i--) {
      var line = lines[i].trim();
      if (!line) continue;
      var mEnd = line.match(/\\((-\\d{3,6})\\)\\.?\\s*$/);
      if (mEnd) {
        var nEnd = Number(mEnd[1]);
        if (isFinite(nEnd) && Math.floor(nEnd) === nEnd && nEnd < 0) return nEnd;
      }
      var mHead = line.match(/^Error\\s+(-\\d{3,6})\\b/i);
      if (mHead) {
        var nHead = Number(mHead[1]);
        if (isFinite(nHead) && Math.floor(nHead) === nHead && nHead < 0) return nHead;
      }
    }
    if (/Not authorized to send Apple events/i.test(raw)) return -1743;
    if (/Application isn.?t running/i.test(raw)) return -600;
    if (/Application can.?t be found|Can.?t get application/i.test(raw)) return -10814;
    if (/AppleEvent handler failed|doesn.?t understand the .* message|Message not understood/i.test(raw)) return -1708;
    if (/AppleEvent timed out/i.test(raw)) return -1712;
    if (/User canceled/i.test(raw)) return -128;
    return null;
  }

  function isFatalOsaError(err) {
    var code = extractOsaCode(err);
    return code === -1743 || code === -1708 || code === -600 || code === -1712 || code === -10814 || code === -128;
  }

  function sanitizedOsaError(err, label) {
    if (err && err.__bridgeCode) return err;
    var osa = extractOsaCode(err);
    var msg = String(label || 'Outlook scripting error');
    if (osa !== null) msg = msg + ' (' + osa + ')';
    var wrapped = bridgeError('OSA_ERROR', msg);
    if (osa !== null) wrapped.errorNumber = osa;
    return wrapped;
  }

  function bindTargetAccount(app, targetEmail) {
    var isRunning;
    try {
      isRunning = Boolean(app.running());
    } catch (eRun) {
      throw sanitizedOsaError(eRun, 'failed to check Outlook state');
    }
    if (!isRunning) {
      throw bridgeError('OUTLOOK_NOT_RUNNING', 'Microsoft Outlook is not running');
    }
    var needle = String(targetEmail || '').trim().toLowerCase();
    if (!needle) {
      throw bridgeError('ACCOUNT_NOT_FOUND', 'missing target email');
    }
    var accounts;
    try {
      accounts = toArrayStrict(app.exchangeAccounts());
    } catch (e) {
      throw sanitizedOsaError(e, 'failed to list Exchange accounts');
    }
    var matches = [];
    for (var i = 0; i < accounts.length; i++) {
      var acc = accounts[i];
      var addrRaw = '';
      try {
        addrRaw = acc.emailAddress();
      } catch (eAddr) {
        if (isFatalOsaError(eAddr)) {
          throw sanitizedOsaError(eAddr, 'failed to read Exchange account address');
        }
        addrRaw = '';
      }
      var addr = (addrRaw === undefined || addrRaw === null) ? '' : String(addrRaw).trim().toLowerCase();
      if (addr === needle) {
        matches.push(acc);
      }
    }
    if (matches.length === 0) {
      throw bridgeError('ACCOUNT_NOT_FOUND', 'no matching Exchange account');
    }
    if (matches.length > 1) {
      throw bridgeError('ACCOUNT_AMBIGUOUS', 'multiple Exchange accounts match email');
    }
    var targetAccount = matches[0];
    var rawAccountId = null;
    try {
      rawAccountId = targetAccount.id();
    } catch (eAccId) {
      if (isFatalOsaError(eAccId)) {
        throw sanitizedOsaError(eAccId, 'failed to read Exchange account id');
      }
      rawAccountId = null;
    }
    var accountId = safeInt(function () { return rawAccountId; });
    if (accountId === null) {
      throw bridgeError('ACCOUNT_NOT_FOUND', 'invalid target account id');
    }
    return { account: targetAccount, accountId: accountId };
  }

  function collectAccountFolders(targetAccount, accountId, opts) {
    var includeCounts = Boolean(opts && opts.includeCounts);
    var rootFolder = safe(function () { return targetAccount.rootFolder(); }, null);
    var rootFolderId = rootFolder ? safeInt(function () { return rootFolder.id(); }) : null;

    var specialObjs = {
      inbox: safe(function () { return targetAccount.inbox(); }, null),
      drafts: safe(function () { return targetAccount.drafts(); }, null),
      sentItems: safe(function () { return targetAccount.sentItems(); }, null),
      deletedItems: safe(function () { return targetAccount.deletedItems(); }, null),
      junkMail: safe(function () { return targetAccount.junkMail(); }, null),
      outbox: safe(function () { return targetAccount.outbox(); }, null)
    };
    var specialFolderIds = {
      inbox: specialObjs.inbox ? safeInt(function () { return specialObjs.inbox.id(); }) : null,
      drafts: specialObjs.drafts ? safeInt(function () { return specialObjs.drafts.id(); }) : null,
      sentItems: specialObjs.sentItems ? safeInt(function () { return specialObjs.sentItems.id(); }) : null,
      deletedItems: specialObjs.deletedItems ? safeInt(function () { return specialObjs.deletedItems.id(); }) : null,
      junkMail: specialObjs.junkMail ? safeInt(function () { return specialObjs.junkMail.id(); }) : null,
      outbox: specialObjs.outbox ? safeInt(function () { return specialObjs.outbox.id(); }) : null
    };

    var queue = [];
    var initial = safeArray(function () { return targetAccount.mailFolders(); });
    for (var i = 0; i < initial.length; i++) queue.push(initial[i]);
    if (rootFolder) {
      var rootChildren = safeArray(function () { return rootFolder.mailFolders(); });
      for (var j = 0; j < rootChildren.length; j++) queue.push(rootChildren[j]);
    }
    var specialKeys = ['inbox', 'drafts', 'sentItems', 'deletedItems', 'junkMail', 'outbox'];
    for (var k = 0; k < specialKeys.length; k++) {
      if (specialObjs[specialKeys[k]]) queue.push(specialObjs[specialKeys[k]]);
    }

    var visited = {};
    var folderObjById = {};
    var rawFolders = [];

    while (queue.length > 0) {
      var f = queue.shift();
      if (!f) continue;
      var fid = safeInt(function () { return f.id(); });
      if (fid === null || visited[fid]) continue;
      visited[fid] = true;

      var facc = safeInt(function () { return f.account().id(); });
      if (facc !== accountId) {
        rawFolders.push({
          localId: fid,
          parentLocalId: null,
          accountId: facc,
          name: ''
        });
        continue;
      }

      folderObjById[fid] = f;
      if (rootFolderId === null || fid !== rootFolderId) {
        var fname = safeStr(function () { return f.name(); }, '');
        var parentLocalId = safeInt(function () { return f.container().id(); });
        var folderEntry = {
          localId: fid,
          parentLocalId: parentLocalId,
          accountId: facc,
          name: fname
        };
        if (includeCounts) {
          var uc = safeInt(function () { return f.unreadCount(); });
          var tc = safeArray(function () { return f.messages.id(); }).length;
          folderEntry.unreadCount = uc !== null ? uc : 0;
          folderEntry.totalCount = tc;
        }
        rawFolders.push(folderEntry);
      }

      var children = safeArray(function () { return f.mailFolders(); });
      for (var c = 0; c < children.length; c++) queue.push(children[c]);
    }

    return {
      accountId: accountId,
      rootFolderId: rootFolderId,
      specialFolderIds: specialFolderIds,
      specialObjs: specialObjs,
      rawFolders: rawFolders,
      folderObjById: folderObjById
    };
  }

  function findFolderByLocalId(app, targetAccount, accountId, folderLocalId) {
    var targetId = Number(folderLocalId);
    // Fast path 1: account.mailFolders.byId
    var candidate = safe(function () { return targetAccount.mailFolders.byId(targetId); }, null);
    if (candidate && safeInt(function () { return candidate.id(); }) === targetId) {
      var acc1 = safeInt(function () { return candidate.account().id(); });
      if (acc1 !== accountId) throw bridgeError('CROSS_ACCOUNT', 'folder belongs to another account');
      return candidate;
    }
    // Fast path 2: app.mailFolders.byId with strict account verification
    var candidate2 = safe(function () { return app.mailFolders.byId(targetId); }, null);
    if (candidate2 && safeInt(function () { return candidate2.id(); }) === targetId) {
      var acc2 = safeInt(function () { return candidate2.account().id(); });
      if (acc2 !== accountId) throw bridgeError('CROSS_ACCOUNT', 'folder belongs to another account');
      return candidate2;
    }
    // Fallback: recursive walk under targetAccount
    var walked = collectAccountFolders(targetAccount, accountId);
    if (walked.folderObjById[targetId]) return walked.folderObjById[targetId];
    throw bridgeError('FOLDER_NOT_FOUND', 'folder not found');
  }

  function resolveMessageFromCollection(collection, localId) {
    var spec = safe(function () { return collection.byId(localId); }, null);
    if (!spec) return null;
    var resolved = typeof spec === 'function' ? safe(function () { return spec(); }, spec) : spec;
    var gotId = safeInt(function () { return resolved.id(); });
    return gotId === localId ? resolved : null;
  }

  function locateMessageStrict(app, targetAccount, accountId, req) {
    var msgLocalId = Number(req.messageLocalId);
    var hintFolderId = req.folderLocalId !== undefined && req.folderLocalId !== null ? Number(req.folderLocalId) : null;
    var msg = null;

    if (hintFolderId !== null) {
      var hintFolder = safe(function () { return findFolderByLocalId(app, targetAccount, accountId, hintFolderId); }, null);
      if (hintFolder) {
        msg = resolveMessageFromCollection(hintFolder.messages, msgLocalId);
      }
    }
    if (!msg) {
      msg = resolveMessageFromCollection(app.messages, msgLocalId);
    }
    if (!msg) {
      throw bridgeError('ITEM_NOT_FOUND', 'message not found');
    }

    var liveAccountId = safeInt(function () { return msg.account().id(); });
    if (liveAccountId !== accountId) {
      throw bridgeError('CROSS_ACCOUNT', 'message belongs to another account');
    }
    var liveFolderId = safeInt(function () { return msg.folder().id(); });
    if (liveFolderId === null) {
      throw bridgeError('FOLDER_UNSAFE', 'cannot determine message folder', 'unknown_folder');
    }

    var liveExchangeId = safeStr(function () { return msg.exchangeId(); }, '');
    if (req.expectedExchangeIdHash && liveExchangeId) {
      if (hashExchangeId(liveExchangeId) !== req.expectedExchangeIdHash) {
        throw bridgeError('ITEM_NOT_FOUND', 'message exchangeId mismatch');
      }
    }

    return {
      msg: msg,
      liveFolderId: liveFolderId,
      liveExchangeId: liveExchangeId
    };
  }

  function isDraftMessage(msg, liveFolderId, draftsLocalId) {
    var cls = safeStr(function () { return String(msg.class()); }, '').toLowerCase();
    var isIncoming = cls === 'incoming message' || cls === 'incomingmessage' || cls === 'meeting message' || cls === 'meetingmessage';
    var isOutgoing = cls === 'outgoing message' || cls === 'outgoingmessage' || cls === 'outm';
    var wasSent = safe(function () { return msg.wasSent(); }, null);
    var inDrafts = draftsLocalId !== null && liveFolderId === draftsLocalId;
    if (isIncoming) return false;
    if (inDrafts) return wasSent !== true;
    return isOutgoing && wasSent === false;
  }

  function checkLiveFolderPermission(liveFolderId, req) {
    var unsafeIds = Array.isArray(req.unsafeFolderLocalIds) ? req.unsafeFolderLocalIds : [];
    for (var u = 0; u < unsafeIds.length; u++) {
      if (Number(unsafeIds[u]) === liveFolderId) {
        throw bridgeError('FOLDER_UNSAFE', 'folder is unsafe');
      }
    }
    var deniedIds = Array.isArray(req.deniedFolderLocalIds) ? req.deniedFolderLocalIds : [];
    for (var d = 0; d < deniedIds.length; d++) {
      if (Number(deniedIds[d]) === liveFolderId) {
        throw bridgeError('FOLDER_DENIED', 'folder is denied by ACL');
      }
    }
    if (Array.isArray(req.allowedFolderLocalIds)) {
      var found = false;
      for (var a = 0; a < req.allowedFolderLocalIds.length; a++) {
        if (Number(req.allowedFolderLocalIds[a]) === liveFolderId) {
          found = true;
          break;
        }
      }
      if (!found) {
        return { needsFolderRecheck: true, liveFolderId: liveFolderId };
      }
    }
    return { needsFolderRecheck: false, liveFolderId: liveFolderId };
  }

  function buildDetailRecord(msg, accountId, liveFolderId, draftsLocalId) {
    if (safe(function () { return msg.isPartiallyDownloaded(); }, false) === true) {
      throw bridgeError('PARTIALLY_DOWNLOADED', 'message is partially downloaded');
    }
    var hasHtml = safe(function () { return Boolean(msg.hasHtml()); }, false);
    var bodyHtml = hasHtml ? safeStr(function () { return msg.content(); }, '') : null;
    var bodyText = safeStr(function () { return msg.plainTextContent(); }, '');
    if (!bodyText && !hasHtml) {
      bodyText = safeStr(function () { return msg.content(); }, '');
    }
    var headersRaw = safeStr(function () { return msg.headers(); }, '');
    var hdr = parseHeaders(headersRaw);
    var sender = extractSenderInfo(safe(function () { return msg.sender(); }, null));
    var toList = extractRecipientEntries(safeArray(function () { return msg.toRecipients(); })).map(function (r) { return r.address; });
    var ccList = extractRecipientEntries(safeArray(function () { return msg.ccRecipients(); })).map(function (r) { return r.address; });
    var atts = readAttachmentsMeta(msg, bodyHtml || '');
    var modMs = toTimeMs(safe(function () { return msg.modificationDate(); }, null));
    var recvIso = toIso(safe(function () { return msg.timeReceived(); }, null), modMs);
    var sentRaw = safe(function () { return msg.timeSent(); }, null);
    var sentIso = sentRaw ? toIso(sentRaw, modMs) : recvIso;

    return {
      accountId: accountId,
      folderLocalId: liveFolderId,
      messageLocalId: safeInt(function () { return msg.id(); }),
      exchangeId: safeStr(function () { return msg.exchangeId(); }, ''),
      nativeConv: {
        cid: safeInt(function () { return msg.conversationId(); }),
        tid: safeInt(function () { return msg.threadId(); }),
        guid: safeStr(function () { return msg.localThreadGuid(); }, ''),
        tidx: hdr.threadIndexRoot,
        mid: hdr.messageId,
        refs: hdr.references,
        subj: normalizeThreadSubject(safeStr(function () { return msg.subject(); }, ''))
      },
      from: sender.address || sender.name,
      to: toList,
      cc: ccList,
      subject: safeStr(function () { return msg.subject(); }, ''),
      bodyText: bodyText,
      bodyHtml: bodyHtml,
      receivedTime: recvIso,
      sentTime: sentIso,
      isRead: Boolean(safe(function () { return msg.isRead(); }, false)),
      isDraft: isDraftMessage(msg, liveFolderId, draftsLocalId),
      isFlagged: isFlaggedStatus(safe(function () { return msg.todoFlag(); }, '')),
      importance: normalizePriority(safe(function () { return msg.priority(); }, '')),
      categories: readMessageCategories(msg),
      hasAttachments: atts.length > 0,
      messageId: hdr.messageId,
      references: hdr.references,
      attachments: atts
    };
  }

  function clearRecipients(app, list) {
    for (var i = list.length - 1; i >= 0; i--) {
      app.delete(list[i]);
    }
  }

  function addRecipients(app, draft, kind, entries) {
    for (var i = 0; i < entries.length; i++) {
      var rec = entries[i];
      var props = rec.name ? { name: rec.name, address: rec.address } : { address: rec.address };
      if (kind === 'to') {
        draft.toRecipients.push(app.ToRecipient({ emailAddress: props }));
      } else if (kind === 'cc') {
        draft.ccRecipients.push(app.CcRecipient({ emailAddress: props }));
      } else if (kind === 'bcc') {
        draft.bccRecipients.push(app.BccRecipient({ emailAddress: props }));
      }
    }
  }

  function attachFilesToDraft(app, draft, filePaths) {
    if (!Array.isArray(filePaths) || filePaths.length === 0) return;
    for (var i = 0; i < filePaths.length; i++) {
      var fp = String(filePaths[i] || '');
      if (!fp) continue;
      draft.attachments.push(app.Attachment({ file: Path(fp) }));
    }
  }

  function removeDraftAttachments(app, draft, specs) {
    if (!Array.isArray(specs) || specs.length === 0) return;
    var rawAtts = safeArray(function () { return draft.attachments(); });
    var entries = [];
    for (var i = 0; i < rawAtts.length; i++) {
      var att = rawAtts[i];
      var name = safeStr(function () { return att.name(); }, '');
      var contentType = safeStr(function () { return att.contentType(); }, 'application/octet-stream') || 'application/octet-stream';
      var fileSize = safeInt(function () { return att.fileSize(); });
      if (fileSize === null) fileSize = 0;
      entries.push({
        att: att,
        index: i,
        fingerprint: attFingerprint(name, contentType, fileSize),
        selected: false
      });
    }
    var toDelete = [];
    for (var s = 0; s < specs.length; s++) {
      var spec = specs[s] || {};
      var idx = Number(spec.index);
      var fp = String(spec.fingerprint || '');
      var matched = null;
      if (idx >= 0 && idx < entries.length && !entries[idx].selected && entries[idx].fingerprint === fp) {
        matched = entries[idx];
      } else {
        var fpMatches = [];
        for (var j = 0; j < entries.length; j++) {
          if (!entries[j].selected && entries[j].fingerprint === fp) {
            fpMatches.push(entries[j]);
          }
        }
        if (fpMatches.length === 1) {
          matched = fpMatches[0];
        }
      }
      if (!matched) {
        throw bridgeError('ATT_NOT_FOUND', 'draft attachment not found');
      }
      matched.selected = true;
      toDelete.push(matched.att);
    }
    for (var d = 0; d < toDelete.length; d++) {
      app.delete(toDelete[d]);
    }
  }

  function isObjCNil(obj) {
    if (obj === null || obj === undefined) return true;
    if (typeof obj.isNil === 'function') {
      try {
        return Boolean(obj.isNil());
      } catch (_e) {
        return false;
      }
    }
    return false;
  }

  function writeUtf8ToPrecreatedFile(filePath, text, maxBytes) {
    if (!filePath || typeof filePath !== 'string') {
      throw bridgeError('WRITE_FAILED', 'cannot open output file');
    }
    var strText = String(text === undefined || text === null ? '' : text);
    var nsStr = $.NSString.stringWithString(strText);
    if (isObjCNil(nsStr)) {
      throw bridgeError('WRITE_FAILED', 'cannot encode utf8 payload');
    }
    var data = nsStr.dataUsingEncoding($.NSUTF8StringEncoding);
    if (isObjCNil(data)) {
      throw bridgeError('WRITE_FAILED', 'cannot encode utf8 payload');
    }
    var byteLength = Number(data.length);
    if (!isFinite(byteLength) || byteLength < 0) {
      throw bridgeError('WRITE_FAILED', 'invalid utf8 payload length');
    }
    if (typeof maxBytes === 'number' && maxBytes > 0 && byteLength > maxBytes) {
      throw bridgeError('MIME_TOO_LARGE', 'mime exceeds size limit');
    }
    var handle = $.NSFileHandle.fileHandleForWritingAtPath(filePath);
    if (isObjCNil(handle)) {
      throw bridgeError('WRITE_FAILED', 'cannot open output file');
    }
    var writeErr = null;
    try {
      handle.truncateFileAtOffset(0);
      handle.writeData(data);
    } catch (err) {
      writeErr = err;
    } finally {
      try {
        // JXA invokes 0-arg ObjC -[NSFileHandle closeFile] via property access (not a function call).
        void handle.closeFile;
      } catch (closeErr) {
        if (!writeErr) {
          writeErr = closeErr;
        }
      }
    }
    if (writeErr) {
      if (writeErr.__bridgeCode) throw writeErr;
      throw bridgeError('WRITE_FAILED', 'failed to write output file');
    }
    return byteLength;
  }

  function applyNarrowWhose(folder, filter, skipReceivedDateWhose) {
    var base = folder && folder.messages;
    if (!base || typeof base.id !== 'function') {
      throw bridgeError('OSA_ERROR', 'failed to enumerate folder messages');
    }
    var fullClauses = { isPartiallyDownloaded: false };
    var hasFull = true;
    var scalarClauses = {};
    var scalarCount = 0;

    if (filter.subject) {
      fullClauses.subject = { _contains: filter.subject };
      scalarClauses.subject = { _contains: filter.subject };
      scalarCount++;
    }
    if (!filter.unreadOrImportant && filter.unreadOnly) {
      fullClauses.isRead = false;
      scalarClauses.isRead = false;
      scalarCount++;
    }
    if (!filter.unreadOrImportant && filter.importantOnly) {
      fullClauses.priority = 'priority high';
      scalarClauses.priority = 'priority high';
      scalarCount++;
    }
    if (!skipReceivedDateWhose) {
      if (typeof filter.sinceMs === 'number' && isFinite(filter.sinceMs)) {
        fullClauses.timeReceived = { _greaterThanEquals: new Date(filter.sinceMs) };
      }
      if (typeof filter.untilMs === 'number' && isFinite(filter.untilMs)) {
        if (fullClauses.timeReceived) {
          fullClauses = {
            _and: [
              fullClauses,
              { timeReceived: { _lessThanEquals: new Date(filter.untilMs) } }
            ]
          };
        } else {
          fullClauses.timeReceived = { _lessThanEquals: new Date(filter.untilMs) };
        }
      }
    }

    function probeIdsStrict(ref) {
      var raw = ref.id();
      if (Array.isArray(raw)) return raw;
      if (raw && typeof raw === 'object' && typeof raw.length === 'number' && isFinite(raw.length) && raw.length >= 0) {
        var out = [];
        for (var i = 0; i < raw.length; i++) out.push(raw[i]);
        return out;
      }
      throw bridgeError('OSA_ERROR', 'invalid message id enumeration result');
    }

    if (hasFull && typeof base.whose === 'function') {
      try {
        var r1 = base.whose(fullClauses);
        // Probe .id() directly so Outlook predicate failures fall back while genuine [] returns cleanly
        var ids1 = probeIdsStrict(r1);
        return { ref: r1, ids: ids1 };
      } catch (e1) {
        if (isFatalOsaError(e1)) {
          throw sanitizedOsaError(e1, 'failed to query folder messages');
        }
      }
    }
    if (scalarCount > 0 && typeof base.whose === 'function') {
      try {
        var r2 = base.whose(scalarClauses);
        var ids2 = probeIdsStrict(r2);
        return { ref: r2, ids: ids2 };
      } catch (e2) {
        if (isFatalOsaError(e2)) {
          throw sanitizedOsaError(e2, 'failed to query folder messages');
        }
      }
    }
    try {
      return { ref: base, ids: probeIdsStrict(base) };
    } catch (eBase) {
      throw sanitizedOsaError(eBase, 'failed to enumerate folder messages');
    }
  }

  function handleListFolders(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var collected = collectAccountFolders(bound.account, bound.accountId, {
      includeCounts: Boolean(req.includeCounts)
    });
    return {
      accountId: collected.accountId,
      rootFolderId: collected.rootFolderId,
      specialFolderIds: collected.specialFolderIds,
      rawFolders: collected.rawFolders
    };
  }

  function handleCreateFolder(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var parentLocalId = Number(req.parentFolderLocalId);
    var parentFolder = findFolderByLocalId(app, bound.account, bound.accountId, parentLocalId);
    var perm = checkLiveFolderPermission(parentLocalId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: parentLocalId };
    }

    var rawName = String(req.folderName || '');
    var trimmedName = rawName.trim();
    if (!trimmedName || trimmedName === '.' || trimmedName === '..' || /[/\\\0\x00-\x1f\x7f]/.test(rawName)) {
      throw bridgeError('INTERNAL_ERROR', 'invalid folder name');
    }

    var existingChildren = safeArray(function () { return parentFolder.mailFolders(); });
    var lowerTarget = trimmedName.toLowerCase();
    var beforeIds = {};
    for (var i = 0; i < existingChildren.length; i++) {
      var child = existingChildren[i];
      var cid = safeInt(function () { return child.id(); });
      if (cid !== null) beforeIds[cid] = true;
      var cname = safeStr(function () { return child.name(); }, '').trim().toLowerCase();
      if (cname === lowerTarget) {
        throw bridgeError('FOLDER_ALREADY_EXISTS', 'folder already exists');
      }
    }

    var created = parentFolder.mailFolders.push(app.MailFolder({ name: trimmedName }));
    var createdProxy = (created && typeof created.id === 'function') ? created : null;
    var createdId = createdProxy ? safeInt(function () { return createdProxy.id(); }) : null;
    if (createdId === null) {
      var afterChildren = safeArray(function () { return parentFolder.mailFolders(); });
      for (var j = 0; j < afterChildren.length; j++) {
        var ac = afterChildren[j];
        var aid = safeInt(function () { return ac.id(); });
        var aname = safeStr(function () { return ac.name(); }, '').trim().toLowerCase();
        if (aid !== null && !beforeIds[aid] && aname === lowerTarget) {
          createdProxy = ac;
          createdId = aid;
          break;
        }
      }
    }
    if (!createdProxy || createdId === null) {
      throw bridgeError('FOLDER_NOT_FOUND', 'created folder not found');
    }
    var createdAccId = safeInt(function () { return createdProxy.account().id(); });
    if (createdAccId !== bound.accountId) {
      throw bridgeError('CROSS_ACCOUNT', 'created folder account mismatch');
    }
    return {
      accountId: bound.accountId,
      folderLocalId: createdId,
      name: safeStr(function () { return createdProxy.name(); }, trimmedName)
    };
  }

  function handleFindItems(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var folderLocalId = Number(req.folderLocalId);
    var folder = findFolderByLocalId(app, bound.account, bound.accountId, folderLocalId);
    var draftsObj = safe(function () { return bound.account.drafts(); }, null);
    var draftsLocalId = draftsObj ? safeInt(function () { return draftsObj.id(); }) : null;
    var sentObj = safe(function () { return bound.account.sentItems(); }, null);
    var sentLocalId = sentObj ? safeInt(function () { return sentObj.id(); }) : null;
    var filter = req.filter || {};
    var limit = Math.max(1, Number(filter.limit || 20));

    var skipDateWhose = (draftsLocalId !== null && folderLocalId === draftsLocalId) ||
      (sentLocalId !== null && folderLocalId === sentLocalId);
    var narrowed = applyNarrowWhose(folder, filter, skipDateWhose);
    var ref = narrowed.ref;
    var ids = narrowed.ids;
    if (ids.length === 0) {
      return { items: [], total: 0 };
    }

    var partials = safeArray(function () { return ref.isPartiallyDownloaded(); });
    var recvTimes = safeArray(function () { return ref.timeReceived(); });
    var isReads = safeArray(function () { return ref.isRead(); });
    var priorities = safeArray(function () { return ref.priority(); });
    var subjects = safeArray(function () { return ref.subject(); });
    var needSenders = Boolean(filter.from || filter.query);
    var senders = needSenders ? safeArray(function () { return ref.sender(); }) : null;
    var sentTimes = null;
    var modDates = null;

    var subjectNeedle = filter.subject ? String(filter.subject).toLowerCase() : '';
    var fromNeedle = filter.from ? String(filter.from).toLowerCase() : '';
    var queryNeedle = filter.query ? String(filter.query).toLowerCase() : '';
    var toNeedle = filter.to ? String(filter.to).toLowerCase() : '';
    var ccNeedle = filter.cc ? String(filter.cc).toLowerCase() : '';

    var candidates = [];
    for (var i = 0; i < ids.length; i++) {
      var idVal = Number(ids[i]);
      if (!isFinite(idVal)) continue;
      if (partials[i] === true) continue;

      var tMs = toTimeMs(recvTimes[i]);
      if (tMs === null) {
        if (sentTimes === null) sentTimes = safeArray(function () { return ref.timeSent(); });
        tMs = toTimeMs(sentTimes[i]);
      }
      if (tMs === null) {
        if (modDates === null) modDates = safeArray(function () { return ref.modificationDate(); });
        tMs = toTimeMs(modDates[i]);
        if (tMs === null) tMs = 0;
      }
      if (typeof filter.sinceMs === 'number' && isFinite(filter.sinceMs) && tMs < filter.sinceMs) continue;
      if (typeof filter.untilMs === 'number' && isFinite(filter.untilMs) && tMs > filter.untilMs) continue;

      var isReadVal = Boolean(isReads[i]);
      var impVal = normalizePriority(priorities[i]);
      if (filter.unreadOrImportant) {
        if (isReadVal && impVal !== 'high') continue;
      } else {
        if (filter.unreadOnly && isReadVal) continue;
        if (filter.importantOnly && impVal !== 'high') continue;
      }

      var subjStr = String(subjects[i] || '');
      if (subjectNeedle && subjStr.toLowerCase().indexOf(subjectNeedle) === -1) continue;

      var senderInfo = senders ? extractSenderInfo(senders[i]) : null;
      if (fromNeedle) {
        var fromHay = ((senderInfo ? senderInfo.address : '') + ' ' + (senderInfo ? senderInfo.name : '')).toLowerCase();
        if (fromHay.indexOf(fromNeedle) === -1) continue;
      }

      candidates.push({
        id: idVal,
        timeMs: tMs,
        subject: subjStr,
        isRead: isReadVal,
        importance: impVal,
        sender: senderInfo
      });
    }

    candidates.sort(function (a, b) {
      return (b.timeMs - a.timeMs) || (b.id - a.id);
    });

    if (queryNeedle && candidates.length > 0) {
      var bodyHitSet = null;
      try {
        var bodyHitIds = folder.messages.whose({ plainTextContent: { _contains: filter.query } }).id();
        bodyHitSet = {};
        var arrHits = safeArray(function () { return bodyHitIds; });
        for (var h = 0; h < arrHits.length; h++) {
          bodyHitSet[Number(arrHits[h])] = true;
        }
      } catch (_eBody) {
        bodyHitSet = null;
      }

      var queryMatched = [];
      var fallbackReads = 0;
      var maxFallbackReads = Math.max(limit * 10, 500);
      for (var q = 0; q < candidates.length; q++) {
        var cand = candidates[q];
        var sAddr = cand.sender ? cand.sender.address : '';
        var sName = cand.sender ? cand.sender.name : '';
        if (
          cand.subject.toLowerCase().indexOf(queryNeedle) !== -1 ||
          sAddr.toLowerCase().indexOf(queryNeedle) !== -1 ||
          sName.toLowerCase().indexOf(queryNeedle) !== -1
        ) {
          queryMatched.push(cand);
          continue;
        }
        if (bodyHitSet !== null) {
          if (bodyHitSet[cand.id]) queryMatched.push(cand);
          continue;
        }
        if (fallbackReads >= maxFallbackReads) break;
        fallbackReads++;
        var qMsg = resolveMessageFromCollection(folder.messages, cand.id);
        if (!qMsg) continue;
        var qPlain = safeStr(function () { return qMsg.plainTextContent(); }, '');
        if (qPlain.toLowerCase().indexOf(queryNeedle) !== -1) {
          queryMatched.push(cand);
        } else if (!qPlain) {
          var qHtml = safeStr(function () { return qMsg.content(); }, '');
          if (qHtml.toLowerCase().indexOf(queryNeedle) !== -1) {
            queryMatched.push(cand);
          }
        }
      }
      candidates = queryMatched;
    }

    var needHeavyFilter = Boolean(toNeedle || ccNeedle || filter.hasAttachments === true);
    var selected = [];
    var total = 0;

    if (!needHeavyFilter) {
      total = candidates.length;
      selected = candidates.slice(0, limit);
    } else {
      var inspected = 0;
      var scanCap = Math.max(limit * 10, 500);
      for (var m = 0; m < candidates.length; m++) {
        var cItem = candidates[m];
        if (selected.length >= limit && candidates.length > 250 && inspected >= scanCap) {
          break;
        }
        inspected++;
        var msgObj = resolveMessageFromCollection(folder.messages, cItem.id);
        if (!msgObj) continue;

        var attList = null;
        if (filter.hasAttachments === true) {
          attList = safeArray(function () { return msgObj.attachments(); });
          if (attList.length === 0) continue;
        }

        var toRecs = null;
        if (toNeedle) {
          toRecs = extractRecipientEntries(safeArray(function () { return msgObj.toRecipients(); }));
          var toHit = false;
          for (var ti = 0; ti < toRecs.length; ti++) {
            var toHay = (toRecs[ti].address + ' ' + toRecs[ti].name).toLowerCase();
            if (toHay.indexOf(toNeedle) !== -1) { toHit = true; break; }
          }
          if (!toHit) continue;
        }

        var ccRecs = null;
        if (ccNeedle) {
          ccRecs = extractRecipientEntries(safeArray(function () { return msgObj.ccRecipients(); }));
          var ccHit = false;
          for (var ci = 0; ci < ccRecs.length; ci++) {
            var ccHay = (ccRecs[ci].address + ' ' + ccRecs[ci].name).toLowerCase();
            if (ccHay.indexOf(ccNeedle) !== -1) { ccHit = true; break; }
          }
          if (!ccHit) continue;
        }

        total++;
        if (selected.length < limit) {
          cItem.__msg = msgObj;
          cItem.__toRecs = toRecs;
          cItem.__ccRecs = ccRecs;
          cItem.__hasAtt = attList !== null ? (attList.length > 0) : null;
          selected.push(cItem);
        }
      }
    }

    var includeSnippet = filter.includeSnippet !== false;
    var hydrated = [];
    for (var s = 0; s < selected.length; s++) {
      var sel = selected[s];
      var msgRef = sel.__msg || resolveMessageFromCollection(folder.messages, sel.id);
      if (!msgRef) continue;
      var sInfo = sel.sender || extractSenderInfo(safe(function () { return msgRef.sender(); }, null));
      var toAddrs = (sel.__toRecs || extractRecipientEntries(safeArray(function () { return msgRef.toRecipients(); }))).map(function (r) { return r.address; });
      var ccAddrs = (sel.__ccRecs || extractRecipientEntries(safeArray(function () { return msgRef.ccRecipients(); }))).map(function (r) { return r.address; });
      var hasAtt = sel.__hasAtt !== null && sel.__hasAtt !== undefined
        ? sel.__hasAtt
        : (safeArray(function () { return msgRef.attachments(); }).length > 0);
      var bodyText = '';
      var bodyHtml = null;
      if (includeSnippet) {
        bodyText = safeStr(function () { return msgRef.plainTextContent(); }, '').slice(0, 600);
        if (!bodyText && safe(function () { return Boolean(msgRef.hasHtml()); }, false)) {
          bodyHtml = safeStr(function () { return msgRef.content(); }, '').slice(0, 4000);
        }
      }
      var sentRaw = safe(function () { return msgRef.timeSent(); }, null);
      var recvIso = toIso(sel.timeMs);
      var sentIso = sentRaw ? toIso(sentRaw, sel.timeMs) : recvIso;

      hydrated.push({
        accountId: bound.accountId,
        folderLocalId: folderLocalId,
        messageLocalId: sel.id,
        exchangeId: safeStr(function () { return msgRef.exchangeId(); }, ''),
        nativeConv: {
          cid: safeInt(function () { return msgRef.conversationId(); }),
          tid: safeInt(function () { return msgRef.threadId(); }),
          guid: safeStr(function () { return msgRef.localThreadGuid(); }, ''),
          subj: normalizeThreadSubject(sel.subject)
        },
        from: sInfo.address || sInfo.name,
        to: toAddrs,
        cc: ccAddrs,
        subject: sel.subject,
        bodyText: bodyText,
        bodyHtml: bodyHtml,
        receivedTime: recvIso,
        sentTime: sentIso,
        isRead: sel.isRead,
        isDraft: isDraftMessage(msgRef, folderLocalId, draftsLocalId),
        isFlagged: isFlaggedStatus(safe(function () { return msgRef.todoFlag(); }, '')),
        importance: sel.importance,
        categories: readMessageCategories(msgRef),
        hasAttachments: hasAtt
      });
    }

    return { items: hydrated, total: total };
  }

  function handleListFolderItemsPage(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var folderLocalId = Number(req.folderLocalId);
    var folder = findFolderByLocalId(app, bound.account, bound.accountId, folderLocalId);
    var offset = Math.max(0, Math.floor(Number(req.offset || 0)));
    var pageSize = Math.max(1, Math.floor(Number(req.pageSize || 100)));
    var sinceMs = (typeof req.sinceMs === 'number' && isFinite(req.sinceMs)) ? req.sinceMs : null;

    var draftsObj = safe(function () { return bound.account.drafts(); }, null);
    var draftsLocalId = draftsObj ? safeInt(function () { return draftsObj.id(); }) : null;
    var sentObj = safe(function () { return bound.account.sentItems(); }, null);
    var sentLocalId = sentObj ? safeInt(function () { return sentObj.id(); }) : null;
    var skipDateWhose = (draftsLocalId !== null && folderLocalId === draftsLocalId) ||
      (sentLocalId !== null && folderLocalId === sentLocalId);
    var narrowed = applyNarrowWhose(folder, { sinceMs: sinceMs }, skipDateWhose);
    var ref = narrowed.ref;
    var ids = narrowed.ids;
    if (ids.length === 0) {
      return { items: [], moreAvailable: false, nextOffset: offset, totalCount: 0 };
    }

    var partials = safeArray(function () { return ref.isPartiallyDownloaded(); });
    var recvTimes = safeArray(function () { return ref.timeReceived(); });
    var subjects = safeArray(function () { return ref.subject(); });
    var sentTimes = null;
    var modDates = null;

    var candidates = [];
    for (var i = 0; i < ids.length; i++) {
      var idVal = Number(ids[i]);
      if (!isFinite(idVal)) continue;
      if (partials[i] === true) continue;
      var tMs = toTimeMs(recvTimes[i]);
      if (tMs === null) {
        if (sentTimes === null) sentTimes = safeArray(function () { return ref.timeSent(); });
        tMs = toTimeMs(sentTimes[i]);
      }
      if (tMs === null) {
        if (modDates === null) modDates = safeArray(function () { return ref.modificationDate(); });
        tMs = toTimeMs(modDates[i]);
        if (tMs === null) tMs = 0;
      }
      if (sinceMs !== null && tMs < sinceMs) continue;
      candidates.push({ id: idVal, timeMs: tMs, subject: String(subjects[i] || '') });
    }

    candidates.sort(function (a, b) {
      return (b.timeMs - a.timeMs) || (b.id - a.id);
    });

    var totalCount = candidates.length;
    var slice = candidates.slice(offset, offset + pageSize);
    var items = [];
    for (var s = 0; s < slice.length; s++) {
      var entry = slice[s];
      var msg = resolveMessageFromCollection(folder.messages, entry.id);
      if (!msg) continue;
      var headersRaw = safeStr(function () { return msg.headers(); }, '');
      var hdr = parseHeaders(headersRaw);
      var atts = safeArray(function () { return msg.attachments(); });
      var attBytes = 0;
      for (var a = 0; a < atts.length; a++) {
        var sz = safeInt(function () { return atts[a].fileSize(); });
        if (sz !== null) attBytes += sz;
      }
      items.push({
        accountId: bound.accountId,
        folderLocalId: folderLocalId,
        messageLocalId: entry.id,
        exchangeId: safeStr(function () { return msg.exchangeId(); }, ''),
        subject: entry.subject,
        receivedTime: toIso(entry.timeMs),
        internetMessageId: hdr.messageId,
        size: utf8Bytes(headersRaw).length + attBytes
      });
    }

    var nextOffset = offset + slice.length;
    return {
      items: items,
      moreAvailable: nextOffset < totalCount,
      nextOffset: nextOffset,
      totalCount: totalCount
    };
  }

  function handleGetItem(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var draftsObj = safe(function () { return bound.account.drafts(); }, null);
    var draftsLocalId = draftsObj ? safeInt(function () { return draftsObj.id(); }) : null;
    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    var perm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    return buildDetailRecord(loc.msg, bound.accountId, loc.liveFolderId, draftsLocalId);
  }

  function handleGetItemExportMeta(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    var perm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    if (safe(function () { return loc.msg.isPartiallyDownloaded(); }, false) === true) {
      throw bridgeError('PARTIALLY_DOWNLOADED', 'message is partially downloaded');
    }
    var headersRaw = safeStr(function () { return loc.msg.headers(); }, '');
    var hdr = parseHeaders(headersRaw);
    var rawAtts = safeArray(function () { return loc.msg.attachments(); });
    var htmlForInline = '';
    if (rawAtts.length > 0 && safe(function () { return Boolean(loc.msg.hasHtml()); }, false)) {
      htmlForInline = safeStr(function () { return loc.msg.content(); }, '');
    }
    var atts = readAttachmentsMeta(loc.msg, htmlForInline);
    var attBytes = 0;
    for (var i = 0; i < atts.length; i++) attBytes += atts[i].size;
    var modMs = toTimeMs(safe(function () { return loc.msg.modificationDate(); }, null));
    return {
      accountId: bound.accountId,
      folderLocalId: loc.liveFolderId,
      messageLocalId: safeInt(function () { return loc.msg.id(); }),
      exchangeId: loc.liveExchangeId,
      subject: safeStr(function () { return loc.msg.subject(); }, ''),
      receivedTime: toIso(safe(function () { return loc.msg.timeReceived(); }, null), modMs),
      internetMessageId: hdr.messageId,
      size: utf8Bytes(headersRaw).length + attBytes,
      attachments: atts
    };
  }

  function handleGetItemMime(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    var perm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    if (safe(function () { return loc.msg.isPartiallyDownloaded(); }, false) === true) {
      throw bridgeError('PARTIALLY_DOWNLOADED', 'message is partially downloaded');
    }
    var rawSource = safeStr(function () { return loc.msg.source(); }, '');
    if (!rawSource || !rawSource.trim()) {
      throw bridgeError('EMPTY_MIME', 'empty mime source');
    }
    var byteLen = writeUtf8ToPrecreatedFile(req.outputPath, rawSource, req.maxBytes);
    var headersRaw = safeStr(function () { return loc.msg.headers(); }, '');
    var hdr = parseHeaders(headersRaw || rawSource.split(/\\r?\\n\\r?\\n/, 1)[0]);
    var modMs = toTimeMs(safe(function () { return loc.msg.modificationDate(); }, null));
    return {
      accountId: bound.accountId,
      folderLocalId: loc.liveFolderId,
      messageLocalId: safeInt(function () { return loc.msg.id(); }),
      exchangeId: loc.liveExchangeId,
      subject: safeStr(function () { return loc.msg.subject(); }, ''),
      receivedTime: toIso(safe(function () { return loc.msg.timeReceived(); }, null), modMs),
      internetMessageId: hdr.messageId,
      size: byteLen
    };
  }

  function handleDownloadAttachment(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    var perm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    if (safe(function () { return loc.msg.isPartiallyDownloaded(); }, false) === true) {
      throw bridgeError('PARTIALLY_DOWNLOADED', 'message is partially downloaded');
    }
    var rawAtts = safeArray(function () { return loc.msg.attachments(); });
    var targetIdx = Number(req.attachmentIndex);
    var targetFp = String(req.attachmentFingerprint || '');
    var matchedAtt = null;
    var matchedMeta = null;

    function metaFor(att, idx) {
      var name = safeStr(function () { return att.name(); }, '');
      var contentType = safeStr(function () { return att.contentType(); }, 'application/octet-stream') || 'application/octet-stream';
      var fileSize = safeInt(function () { return att.fileSize(); });
      if (fileSize === null) fileSize = 0;
      return {
        index: idx,
        name: name,
        contentType: contentType,
        size: fileSize,
        fingerprint: attFingerprint(name, contentType, fileSize)
      };
    }

    if (targetIdx >= 0 && targetIdx < rawAtts.length) {
      var directMeta = metaFor(rawAtts[targetIdx], targetIdx);
      if (!targetFp || directMeta.fingerprint === targetFp) {
        matchedAtt = rawAtts[targetIdx];
        matchedMeta = directMeta;
      }
    }
    if (!matchedAtt && targetFp) {
      var fpMatches = [];
      for (var i = 0; i < rawAtts.length; i++) {
        var m = metaFor(rawAtts[i], i);
        if (m.fingerprint === targetFp) fpMatches.push({ att: rawAtts[i], meta: m });
      }
      if (fpMatches.length === 1) {
        matchedAtt = fpMatches[0].att;
        matchedMeta = fpMatches[0].meta;
      }
    }
    if (!matchedAtt || !matchedMeta) {
      throw bridgeError('ATT_NOT_FOUND', 'attachment not found');
    }
    if (typeof req.maxBytes === 'number' && req.maxBytes > 0 && matchedMeta.size > req.maxBytes) {
      throw bridgeError('ATT_TOO_LARGE', 'attachment exceeds size limit');
    }

    try {
      matchedAtt.save({ in: Path(req.outputPath) });
    } catch (_saveErr) {
      throw bridgeError('ATT_EXPORT_FAILED', 'failed to save attachment');
    }

    var bodyHtml = safe(function () { return Boolean(loc.msg.hasHtml()); }, false)
      ? safeStr(function () { return loc.msg.content(); }, '')
      : '';
    return {
      index: matchedMeta.index,
      name: matchedMeta.name,
      contentType: matchedMeta.contentType,
      size: matchedMeta.size,
      isInline: isInlineAttachment(matchedMeta.name, matchedMeta.contentType, bodyHtml),
      fingerprint: matchedMeta.fingerprint
    };
  }

  function handleFindConversationItems(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var conv = req.conv || {};
    var collected = collectAccountFolders(bound.account, bound.accountId);
    var draftsLocalId = collected.specialFolderIds.drafts;

    var unsafeSet = {};
    var reqUnsafe = Array.isArray(req.unsafeFolderLocalIds) ? req.unsafeFolderLocalIds : [];
    for (var u = 0; u < reqUnsafe.length; u++) unsafeSet[Number(reqUnsafe[u])] = true;

    var allowedSet = null;
    if (Array.isArray(req.allowedFolderLocalIds)) {
      allowedSet = {};
      for (var a = 0; a < req.allowedFolderLocalIds.length; a++) allowedSet[Number(req.allowedFolderLocalIds[a])] = true;
    }

    function isFolderForbidden(fid) {
      if (unsafeSet[fid]) return true;
      if (allowedSet !== null && !allowedSet[fid]) return true;
      return false;
    }

    var nativeMatched = [];
    var nativeSeen = {};
    var headerCandidates = [];
    var headerSeen = {};
    var seedMsgIds = {};
    if (conv.mid) seedMsgIds[conv.mid] = true;
    if (Array.isArray(conv.refs)) {
      for (var r = 0; r < conv.refs.length; r++) {
        if (conv.refs[r]) seedMsgIds[conv.refs[r]] = true;
      }
    }

    var folderIds = Object.keys(collected.folderObjById);
    for (var fi = 0; fi < folderIds.length; fi++) {
      var fid = Number(folderIds[fi]);
      if (collected.rootFolderId !== null && fid === collected.rootFolderId) continue;
      var folder = collected.folderObjById[fid];
      var ids = safeArray(function () { return folder.messages.id(); });
      if (ids.length === 0) continue;

      // Pass 1: native conversation/thread ID matching (batch column)
      var matchedNativeInFolder = [];
      if (conv.cid) {
        var cids = safe(function () { return safeArray(function () { return folder.messages.conversationId(); }); }, null);
        if (cids && cids.length === ids.length) {
          for (var c = 0; c < ids.length; c++) {
            if (Number(cids[c]) === Number(conv.cid)) matchedNativeInFolder.push(Number(ids[c]));
          }
        }
      } else if (conv.tid) {
        var tids = safe(function () { return safeArray(function () { return folder.messages.threadId(); }); }, null);
        if (tids && tids.length === ids.length) {
          for (var t = 0; t < ids.length; t++) {
            if (Number(tids[t]) === Number(conv.tid)) matchedNativeInFolder.push(Number(ids[t]));
          }
        }
      } else if (conv.guid) {
        var guids = safe(function () { return safeArray(function () { return folder.messages.localThreadGuid(); }); }, null);
        if (guids && guids.length === ids.length) {
          for (var g = 0; g < ids.length; g++) {
            if (String(guids[g] || '').trim() === conv.guid) matchedNativeInFolder.push(Number(ids[g]));
          }
        }
      }

      for (var mn = 0; mn < matchedNativeInFolder.length; mn++) {
        var nid = matchedNativeInFolder[mn];
        if (isFolderForbidden(fid)) {
          throw bridgeError('THREAD_RESTRICTED', 'thread spans restricted folder');
        }
        if (!nativeSeen[nid]) {
          nativeSeen[nid] = true;
          nativeMatched.push({ folder: folder, fid: fid, msgId: nid });
        }
      }

      // Pass 2: subject-narrowed header graph (Thread-Index / Message-ID / References)
      if (conv.subj || conv.tidx || Object.keys(seedMsgIds).length > 0) {
        var subjects = safeArray(function () { return folder.messages.subject(); });
        for (var si = 0; si < ids.length; si++) {
          var sid = Number(ids[si]);
          if (headerSeen[sid]) continue;
          if (conv.subj && normalizeThreadSubject(subjects[si]) !== conv.subj) continue;
          if (!conv.subj && ids.length > 200) continue;
          var mObj = resolveMessageFromCollection(folder.messages, sid);
          if (!mObj) continue;
          var hdr = parseHeaders(safeStr(function () { return mObj.headers(); }, ''));
          headerSeen[sid] = true;
          headerCandidates.push({
            folder: folder,
            fid: fid,
            msgId: sid,
            msg: mObj,
            mid: hdr.messageId,
            refs: hdr.references,
            tidx: hdr.threadIndexRoot
          });
        }
      }
    }

    // Expand connected component over headerCandidates via Thread-Index + Message-ID/References
    var matchedByKey = {};
    for (var n = 0; n < nativeMatched.length; n++) {
      matchedByKey[nativeMatched[n].msgId] = nativeMatched[n];
    }
    for (var hSeed = 0; hSeed < headerCandidates.length; hSeed++) {
      var sn = headerCandidates[hSeed];
      if (matchedByKey[sn.msgId]) {
        if (sn.mid) seedMsgIds[sn.mid] = true;
        for (var sr = 0; sr < sn.refs.length; sr++) seedMsgIds[sn.refs[sr]] = true;
      }
    }

    var changed = true;
    while (changed) {
      changed = false;
      for (var hc = 0; hc < headerCandidates.length; hc++) {
        var node = headerCandidates[hc];
        if (matchedByKey[node.msgId]) continue;
        var hit = false;
        if (conv.tidx && node.tidx && node.tidx === conv.tidx) hit = true;
        if (!hit && node.mid && seedMsgIds[node.mid]) hit = true;
        if (!hit) {
          for (var nr = 0; nr < node.refs.length; nr++) {
            if (seedMsgIds[node.refs[nr]]) { hit = true; break; }
          }
        }
        if (hit) {
          if (isFolderForbidden(node.fid)) {
            throw bridgeError('THREAD_RESTRICTED', 'thread spans restricted folder');
          }
          matchedByKey[node.msgId] = node;
          if (node.mid) seedMsgIds[node.mid] = true;
          for (var rr = 0; rr < node.refs.length; rr++) seedMsgIds[node.refs[rr]] = true;
          changed = true;
        }
      }
    }

    var results = [];
    var keys = Object.keys(matchedByKey);
    for (var rk = 0; rk < keys.length; rk++) {
      var entry = matchedByKey[keys[rk]];
      var msgRef = entry.msg || resolveMessageFromCollection(entry.folder.messages, entry.msgId);
      if (!msgRef) continue;
      results.push(buildDetailRecord(msgRef, bound.accountId, entry.fid, draftsLocalId));
    }
    return { items: results };
  }

  function isProxyObject(val) {
    return val !== null && (typeof val === 'object' || typeof val === 'function');
  }

  function normalizeMessageProxy(val) {
    if (!isProxyObject(val)) return null;
    if (safeInt(function () { return val.id(); }) !== null) return val;
    if (typeof val === 'function') {
      var unwrapped = safe(function () { return val(); }, null);
      if (isProxyObject(unwrapped) && safeInt(function () { return unwrapped.id(); }) !== null) {
        return unwrapped;
      }
    }
    return null;
  }

  function getOsaErrorNumber(err) {
    if (!err) return null;
    if (err.errorNumber !== undefined && err.errorNumber !== null && err.errorNumber !== '') {
      var en = Number(err.errorNumber);
      if (typeof en === 'number' && isFinite(en) && Math.floor(en) === en && en < 0) {
        return en;
      }
    }
    var msg = String((err && err.message) ? err.message : err);
    var m1 = msg.match(/\\((-\\d{3,6})\\)\\.?\\s*$/);
    if (m1) return Number(m1[1]);
    var m2 = msg.match(/\\bError\\s+(-\\d{3,6})\\b/i);
    if (m2) return Number(m2[1]);
    return null;
  }

  function isHardRefusalOsaError(err) {
    var osaCode = getOsaErrorNumber(err);
    var msg = String((err && err.message) ? err.message : err);
    if (osaCode === -1743 || /Not authorized to send Apple events/i.test(msg)) return true;
    if (osaCode === -600 || /Application isn.?t running/i.test(msg)) return true;
    if (osaCode === -10814 || /Application can.?t be found|Can.?t get application/i.test(msg)) return true;
    if (osaCode === -1708 || /doesn.?t understand the .* message/i.test(msg)) return true;
    if (osaCode === -128 || /User canceled/i.test(msg)) return true;
    return false;
  }

  function isTimeoutOsaError(err) {
    var osaCode = getOsaErrorNumber(err);
    var msg = String((err && err.message) ? err.message : err);
    return osaCode === -1712 || /AppleEvent timed out|timed out|timeout/i.test(msg);
  }

  function draftStageError(code, reason, fallbackMessage, causeErr) {
    var osaCode = getOsaErrorNumber(causeErr);
    var msg = String(fallbackMessage || code);
    if (osaCode !== null) {
      msg = msg + ' (' + osaCode + ')';
    }
    return bridgeError(code, msg, reason);
  }

  function resolveAccountDraftsFolder(bound) {
    var draftsFolder = safe(function () { return bound.account.drafts(); }, null);
    var draftsLocalId = draftsFolder ? safeInt(function () { return draftsFolder.id(); }) : null;
    if (!draftsFolder || draftsLocalId === null) {
      throw bridgeError('DRAFTS_MISSING', 'cannot locate account drafts folder');
    }
    if (safeInt(function () { return draftsFolder.account().id(); }) !== bound.accountId) {
      throw bridgeError('CROSS_ACCOUNT', 'drafts folder account mismatch');
    }
    return { folder: draftsFolder, localId: draftsLocalId };
  }

  function readFolderMessageIdsStrict(folder) {
    var rawIds = null;
    try {
      rawIds = folder.messages.id();
    } catch (e1) {
      if (isHardRefusalOsaError(e1)) throw e1;
      try {
        var msgs = folder.messages();
        if (!msgs || typeof msgs.length !== 'number') return null;
        rawIds = [];
        for (var i = 0; i < msgs.length; i++) {
          var mid = safeInt(function () { return msgs[i].id(); });
          if (mid === null) return null;
          rawIds.push(mid);
        }
      } catch (e2) {
        if (isHardRefusalOsaError(e2)) throw e2;
        return null;
      }
    }
    if (!rawIds || typeof rawIds.length !== 'number') return null;
    var map = {};
    var list = [];
    for (var j = 0; j < rawIds.length; j++) {
      var raw = rawIds[j];
      if (raw === null || raw === undefined || raw === '') return null;
      var idNum = Number(raw);
      if (typeof idNum !== 'number' || !isFinite(idNum) || Math.floor(idNum) !== idNum || idNum < 0) {
        return null;
      }
      if (!map[idNum]) {
        map[idNum] = true;
        list.push(idNum);
      }
    }
    return { map: map, list: list };
  }

  function findMessageInFolderById(folder, localId) {
    var direct = resolveMessageFromCollection(folder.messages, localId);
    if (direct) return direct;
    var list = safeArray(function () { return folder.messages(); });
    for (var i = 0; i < list.length; i++) {
      var item = normalizeMessageProxy(list[i]);
      if (!item) continue;
      if (safeInt(function () { return item.id(); }) === localId) {
        return item;
      }
    }
    return null;
  }

  function isOutgoingUnsentProxy(msg) {
    if (!isProxyObject(msg)) return false;
    var cls = safeStr(function () { return String(msg.class()); }, '').trim().toLowerCase();
    if (
      cls === 'incoming message' ||
      cls === 'incomingmessage' ||
      cls === 'meeting message' ||
      cls === 'meetingmessage' ||
      cls === 'inm' ||
      cls === 'mtme'
    ) {
      return false;
    }
    if (
      cls &&
      cls !== 'outgoing message' &&
      cls !== 'outgoingmessage' &&
      cls !== 'outm' &&
      cls !== 'message' &&
      cls !== 'msg'
    ) {
      return false;
    }
    // Outlook.sdef defines "was sent" exclusively on "outgoing message" (ASOutgoingMessage); incoming/meeting messages throw -1728.
    var wasSentVal = safe(function () { return msg.wasSent(); }, null);
    return wasSentVal === false;
  }

  function isStrictlyUnsentOutgoingDraft(msg, draftsLocalId) {
    if (!isOutgoingUnsentProxy(msg)) return false;
    var folderId = safeInt(function () { return msg.folder().id(); });
    return folderId === draftsLocalId;
  }

  function countRecipientsStrict(msg) {
    try {
      var toList = msg.toRecipients();
      var ccList = msg.ccRecipients();
      var bccList = msg.bccRecipients();
      if (!toList || typeof toList.length !== 'number') return null;
      if (!ccList || typeof ccList.length !== 'number') return null;
      if (!bccList || typeof bccList.length !== 'number') return null;
      return toList.length + ccList.length + bccList.length;
    } catch (_e) {
      return null;
    }
  }

  function recoverUniqueNewDraftAfterPush(draftsFolder, draftsLocalId, accountId, expectedSubject, beforeSnapshot, causeErr) {
    if (!beforeSnapshot) {
      throw draftStageError('DRAFT_CREATE_AMBIGUOUS', 'snapshot_unavailable', 'cannot verify new draft without pre-push snapshot', causeErr);
    }
    var afterSnapshot = readFolderMessageIdsStrict(draftsFolder);
    if (!afterSnapshot) {
      throw draftStageError('DRAFT_CREATE_AMBIGUOUS', 'snapshot_unavailable', 'cannot read drafts after push', causeErr);
    }
    var newIds = [];
    for (var i = 0; i < afterSnapshot.list.length; i++) {
      var cid = afterSnapshot.list[i];
      if (!beforeSnapshot.map[cid]) {
        newIds.push(cid);
      }
    }
    if (newIds.length === 0) {
      throw draftStageError('DRAFT_CREATE_FAILED', 'no_new_draft', 'no new draft found after push', causeErr);
    }
    var verified = [];
    for (var n = 0; n < newIds.length; n++) {
      var candidateId = newIds[n];
      var cand = findMessageInFolderById(draftsFolder, candidateId);
      if (!cand) continue;
      if (safeInt(function () { return cand.id(); }) !== candidateId) continue;
      if (safeInt(function () { return cand.account().id(); }) !== accountId) continue;
      if (!isStrictlyUnsentOutgoingDraft(cand, draftsLocalId)) continue;
      if (safeStr(function () { return cand.subject(); }, '') !== expectedSubject) continue;
      if (countRecipientsStrict(cand) !== 0) continue;
      verified.push({ draft: cand, id: candidateId });
    }
    if (verified.length === 1) {
      return verified[0];
    }
    if (verified.length > 1) {
      throw draftStageError('DRAFT_CREATE_AMBIGUOUS', 'multiple_new_drafts', 'multiple matching new drafts found after push', causeErr);
    }
    throw draftStageError('DRAFT_CREATE_AMBIGUOUS', 'unverified_new_draft', 'new draft record did not match strict ownership checks', causeErr);
  }

  function safePositiveInt(fn) {
    var n = safeInt(fn);
    return (n !== null && n > 0) ? n : null;
  }

  function normalizeComparableText(raw) {
    var s = String(raw === undefined || raw === null ? '' : raw);
    if (!s) return '';
    s = s.replace(/<(head|style|script)\\b[^>]*>[\\s\\S]*?<\\/\\1>/gi, ' ');
    s = s.replace(/<[^>]+>/g, ' ');
    s = s
      .replace(/&nbsp;|&#160;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&');
    return s.replace(/\\s+/g, ' ').trim().toLowerCase();
  }

  function normalizeRecipientAddressListStrict(rawList) {
    if (!rawList || typeof rawList.length !== 'number') return null;
    var out = [];
    for (var i = 0; i < rawList.length; i++) {
      var ea = safe(function () { return rawList[i].emailAddress(); }, null);
      if (!ea) continue;
      var addr = safeStr(function () { return typeof ea.address === 'function' ? ea.address() : ea.address; }, '').trim().toLowerCase();
      var name = safeStr(function () { return typeof ea.name === 'function' ? ea.name() : ea.name; }, '').trim().toLowerCase();
      var key = addr || name;
      if (key) out.push(key);
    }
    out.sort();
    return out;
  }

  function readNormalizedRecipientSetsStrict(msg) {
    try {
      var to = normalizeRecipientAddressListStrict(msg.toRecipients());
      var cc = normalizeRecipientAddressListStrict(msg.ccRecipients());
      var bcc = normalizeRecipientAddressListStrict(msg.bccRecipients());
      if (to === null || cc === null || bcc === null) return null;
      return {
        to: to,
        cc: cc,
        bcc: bcc,
        totalCount: to.length + cc.length + bcc.length
      };
    } catch (_e) {
      return null;
    }
  }

  function stringArraysEqual(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function recipientSetsEqual(a, b) {
    return stringArraysEqual(a.to, b.to) && stringArraysEqual(a.cc, b.cc) && stringArraysEqual(a.bcc, b.bcc);
  }

  function toNonNegInt(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    var n = Number(raw);
    return (typeof n === 'number' && isFinite(n) && Math.floor(n) === n && n >= 0) ? n : null;
  }

  function probeDraftProxyAlive(msg) {
    if (!isProxyObject(msg)) {
      return { alive: false, id: null, folderId: null, accountId: null };
    }
    var id = null;
    var folderId = null;
    var accountId = null;
    try {
      id = toNonNegInt(msg.id());
      if (id === null) {
        return { alive: false, id: null, folderId: null, accountId: null };
      }
      var f = msg.folder();
      if (f !== null && f !== undefined) {
        folderId = toNonNegInt(f.id());
      }
      var a = msg.account();
      if (a !== null && a !== undefined) {
        accountId = toNonNegInt(a.id());
      }
      msg.content();
    } catch (_probeErr) {
      return { alive: false, id: null, folderId: null, accountId: null };
    }
    return { alive: true, id: id, folderId: folderId, accountId: accountId };
  }

  function capturePreMoveReplyIdentity(draft, moveRecoveryCtx) {
    var origMsg = moveRecoveryCtx && moveRecoveryCtx.origMsg ? moveRecoveryCtx.origMsg : null;
    var draftCid = safePositiveInt(function () { return draft.conversationId(); });
    var draftTid = safePositiveInt(function () { return draft.threadId(); });
    var draftGuid = safeStr(function () { return draft.localThreadGuid(); }, '').trim();
    var origCid = origMsg ? safePositiveInt(function () { return origMsg.conversationId(); }) : null;
    var origTid = origMsg ? safePositiveInt(function () { return origMsg.threadId(); }) : null;
    var origGuid = origMsg ? safeStr(function () { return origMsg.localThreadGuid(); }, '').trim() : '';
    var preContent = safeStr(function () { return draft.content(); }, '');
    var prePlain = safeStr(function () { return draft.plainTextContent(); }, '');
    var textNorm = normalizeComparableText(preContent) || normalizeComparableText(prePlain);
    var origTextNorm = '';
    if (!textNorm && origMsg) {
      origTextNorm =
        normalizeComparableText(safeStr(function () { return origMsg.content(); }, '')) ||
        normalizeComparableText(safeStr(function () { return origMsg.plainTextContent(); }, ''));
    }
    return {
      subject: safeStr(function () { return draft.subject(); }, ''),
      expectedConversationId: draftCid !== null ? draftCid : origCid,
      expectedThreadId: draftTid !== null ? draftTid : origTid,
      expectedLocalThreadGuid: draftGuid || origGuid,
      textNorm: textNorm,
      origTextNorm: origTextNorm,
      recipients: readNormalizedRecipientSetsStrict(draft)
    };
  }

  function recoverUniqueMovedReplyDraft(draftsFolder, draftsLocalId, accountId, preMoveIdentity, beforeSnapshot) {
    if (!beforeSnapshot) {
      throw bridgeError('DRAFT_CREATE_AMBIGUOUS', 'cannot verify moved reply draft without pre-move drafts snapshot', 'snapshot_unavailable');
    }
    var afterSnapshot = readFolderMessageIdsStrict(draftsFolder);
    if (!afterSnapshot) {
      throw bridgeError('DRAFT_CREATE_AMBIGUOUS', 'cannot read drafts folder after reply move', 'snapshot_unavailable');
    }
    var newIds = [];
    for (var i = 0; i < afterSnapshot.list.length; i++) {
      var cid = afterSnapshot.list[i];
      if (!beforeSnapshot.map[cid]) {
        newIds.push(cid);
      }
    }
    if (newIds.length === 0) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'reply draft reference invalidated after move and no new draft found in drafts folder', 'folder_mismatch');
    }

    var verified = [];
    for (var n = 0; n < newIds.length; n++) {
      var candidateId = newIds[n];
      var cand = findMessageInFolderById(draftsFolder, candidateId);
      if (!cand) continue;
      if (safeInt(function () { return cand.id(); }) !== candidateId) continue;
      if (safeInt(function () { return cand.account().id(); }) !== accountId) continue;
      if (!isStrictlyUnsentOutgoingDraft(cand, draftsLocalId)) continue;
      if (safeStr(function () { return cand.subject(); }, '') !== preMoveIdentity.subject) continue;

      var candCid = safePositiveInt(function () { return cand.conversationId(); });
      var candTid = safePositiveInt(function () { return cand.threadId(); });
      var candGuid = safeStr(function () { return cand.localThreadGuid(); }, '').trim();

      if (preMoveIdentity.expectedConversationId !== null && candCid !== preMoveIdentity.expectedConversationId) continue;
      if (preMoveIdentity.expectedThreadId !== null && candTid !== null && candTid !== preMoveIdentity.expectedThreadId) continue;
      if (preMoveIdentity.expectedLocalThreadGuid && candGuid && candGuid !== preMoveIdentity.expectedLocalThreadGuid) continue;

      var hasThreadEvidence =
        (preMoveIdentity.expectedConversationId !== null && candCid === preMoveIdentity.expectedConversationId) ||
        (preMoveIdentity.expectedThreadId !== null && candTid === preMoveIdentity.expectedThreadId) ||
        (Boolean(preMoveIdentity.expectedLocalThreadGuid) && candGuid === preMoveIdentity.expectedLocalThreadGuid);

      var candContent = safeStr(function () { return cand.content(); }, '');
      var candPlain = safeStr(function () { return cand.plainTextContent(); }, '');
      var candTextNorm = normalizeComparableText(candContent) || normalizeComparableText(candPlain);

      var hasContentEvidence = false;
      if (preMoveIdentity.textNorm) {
        if (candTextNorm !== preMoveIdentity.textNorm) continue;
        hasContentEvidence = true;
      } else if (preMoveIdentity.origTextNorm) {
        if (!candTextNorm || candTextNorm.indexOf(preMoveIdentity.origTextNorm) === -1) continue;
        hasContentEvidence = true;
      }

      var hasRecipientEvidence = false;
      if (preMoveIdentity.recipients !== null) {
        var candRecipients = readNormalizedRecipientSetsStrict(cand);
        if (!candRecipients || !recipientSetsEqual(preMoveIdentity.recipients, candRecipients)) continue;
        hasRecipientEvidence = preMoveIdentity.recipients.totalCount > 0;
      }

      // Never match by subject alone: require verified thread identity or both quoted content and recipients.
      if (!hasThreadEvidence && !(hasContentEvidence && hasRecipientEvidence)) continue;
      if (hasThreadEvidence && !hasContentEvidence && !hasRecipientEvidence && !preMoveIdentity.subject.trim()) continue;

      verified.push({ draft: cand, id: candidateId });
    }

    if (verified.length === 1) {
      return verified[0];
    }
    if (verified.length > 1) {
      throw bridgeError('DRAFT_CREATE_AMBIGUOUS', 'multiple matching moved reply drafts found in drafts folder', 'multiple_new_drafts');
    }
    throw bridgeError('DRAFT_CREATE_AMBIGUOUS', 'new draft in drafts folder failed reply identity verification', 'unverified_new_draft');
  }

  function ensureDraftBoundToAccountAndFolder(app, draft, bound, draftsFolder, draftsLocalId, moveRecoveryCtx) {
    var curDraft = draft;
    var curId = safeInt(function () { return curDraft.id(); });
    var curAccId = safeInt(function () { return curDraft.account().id(); });
    if (curAccId !== bound.accountId) {
      try {
        curDraft.account = bound.account;
      } catch (accErr1) {
        if (isHardRefusalOsaError(accErr1)) throw accErr1;
      }
      curAccId = safeInt(function () { return curDraft.account().id(); });
    }

    var curFolderId = safeInt(function () { return curDraft.folder().id(); });
    if (curFolderId !== draftsLocalId) {
      var preMoveIdentity = moveRecoveryCtx ? capturePreMoveReplyIdentity(curDraft, moveRecoveryCtx) : null;
      var beforeMoveSnapshot = moveRecoveryCtx ? readFolderMessageIdsStrict(draftsFolder) : null;
      var moved;
      try {
        moved = app.move(curDraft, { to: draftsFolder });
      } catch (moveErr) {
        if (isHardRefusalOsaError(moveErr)) throw moveErr;
        throw draftStageError('DRAFT_CREATE_PARTIAL', 'folder_mismatch', 'failed to move draft to target drafts folder', moveErr);
      }
      var movedProxy = normalizeMessageProxy(moved);
      var movedProbe = movedProxy ? probeDraftProxyAlive(movedProxy) : null;
      if (movedProxy && movedProbe && movedProbe.alive) {
        curDraft = movedProxy;
        curId = movedProbe.id;
        curFolderId = movedProbe.folderId;
        curAccId = movedProbe.accountId;
      } else {
        var curProbe = probeDraftProxyAlive(curDraft);
        if (curProbe.alive) {
          curId = curProbe.id;
          curFolderId = curProbe.folderId;
          curAccId = curProbe.accountId;
        } else if (moveRecoveryCtx) {
          var recoveredMoved = recoverUniqueMovedReplyDraft(
            draftsFolder,
            draftsLocalId,
            bound.accountId,
            preMoveIdentity,
            beforeMoveSnapshot
          );
          curDraft = recoveredMoved.draft;
          curId = recoveredMoved.id;
          curFolderId = safeInt(function () { return curDraft.folder().id(); });
          curAccId = safeInt(function () { return curDraft.account().id(); });
        } else {
          curId = null;
          curFolderId = null;
        }
      }
    }

    if (curAccId !== bound.accountId) {
      try {
        curDraft.account = bound.account;
      } catch (accErr2) {
        if (isHardRefusalOsaError(accErr2)) throw accErr2;
      }
      curAccId = safeInt(function () { return curDraft.account().id(); });
    }

    if (curAccId !== bound.accountId) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'draft account does not match bound account', 'account_mismatch');
    }
    if (curFolderId !== draftsLocalId || curId === null) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'draft folder does not match target drafts folder', 'folder_mismatch');
    }
    return { draft: curDraft, id: curId, folderId: curFolderId };
  }

  function handleSaveDraft(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var drafts = resolveAccountDraftsFolder(bound);
    var draftsFolder = drafts.folder;
    var draftsLocalId = drafts.localId;

    var draftsPerm = checkLiveFolderPermission(draftsLocalId, req);
    if (draftsPerm.needsFolderRecheck) {
      return { relocatedFolderLocalId: draftsLocalId };
    }

    var expectedSubject = String(req.subject || '');
    var beforeSnapshot = readFolderMessageIdsStrict(draftsFolder);

    // Creating an outgoing message with account already saves it in Drafts; never call .save() without file (-1701).
    var draftSpec;
    try {
      draftSpec = app.OutgoingMessage({
        account: bound.account,
        subject: expectedSubject,
        content: String(req.contentHtml || '')
      });
    } catch (specErr) {
      if (specErr && specErr.__bridgeCode) throw specErr;
      if (isHardRefusalOsaError(specErr)) throw specErr;
      if (isTimeoutOsaError(specErr)) {
        throw draftStageError('TIMEOUT', '', 'saveDraft timed out creating outgoing message spec', specErr);
      }
      throw draftStageError('DRAFT_CREATE_FAILED', 'push_failed', 'failed to construct outgoing message', specErr);
    }

    var liveDraft = null;
    var draftLocalId = null;
    var recoveredViaDiff = false;

    try {
      var pushed = app.outgoingMessages.push(draftSpec);
      liveDraft = normalizeMessageProxy(pushed) || normalizeMessageProxy(draftSpec);
      if (liveDraft) {
        draftLocalId = safeInt(function () { return liveDraft.id(); });
      }
      if (!liveDraft || draftLocalId === null) {
        var diffFound = recoverUniqueNewDraftAfterPush(
          draftsFolder,
          draftsLocalId,
          bound.accountId,
          expectedSubject,
          beforeSnapshot,
          null
        );
        liveDraft = diffFound.draft;
        draftLocalId = diffFound.id;
        recoveredViaDiff = true;
      }
    } catch (pushErr) {
      if (pushErr && pushErr.__bridgeCode) throw pushErr;
      if (isHardRefusalOsaError(pushErr)) throw pushErr;
      if (isTimeoutOsaError(pushErr)) {
        throw draftStageError('TIMEOUT', '', 'saveDraft timed out during push', pushErr);
      }
      if (getOsaErrorNumber(pushErr) === -10000) {
        var recovered = recoverUniqueNewDraftAfterPush(
          draftsFolder,
          draftsLocalId,
          bound.accountId,
          expectedSubject,
          beforeSnapshot,
          pushErr
        );
        liveDraft = recovered.draft;
        draftLocalId = recovered.id;
        recoveredViaDiff = true;
      } else {
        throw draftStageError('DRAFT_CREATE_FAILED', 'push_failed', 'outgoingMessages.push failed', pushErr);
      }
    }

    if (!recoveredViaDiff) {
      if (beforeSnapshot && beforeSnapshot.map[draftLocalId]) {
        throw bridgeError('DRAFT_CREATE_AMBIGUOUS', 'returned draft id already existed before push', 'preexisting_id');
      }
      if (!isOutgoingUnsentProxy(liveDraft)) {
        throw bridgeError('DRAFT_CREATE_AMBIGUOUS', 'created object is not an unsent outgoing draft', 'not_unsent_draft');
      }
      if (safeStr(function () { return liveDraft.subject(); }, '') !== expectedSubject) {
        throw bridgeError('DRAFT_CREATE_AMBIGUOUS', 'created draft subject mismatch', 'unverified_new_draft');
      }
      var boundDraft = ensureDraftBoundToAccountAndFolder(app, liveDraft, bound, draftsFolder, draftsLocalId);
      liveDraft = boundDraft.draft;
      draftLocalId = boundDraft.id;
    }

    var realDraft = findMessageInFolderById(draftsFolder, draftLocalId);
    if (!realDraft) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'cannot resolve created draft in target drafts folder', 'invalid_draft_object');
    }
    if (
      safeInt(function () { return realDraft.id(); }) !== draftLocalId ||
      safeInt(function () { return realDraft.account().id(); }) !== bound.accountId ||
      !isStrictlyUnsentOutgoingDraft(realDraft, draftsLocalId) ||
      safeStr(function () { return realDraft.subject(); }, '') !== expectedSubject
    ) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'resolved draft failed ownership verification', 'invalid_draft_object');
    }

    try {
      addRecipients(app, realDraft, 'to', Array.isArray(req.to) ? req.to : []);
      addRecipients(app, realDraft, 'cc', Array.isArray(req.cc) ? req.cc : []);
      addRecipients(app, realDraft, 'bcc', Array.isArray(req.bcc) ? req.bcc : []);
      if (req.importance !== undefined) {
        applyOutlookPriority(realDraft, req.importance);
      }
      if (Array.isArray(req.categories)) {
        applyOutlookCategories(app, realDraft, req.categories);
      }
    } catch (recErr) {
      if (recErr && recErr.__bridgeCode) throw recErr;
      if (isHardRefusalOsaError(recErr)) throw recErr;
      throw draftStageError('DRAFT_CREATE_PARTIAL', 'recipients_failed', 'failed while adding recipients to draft', recErr);
    }

    try {
      attachFilesToDraft(app, realDraft, req.attachmentPaths);
    } catch (attErr) {
      if (attErr && attErr.__bridgeCode) throw attErr;
      if (isHardRefusalOsaError(attErr)) throw attErr;
      throw draftStageError('DRAFT_CREATE_PARTIAL', 'attachments_failed', 'failed while attaching files to draft', attErr);
    }

    var finalId = safeInt(function () { return realDraft.id(); });
    var finalAccountId = safeInt(function () { return realDraft.account().id(); });
    var finalFolderId = safeInt(function () { return realDraft.folder().id(); });
    if (
      finalId !== draftLocalId ||
      finalAccountId !== bound.accountId ||
      finalFolderId !== draftsLocalId ||
      !isStrictlyUnsentOutgoingDraft(realDraft, draftsLocalId)
    ) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'draft failed final verification after adding recipients', 'invalid_draft_object');
    }

    return {
      accountId: bound.accountId,
      folderLocalId: finalFolderId,
      messageLocalId: finalId,
      exchangeId: safeStr(function () { return realDraft.exchangeId(); }, '')
    };
  }

  function handleCreateReplyDraft(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var drafts = resolveAccountDraftsFolder(bound);
    var draftsFolder = drafts.folder;
    var draftsLocalId = drafts.localId;

    var draftsPerm = checkLiveFolderPermission(draftsLocalId, req);
    if (draftsPerm.needsFolderRecheck) {
      return { relocatedFolderLocalId: draftsLocalId };
    }

    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    var perm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    if (safe(function () { return loc.msg.isPartiallyDownloaded(); }, false) === true) {
      throw bridgeError('PARTIALLY_DOWNLOADED', 'original message is partially downloaded');
    }
    if (isDraftMessage(loc.msg, loc.liveFolderId, draftsLocalId)) {
      throw bridgeError('CANNOT_REPLY_DRAFT', 'cannot create reply for a draft');
    }

    // Native Outlook.sdef command "reply to" (OEMamRpl) with openingWindow:false creates a draft only and never transmits.
    var rawDraft;
    try {
      rawDraft = app.replyTo(loc.msg, {
        openingWindow: false,
        replyToAll: Boolean(req.replyAll)
      });
    } catch (replyErr) {
      if (replyErr && replyErr.__bridgeCode) throw replyErr;
      if (isHardRefusalOsaError(replyErr)) throw replyErr;
      if (isTimeoutOsaError(replyErr)) {
        throw draftStageError('TIMEOUT', '', 'createReplyDraft timed out', replyErr);
      }
      throw draftStageError('DRAFT_CREATE_FAILED', 'reply_create_failed', 'failed to create reply draft', replyErr);
    }

    var draft = normalizeMessageProxy(rawDraft);
    var draftLocalId = draft ? safeInt(function () { return draft.id(); }) : null;
    if (!draft || draftLocalId === null) {
      throw bridgeError('DRAFT_CREATE_AMBIGUOUS', 'replyTo did not return a valid draft object', 'invalid_draft_object');
    }
    if (!isOutgoingUnsentProxy(draft)) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'reply draft is not an unsent outgoing message', 'not_unsent_draft');
    }

    var boundReply = ensureDraftBoundToAccountAndFolder(app, draft, bound, draftsFolder, draftsLocalId, { origMsg: loc.msg });
    draft = boundReply.draft;
    draftLocalId = boundReply.id;

    var resolvedReply = findMessageInFolderById(draftsFolder, draftLocalId);
    if (resolvedReply) {
      draft = resolvedReply;
    }
    if (
      safeInt(function () { return draft.id(); }) !== draftLocalId ||
      safeInt(function () { return draft.account().id(); }) !== bound.accountId ||
      !isStrictlyUnsentOutgoingDraft(draft, draftsLocalId)
    ) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'reply draft failed ownership verification', 'invalid_draft_object');
    }

    try {
      var existingHtml = safeStr(function () { return draft.content(); }, '');
      draft.content = prependReplyHtml(req.prefixHtml || '', existingHtml);

      if (req.subject !== undefined) {
        draft.subject = String(req.subject);
      }
      if (req.to !== undefined) {
        clearRecipients(app, safeArray(function () { return draft.toRecipients(); }));
        addRecipients(app, draft, 'to', req.to);
      }
      if (req.cc !== undefined) {
        clearRecipients(app, safeArray(function () { return draft.ccRecipients(); }));
        addRecipients(app, draft, 'cc', req.cc);
      }
      if (req.bcc !== undefined) {
        clearRecipients(app, safeArray(function () { return draft.bccRecipients(); }));
        addRecipients(app, draft, 'bcc', req.bcc);
      }
      if (req.importance !== undefined) {
        applyOutlookPriority(draft, req.importance);
      }
      if (Array.isArray(req.categories)) {
        applyOutlookCategories(app, draft, req.categories);
      }
    } catch (ovErr) {
      if (ovErr && ovErr.__bridgeCode) throw ovErr;
      if (isHardRefusalOsaError(ovErr)) throw ovErr;
      throw draftStageError('DRAFT_CREATE_PARTIAL', 'override_failed', 'failed while applying reply draft content/overrides', ovErr);
    }

    try {
      attachFilesToDraft(app, draft, req.attachmentPaths);
    } catch (attErr) {
      if (attErr && attErr.__bridgeCode) throw attErr;
      if (isHardRefusalOsaError(attErr)) throw attErr;
      throw draftStageError('DRAFT_CREATE_PARTIAL', 'attachments_failed', 'failed while attaching files to reply draft', attErr);
    }

    var finalReplyId = safeInt(function () { return draft.id(); });
    var finalReplyAccId = safeInt(function () { return draft.account().id(); });
    var finalReplyFolderId = safeInt(function () { return draft.folder().id(); });
    if (
      finalReplyId !== draftLocalId ||
      finalReplyAccId !== bound.accountId ||
      finalReplyFolderId !== draftsLocalId ||
      !isStrictlyUnsentOutgoingDraft(draft, draftsLocalId)
    ) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'reply draft failed final ownership verification', 'invalid_draft_object');
    }

    return {
      accountId: bound.accountId,
      folderLocalId: finalReplyFolderId,
      messageLocalId: finalReplyId,
      exchangeId: safeStr(function () { return draft.exchangeId(); }, ''),
      subject: safeStr(function () { return draft.subject(); }, ''),
      to: extractRecipientEntries(safeArray(function () { return draft.toRecipients(); })).map(function (r) { return r.address; }),
      cc: extractRecipientEntries(safeArray(function () { return draft.ccRecipients(); })).map(function (r) { return r.address; })
    };
  }

  function handleCreateForwardDraft(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var drafts = resolveAccountDraftsFolder(bound);
    var draftsFolder = drafts.folder;
    var draftsLocalId = drafts.localId;

    var draftsPerm = checkLiveFolderPermission(draftsLocalId, req);
    if (draftsPerm.needsFolderRecheck) {
      return { relocatedFolderLocalId: draftsLocalId };
    }

    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    var perm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    if (safe(function () { return loc.msg.isPartiallyDownloaded(); }, false) === true) {
      throw bridgeError('PARTIALLY_DOWNLOADED', 'original message is partially downloaded');
    }
    if (isDraftMessage(loc.msg, loc.liveFolderId, draftsLocalId)) {
      throw bridgeError('CANNOT_FORWARD_DRAFT', 'cannot create forward for a draft');
    }

    // Native Outlook.sdef command "forward" (OEMamFwd) with openingWindow:false creates a draft only and never transmits.
    var rawDraft;
    try {
      rawDraft = app.forward(loc.msg, { openingWindow: false });
    } catch (fwdErr) {
      if (fwdErr && fwdErr.__bridgeCode) throw fwdErr;
      if (isHardRefusalOsaError(fwdErr)) throw fwdErr;
      if (isTimeoutOsaError(fwdErr)) {
        throw draftStageError('TIMEOUT', '', 'createForwardDraft timed out', fwdErr);
      }
      throw draftStageError('DRAFT_CREATE_FAILED', 'forward_create_failed', 'failed to create forward draft', fwdErr);
    }

    var draft = normalizeMessageProxy(rawDraft);
    var draftLocalId = draft ? safeInt(function () { return draft.id(); }) : null;
    if (!draft || draftLocalId === null) {
      throw bridgeError('DRAFT_CREATE_AMBIGUOUS', 'forward did not return a valid draft object', 'invalid_draft_object');
    }
    if (!isOutgoingUnsentProxy(draft)) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'forward draft is not an unsent outgoing message', 'not_unsent_draft');
    }

    var boundFwd = ensureDraftBoundToAccountAndFolder(app, draft, bound, draftsFolder, draftsLocalId, { origMsg: loc.msg });
    draft = boundFwd.draft;
    draftLocalId = boundFwd.id;

    var resolvedFwd = findMessageInFolderById(draftsFolder, draftLocalId);
    if (resolvedFwd) {
      draft = resolvedFwd;
    }
    if (
      safeInt(function () { return draft.id(); }) !== draftLocalId ||
      safeInt(function () { return draft.account().id(); }) !== bound.accountId ||
      !isStrictlyUnsentOutgoingDraft(draft, draftsLocalId)
    ) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'forward draft failed ownership verification', 'invalid_draft_object');
    }

    try {
      if (req.prefixHtml) {
        var existingHtml = safeStr(function () { return draft.content(); }, '');
        draft.content = prependReplyHtml(req.prefixHtml, existingHtml);
      }
      if (req.subject !== undefined) {
        draft.subject = String(req.subject);
      }
      clearRecipients(app, safeArray(function () { return draft.toRecipients(); }));
      addRecipients(app, draft, 'to', Array.isArray(req.to) ? req.to : []);
      if (req.cc !== undefined) {
        clearRecipients(app, safeArray(function () { return draft.ccRecipients(); }));
        addRecipients(app, draft, 'cc', req.cc);
      }
      if (req.bcc !== undefined) {
        clearRecipients(app, safeArray(function () { return draft.bccRecipients(); }));
        addRecipients(app, draft, 'bcc', req.bcc);
      }
      if (req.importance !== undefined) {
        applyOutlookPriority(draft, req.importance);
      }
      if (Array.isArray(req.categories)) {
        applyOutlookCategories(app, draft, req.categories);
      }
    } catch (ovErr) {
      if (ovErr && ovErr.__bridgeCode) throw ovErr;
      if (isHardRefusalOsaError(ovErr)) throw ovErr;
      throw draftStageError('DRAFT_CREATE_PARTIAL', 'override_failed', 'failed while applying forward draft content/overrides', ovErr);
    }

    try {
      attachFilesToDraft(app, draft, req.attachmentPaths);
    } catch (attErr) {
      if (attErr && attErr.__bridgeCode) throw attErr;
      if (isHardRefusalOsaError(attErr)) throw attErr;
      throw draftStageError('DRAFT_CREATE_PARTIAL', 'attachments_failed', 'failed while attaching files to forward draft', attErr);
    }

    var finalFwdId = safeInt(function () { return draft.id(); });
    var finalFwdAccId = safeInt(function () { return draft.account().id(); });
    var finalFwdFolderId = safeInt(function () { return draft.folder().id(); });
    if (
      finalFwdId !== draftLocalId ||
      finalFwdAccId !== bound.accountId ||
      finalFwdFolderId !== draftsLocalId ||
      !isStrictlyUnsentOutgoingDraft(draft, draftsLocalId)
    ) {
      throw bridgeError('DRAFT_CREATE_PARTIAL', 'forward draft failed final ownership verification', 'invalid_draft_object');
    }

    return {
      accountId: bound.accountId,
      folderLocalId: finalFwdFolderId,
      messageLocalId: finalFwdId,
      exchangeId: safeStr(function () { return draft.exchangeId(); }, ''),
      subject: safeStr(function () { return draft.subject(); }, ''),
      to: extractRecipientEntries(safeArray(function () { return draft.toRecipients(); })).map(function (r) { return r.address; }),
      cc: extractRecipientEntries(safeArray(function () { return draft.ccRecipients(); })).map(function (r) { return r.address; })
    };
  }

  function handleUpdateDraft(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var drafts = resolveAccountDraftsFolder(bound);
    var draftsLocalId = drafts.localId;

    var draftsPerm = checkLiveFolderPermission(draftsLocalId, req);
    if (draftsPerm.needsFolderRecheck) {
      return { relocatedFolderLocalId: draftsLocalId };
    }

    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    var locPerm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (locPerm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    if (loc.liveFolderId !== draftsLocalId || !isDraftMessage(loc.msg, loc.liveFolderId, draftsLocalId)) {
      throw bridgeError('NOT_DRAFT', 'target item is not an unsent draft in Drafts');
    }

    var patch = req.patch || {};
    if (patch.subject !== undefined) {
      loc.msg.subject = String(patch.subject);
    }
    if (patch.to !== undefined) {
      clearRecipients(app, safeArray(function () { return loc.msg.toRecipients(); }));
      addRecipients(app, loc.msg, 'to', patch.to);
    }
    if (patch.cc !== undefined) {
      clearRecipients(app, safeArray(function () { return loc.msg.ccRecipients(); }));
      addRecipients(app, loc.msg, 'cc', patch.cc);
    }
    if (patch.bcc !== undefined) {
      clearRecipients(app, safeArray(function () { return loc.msg.bccRecipients(); }));
      addRecipients(app, loc.msg, 'bcc', patch.bcc);
    }
    if (patch.contentHtml !== undefined) {
      loc.msg.content = String(patch.contentHtml);
    } else if (patch.plainText !== undefined) {
      if (safe(function () { return Boolean(loc.msg.hasHtml()); }, true)) {
        loc.msg.content = String(patch.fallbackHtml || '');
      } else {
        loc.msg.plainTextContent = String(patch.plainText);
      }
    }
    if (Array.isArray(patch.removeAttachmentSpecs) && patch.removeAttachmentSpecs.length > 0) {
      removeDraftAttachments(app, loc.msg, patch.removeAttachmentSpecs);
    }
    if (Array.isArray(patch.addAttachmentPaths) && patch.addAttachmentPaths.length > 0) {
      attachFilesToDraft(app, loc.msg, patch.addAttachmentPaths);
    }
    if (patch.importance !== undefined) {
      applyOutlookPriority(loc.msg, patch.importance);
    }
    if (Array.isArray(patch.categories)) {
      applyOutlookCategories(app, loc.msg, patch.categories);
    }

    return {
      accountId: bound.accountId,
      folderLocalId: loc.liveFolderId,
      messageLocalId: safeInt(function () { return loc.msg.id(); }),
      exchangeId: safeStr(function () { return loc.msg.exchangeId(); }, '')
    };
  }

  function isInDeletedItemsTree(liveFolderId, deletedItemsLocalId, extraTreeIds) {
    if (liveFolderId === deletedItemsLocalId) return true;
    if (Array.isArray(extraTreeIds)) {
      for (var i = 0; i < extraTreeIds.length; i++) {
        if (Number(extraTreeIds[i]) === liveFolderId) return true;
      }
    }
    return false;
  }

  function handleDeleteDraft(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var drafts = resolveAccountDraftsFolder(bound);
    var draftsLocalId = drafts.localId;

    var draftsPerm = checkLiveFolderPermission(draftsLocalId, req);
    if (draftsPerm.needsFolderRecheck) {
      return { relocatedFolderLocalId: draftsLocalId };
    }

    var deletedItemsFolder = safe(function () { return bound.account.deletedItems(); }, null);
    var deletedItemsLocalId = deletedItemsFolder ? safeInt(function () { return deletedItemsFolder.id(); }) : null;
    if (!deletedItemsFolder || deletedItemsLocalId === null) {
      throw bridgeError('DELETED_ITEMS_MISSING', 'cannot locate Deleted Items folder');
    }
    if (safeInt(function () { return deletedItemsFolder.account().id(); }) !== bound.accountId) {
      throw bridgeError('CROSS_ACCOUNT', 'deleted items folder account mismatch');
    }

    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    if (isInDeletedItemsTree(loc.liveFolderId, deletedItemsLocalId, req.deletedItemsTreeIds)) {
      throw bridgeError('ALREADY_IN_DELETED_ITEMS', 'message is already in Deleted Items');
    }
    var locPerm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (locPerm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    if (loc.liveFolderId !== draftsLocalId || !isDraftMessage(loc.msg, loc.liveFolderId, draftsLocalId)) {
      throw bridgeError('NOT_DRAFT', 'target item is not an unsent draft');
    }

    app.move(loc.msg, { to: deletedItemsFolder });
    return { deleted: true };
  }

  function handleMoveItem(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    var perm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    var targetFolderLocalId = Number(req.targetFolderLocalId);
    var targetFolder = findFolderByLocalId(app, bound.account, bound.accountId, targetFolderLocalId);
    if (loc.liveFolderId !== targetFolderLocalId) {
      app.move(loc.msg, { to: targetFolder });
    }
    return { moved: true };
  }

  function handleMarkItem(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    var perm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }
    function isVerifiedUnsentDraft() {
      var cls = '';
      try {
        cls = String(loc.msg.class() || '').trim().toLowerCase();
      } catch (eCls) {
        if (isFatalOsaError(eCls)) {
          throw sanitizedOsaError(eCls, 'failed to inspect message class');
        }
        return false;
      }
      var isOutgoing = cls === 'outgoing message' || cls === 'outgoingmessage' || cls === 'outm';
      if (!isOutgoing) return false;

      var wasSent = null;
      try {
        wasSent = loc.msg.wasSent();
      } catch (eSent) {
        if (isFatalOsaError(eSent)) {
          throw sanitizedOsaError(eSent, 'failed to inspect draft status');
        }
        return false;
      }
      if (wasSent !== false) return false;

      var draftsLocalId = null;
      try {
        var draftsObj = bound.account.drafts();
        var rawDraftsId = draftsObj ? draftsObj.id() : null;
        draftsLocalId = safeInt(function () { return rawDraftsId; });
      } catch (eDrafts) {
        if (isFatalOsaError(eDrafts)) {
          throw sanitizedOsaError(eDrafts, 'failed to resolve Drafts folder');
        }
        return false;
      }
      return draftsLocalId !== null && loc.liveFolderId === draftsLocalId;
    }

    function disableReadReceiptStrict() {
      'use strict';
      try {
        loc.msg['sendReadReceipt'] = false;
      } catch (eSet) {
        if (isFatalOsaError(eSet)) {
          throw sanitizedOsaError(eSet, 'failed to disable read receipt');
        }
        throw bridgeError('READ_RECEIPT_GUARD_FAILED', 'failed to disable read receipt before marking read');
      }
      var propVal;
      try {
        propVal = loc.msg['sendReadReceipt'];
      } catch (eProp) {
        if (isFatalOsaError(eProp)) {
          throw sanitizedOsaError(eProp, 'failed to confirm read receipt disabled');
        }
        throw bridgeError('READ_RECEIPT_GUARD_FAILED', 'failed to confirm read receipt disabled');
      }
      if (typeof propVal === 'function') {
        var confirmed;
        try {
          confirmed = loc.msg['sendReadReceipt']();
        } catch (eVerify) {
          if (isFatalOsaError(eVerify)) {
            throw sanitizedOsaError(eVerify, 'failed to confirm read receipt disabled');
          }
          throw bridgeError('READ_RECEIPT_GUARD_FAILED', 'failed to confirm read receipt disabled');
        }
        if (confirmed !== false) {
          throw bridgeError('READ_RECEIPT_GUARD_FAILED', 'read receipt remained enabled');
        }
      } else if (propVal !== false) {
        throw bridgeError('READ_RECEIPT_GUARD_FAILED', 'cannot confirm read receipt disabled');
      }
    }

    if (typeof req.isRead === 'boolean') {
      if (req.isRead === true) {
        var receiptState = 'unknown';
        if (typeof loc.msg.isReadReceiptRequested === 'function') {
          try {
            var requested = loc.msg.isReadReceiptRequested();
            if (requested === true) {
              receiptState = 'yes';
            } else if (requested === false) {
              receiptState = 'no';
            }
          } catch (eReq) {
            if (isFatalOsaError(eReq)) {
              throw sanitizedOsaError(eReq, 'failed to inspect read receipt request');
            }
            receiptState = 'unknown';
          }
        }
        if (receiptState === 'yes') {
          disableReadReceiptStrict();
        } else if (receiptState !== 'no' && !isVerifiedUnsentDraft()) {
          throw bridgeError('READ_RECEIPT_GUARD_FAILED', 'cannot determine read receipt state before marking read');
        }
      }
      loc.msg.isRead = req.isRead;
    }
    if (typeof req.isFlagged === 'boolean') {
      loc.msg.todoFlag = req.isFlagged ? 'not completed' : 'not flagged';
    }
    if (req.importance !== undefined) {
      applyOutlookPriority(loc.msg, req.importance);
    }
    if (Array.isArray(req.categories)) {
      applyOutlookCategories(app, loc.msg, req.categories);
    }
    return { updated: true };
  }

  function handleDeleteItem(app, req) {
    var bound = bindTargetAccount(app, req.accountEmail);
    var deletedItemsFolder = safe(function () { return bound.account.deletedItems(); }, null);
    var deletedItemsLocalId = deletedItemsFolder ? safeInt(function () { return deletedItemsFolder.id(); }) : null;
    if (!deletedItemsFolder || deletedItemsLocalId === null) {
      throw bridgeError('DELETED_ITEMS_MISSING', 'cannot locate Deleted Items folder');
    }
    if (safeInt(function () { return deletedItemsFolder.account().id(); }) !== bound.accountId) {
      throw bridgeError('CROSS_ACCOUNT', 'deleted items folder account mismatch');
    }

    var loc = locateMessageStrict(app, bound.account, bound.accountId, req);
    if (isInDeletedItemsTree(loc.liveFolderId, deletedItemsLocalId, req.deletedItemsTreeIds)) {
      throw bridgeError('ALREADY_IN_DELETED_ITEMS', 'message is already in Deleted Items');
    }
    var perm = checkLiveFolderPermission(loc.liveFolderId, req);
    if (perm.needsFolderRecheck) {
      return { relocatedFolderLocalId: loc.liveFolderId };
    }

    // Recoverable delete ONLY: move to target account's Deleted Items folder.
    app.move(loc.msg, { to: deletedItemsFolder });
    return { deleted: true };
  }

  try {
    ObjC.import('Foundation');
    var env = $.NSProcessInfo.processInfo.environment;
    var reqPathObj = isObjCNil(env) ? null : env.objectForKey('DSH_OUTLOOK_REQ_FILE');
    var reqPathVal = isObjCNil(reqPathObj) ? null : ObjC.unwrap(reqPathObj);
    var reqPath = (reqPathVal === null || reqPathVal === undefined) ? '' : String(reqPathVal);
    if (!reqPath) {
      throw bridgeError('INTERNAL_ERROR', 'missing DSH_OUTLOOK_REQ_FILE');
    }
    var nsReq = $.NSString.stringWithContentsOfFileEncodingError(reqPath, $.NSUTF8StringEncoding, null);
    if (isObjCNil(nsReq)) {
      throw bridgeError('INTERNAL_ERROR', 'cannot read request payload');
    }
    var reqText = ObjC.unwrap(nsReq);
    if (reqText === null || reqText === undefined) {
      throw bridgeError('INTERNAL_ERROR', 'cannot read request payload');
    }
    var req = JSON.parse(String(reqText));
    var app = Application('Microsoft Outlook');
    var data;

    switch (req.op) {
      case 'listFolders':
        data = handleListFolders(app, req);
        break;
      case 'createFolder':
        data = handleCreateFolder(app, req);
        break;
      case 'findItems':
        data = handleFindItems(app, req);
        break;
      case 'listFolderItemsPage':
        data = handleListFolderItemsPage(app, req);
        break;
      case 'getItem':
        data = handleGetItem(app, req);
        break;
      case 'getItemExportMeta':
        data = handleGetItemExportMeta(app, req);
        break;
      case 'getItemMime':
        data = handleGetItemMime(app, req);
        break;
      case 'findConversationItems':
        data = handleFindConversationItems(app, req);
        break;
      case 'downloadAttachment':
        data = handleDownloadAttachment(app, req);
        break;
      case 'saveDraft':
        data = handleSaveDraft(app, req);
        break;
      case 'createReplyDraft':
        data = handleCreateReplyDraft(app, req);
        break;
      case 'createForwardDraft':
        data = handleCreateForwardDraft(app, req);
        break;
      case 'updateDraft':
        data = handleUpdateDraft(app, req);
        break;
      case 'deleteDraft':
        data = handleDeleteDraft(app, req);
        break;
      case 'moveItem':
        data = handleMoveItem(app, req);
        break;
      case 'markItem':
        data = handleMarkItem(app, req);
        break;
      case 'deleteItem':
        data = handleDeleteItem(app, req);
        break;
      default:
        throw bridgeError('INTERNAL_ERROR', 'unknown operation');
    }

    return emit({ ok: true, data: data });
  } catch (err) {
    var errCode = (err && err.__bridgeCode) ? String(err.__bridgeCode) : 'OSA_ERROR';
    var errReason = (err && err.__bridgeReason) ? String(err.__bridgeReason) : '';
    var errMsg = String((err && err.message) ? err.message : err);
    if (err && typeof err.errorNumber === 'number' && errMsg.indexOf('(' + err.errorNumber + ')') === -1) {
      errMsg = errMsg + ' (' + err.errorNumber + ')';
    }
    return emit({
      ok: false,
      error: {
        code: errCode,
        reason: errReason || undefined,
        message: errMsg
      }
    });
  }
})();
`
