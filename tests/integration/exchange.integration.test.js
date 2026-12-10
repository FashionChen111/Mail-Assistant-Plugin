import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { createEwsClient } from '../../src/ews/connection.js'
import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { listFolders } from '../../src/ews/folders.js'
import { searchEmails, readEmail } from '../../src/ews/search.js'
import { saveDraft } from '../../src/ews/draft.js'
import { getThread } from '../../src/ews/thread.js'
import { markEmail } from '../../src/ews/mutate.js'
import { downloadAttachment } from '../../src/ews/attachment.js'
import { exportEmailMime } from '../../src/ews/export.js'
import { runLocalBackup } from '../../src/backup/engine.js'

function buildNtlmType2Header() {
  // Real Exchange NTLMv2 Type 2 Challenge message (Unicode + NTLM2 + TargetInfo AV_PAIRs).
  const targetName = Buffer.from('CORP', 'utf16le')
  // TargetInfo AV_PAIR: MsvAvNbDomainName (type=2) + MsvAvEOL (type=0)
  const domainVal = Buffer.from('CORP', 'utf16le')
  const targetInfo = Buffer.alloc(4 + domainVal.length + 4)
  targetInfo.writeUInt16LE(2, 0)
  targetInfo.writeUInt16LE(domainVal.length, 2)
  domainVal.copy(targetInfo, 4)
  targetInfo.writeUInt16LE(0, 4 + domainVal.length)
  targetInfo.writeUInt16LE(0, 6 + domainVal.length)

  const headerLen = 56
  const targetNameOffset = headerLen
  const targetInfoOffset = headerLen + targetName.length
  const buf = Buffer.alloc(targetInfoOffset + targetInfo.length)

  buf.write('NTLMSSP\0', 0, 'ascii')
  buf.writeUInt32LE(2, 8) // MessageType = 2 (Challenge)
  buf.writeUInt16LE(targetName.length, 12) // TargetNameLen
  buf.writeUInt16LE(targetName.length, 14) // TargetNameMaxLen
  buf.writeUInt32LE(targetNameOffset, 16) // TargetNameBufferOffset
  // Flags: UNICODE(0x1) | REQUEST_TARGET(0x4) | NTLM(0x200) | ALWAYS_SIGN(0x8000) | TARGET_TYPE_DOMAIN(0x10000) | NTLM2_KEY(0x80000) | TARGET_INFO(0x800000)
  buf.writeUInt32LE(0x00898205, 20)
  Buffer.from([0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef]).copy(buf, 24) // ServerChallenge
  buf.writeUInt16LE(targetInfo.length, 40) // TargetInfoLen
  buf.writeUInt16LE(targetInfo.length, 42) // TargetInfoMaxLen
  buf.writeUInt32LE(targetInfoOffset, 44) // TargetInfoBufferOffset
  targetName.copy(buf, targetNameOffset)
  targetInfo.copy(buf, targetInfoOffset)
  return `NTLM ${buf.toString('base64')}`
}

function soapEnvelope(bodyXml) {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">',
    '<s:Header><h:ServerVersionInfo MajorVersion="15" MinorVersion="2" MajorBuildNumber="2562" MinorBuildNumber="49" Version="V2_4" xmlns:h="http://schemas.microsoft.com/exchange/services/2006/types" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/></s:Header>',
    `<s:Body>${bodyXml}</s:Body>`,
    '</s:Envelope>',
  ].join('')
}

function makeSelfSignedCert(dir) {
  const keyPath = join(dir, 'key.pem')
  const certPath = join(dir, 'cert.pem')
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-subj', '/CN=127.0.0.1',
  ], { stdio: 'ignore' })
  return { keyPath, certPath }
}

test('real ews-javascript-api + @ewsjs/xhr + NTLM + gzip SOAP wire flow works end-to-end', async () => {
  const certDir = await mkdtemp(join(tmpdir(), 'dsh-ex-tls-'))
  let server
  try {
    const { keyPath, certPath } = makeSelfSignedCert(certDir)
    const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)])
    const type2Header = buildNtlmType2Header()
    const rawEml1 = [
      'From: support@widevine.example',
      'To: pm@company.com',
      'Subject: Widevine Certification Follow-up',
      'Message-ID: <wire-1@widevine.example>',
      'Date: Tue, 24 Nov 2026 10:29:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Hello from Widevine support!',
      'Line 2 of RFC 822 body.',
    ].join('\r\n')
    const rawEml2 = [
      'From: pm@company.com',
      'To: support@widevine.example',
      'Subject: Re: Widevine Certification Follow-up',
      'Message-ID: <wire-2@widevine.example>',
      'Date: Tue, 24 Nov 2026 11:29:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Reply in Widevine certification thread.',
    ].join('\r\n')
    const rawEml3 = [
      'From: alerts@company.com',
      'To: pm@company.com',
      'Subject: Quarterly Archive Note',
      'Message-ID: <wire-3@widevine.example>',
      'Date: Wed, 25 Nov 2026 09:15:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Second page inbox item for backup pagination test.',
    ].join('\r\n')
    const rawEmlHr = [
      'From: hr@company.com',
      'To: pm@company.com',
      'Subject: Restricted HR Notice',
      'Message-ID: <wire-hr@company.com>',
      'Date: Thu, 26 Nov 2026 08:00:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Confidential HR content.',
    ].join('\r\n')
    const xmlEscape = (v) => String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
    const wireItems = {
      'wire-email-1': {
        id: 'wire-email-1',
        parentFolderId: 'f-inbox',
        parentChangeKey: 'ck1',
        subject: 'Widevine Certification Follow-up',
        receivedTime: '2026-11-24T10:30:00Z',
        sentTime: '2026-11-24T10:29:00Z',
        hasAttachments: true,
        importance: 'High',
        isRead: false,
        conversationId: 'conv-wire-1',
        internetMessageId: '<wire-1@widevine.example>',
        from: 'support@widevine.example',
        to: 'pm@company.com',
        rawEml: rawEml1,
        size: Buffer.byteLength(rawEml1, 'utf8'),
      },
      'wire-email-2': {
        id: 'wire-email-2',
        parentFolderId: 'f-wv',
        parentChangeKey: 'ck3',
        subject: 'Re: Widevine Certification Follow-up',
        receivedTime: '2026-11-24T11:30:00Z',
        sentTime: '2026-11-24T11:29:00Z',
        hasAttachments: false,
        importance: 'Normal',
        isRead: true,
        conversationId: 'conv-wire-1',
        internetMessageId: '<wire-2@widevine.example>',
        from: 'pm@company.com',
        to: 'support@widevine.example',
        rawEml: rawEml2,
        size: Buffer.byteLength(rawEml2, 'utf8'),
      },
      'wire-email-3': {
        id: 'wire-email-3',
        parentFolderId: 'f-inbox',
        parentChangeKey: 'ck1',
        subject: 'Quarterly Archive Note',
        receivedTime: '2026-11-25T09:15:00Z',
        sentTime: '2026-11-25T09:14:00Z',
        hasAttachments: false,
        importance: 'Normal',
        isRead: true,
        conversationId: 'conv-wire-3',
        internetMessageId: '<wire-3@widevine.example>',
        from: 'alerts@company.com',
        to: 'pm@company.com',
        rawEml: rawEml3,
        size: Buffer.byteLength(rawEml3, 'utf8'),
      },
      'wire-email-hr': {
        id: 'wire-email-hr',
        parentFolderId: 'f-hr',
        parentChangeKey: 'ck4',
        subject: 'Restricted HR Notice',
        receivedTime: '2026-11-26T08:00:00Z',
        sentTime: '2026-11-26T07:59:00Z',
        hasAttachments: false,
        importance: 'Normal',
        isRead: false,
        conversationId: 'conv-wire-hr',
        internetMessageId: '<wire-hr@company.com>',
        from: 'hr@company.com',
        to: 'pm@company.com',
        rawEml: rawEmlHr,
        size: Buffer.byteLength(rawEmlHr, 'utf8'),
      },
    }
    const observed = {
      ntlmHandshakes: 0,
      soapActions: [],
      sawSend: false,
      soapBodies: [],
      retryUpdateAttempts: 0,
      retryCreateCalls: 0,
      findItemPages: [],
      mimeRequests: [],
    }

    server = https.createServer({ key, cert }, async (req, res) => {
      const auth = String(req.headers.authorization || '')
      if (req.method === 'GET' && auth.startsWith('NTLM ')) {
        observed.ntlmHandshakes += 1
        res.writeHead(401, { 'WWW-Authenticate': type2Header, Connection: 'keep-alive' })
        res.end()
        return
      }

      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = Buffer.concat(chunks).toString('utf8')

      if (!auth.startsWith('NTLM ')) {
        res.writeHead(401, { 'WWW-Authenticate': 'NTLM' })
        res.end()
        return
      }

      observed.soapBodies.push(body)

      if (/SendItem|MessageDisposition="Send/i.test(body)) {
        observed.sawSend = true
      }

      // Strict Exchange EWS schema validation: reject known invalid FieldURIs / enum values / malformed XML
      const restrictionMatch = body.match(/<m:Restriction>[\s\S]*?<\/m:Restriction>/)
      if (restrictionMatch) {
        const restrictionXml = restrictionMatch[0]
        if (/FieldURI="item:Body"|FieldURI="message:From"/.test(restrictionXml)) {
          res.writeHead(500, { 'Content-Type': 'text/xml; charset=utf-8' })
          res.end('ErrorUnsupportedPathForQuery')
          return
        }
        if (/FieldURI="item:Importance"[\s\S]*?<t:Constant Value="2"/.test(restrictionXml)) {
          res.writeHead(500, { 'Content-Type': 'text/xml; charset=utf-8' })
          res.end('ErrorSchemaValidation: Importance must be High/Normal/Low')
          return
        }
      }
      if (/<t:EmailAddress>[^<]*<[^/]/i.test(body)) {
        res.writeHead(500, { 'Content-Type': 'text/xml; charset=utf-8' })
        res.end('ErrorSchemaValidation: unescaped angle bracket in EmailAddress')
        return
      }

      let responseXml = ''
      if (body.includes('GetFolder')) {
        observed.soapActions.push('GetFolder')
        responseXml = soapEnvelope(`
          <m:GetFolderResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:GetFolderResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:Folders>
                  <t:Folder>
                    <t:FolderId Id="root-folder-id" ChangeKey="ck0"/>
                    <t:DisplayName>Top of Information Store</t:DisplayName>
                  </t:Folder>
                </m:Folders>
              </m:GetFolderResponseMessage>
            </m:ResponseMessages>
          </m:GetFolderResponse>
        `)
      } else if (body.includes('FindFolder')) {
        observed.soapActions.push('FindFolder')
        responseXml = soapEnvelope(`
          <m:FindFolderResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:FindFolderResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:RootFolder IndexedPagingOffset="4" TotalItemsInView="4" IncludesLastItemInRange="true">
                  <t:Folders>
                    <t:Folder>
                      <t:FolderId Id="f-inbox" ChangeKey="ck1"/>
                      <t:ParentFolderId Id="root-folder-id" ChangeKey="ck0"/>
                      <t:FolderClass>IPF.Note</t:FolderClass>
                      <t:DisplayName>收件箱</t:DisplayName>
                    </t:Folder>
                    <t:Folder>
                      <t:FolderId Id="f-cert" ChangeKey="ck2"/>
                      <t:ParentFolderId Id="root-folder-id" ChangeKey="ck0"/>
                      <t:FolderClass>IPF.Note</t:FolderClass>
                      <t:DisplayName>认证项目</t:DisplayName>
                    </t:Folder>
                    <t:Folder>
                      <t:FolderId Id="f-wv" ChangeKey="ck3"/>
                      <t:ParentFolderId Id="f-cert" ChangeKey="ck2"/>
                      <t:FolderClass>IPF.Note</t:FolderClass>
                      <t:DisplayName>Widevine</t:DisplayName>
                    </t:Folder>
                    <t:Folder>
                      <t:FolderId Id="f-hr" ChangeKey="ck4"/>
                      <t:ParentFolderId Id="root-folder-id" ChangeKey="ck0"/>
                      <t:FolderClass>IPF.Note</t:FolderClass>
                      <t:DisplayName>人事资料</t:DisplayName>
                    </t:Folder>
                  </t:Folders>
                </m:RootFolder>
              </m:FindFolderResponseMessage>
            </m:ResponseMessages>
          </m:FindFolderResponse>
        `)
      } else if (body.includes('GetConversationItems')) {
        observed.soapActions.push('GetConversationItems')
        const isMixed = body.includes('Id="conv-mixed"')
        const secondFolder = isMixed ? 'f-hr' : 'f-wv'
        responseXml = soapEnvelope(`
          <m:GetConversationItemsResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:GetConversationItemsResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:Conversation>
                  <t:ConversationId Id="${isMixed ? 'conv-mixed' : 'conv-wire-1'}"/>
                  <t:ConversationNodes>
                    <t:ConversationNode>
                      <t:InternetMessageId>&lt;wire-1@widevine.example&gt;</t:InternetMessageId>
                      <t:Items>
                        <t:Message>
                          <t:ItemId Id="wire-email-1" ChangeKey="ck-m1"/>
                          <t:ParentFolderId Id="f-inbox" ChangeKey="ck1"/>
                          <t:Subject>Widevine Certification Follow-up</t:Subject>
                          <t:Body BodyType="Text">Root thread message</t:Body>
                          <t:DateTimeReceived>2026-11-24T10:30:00Z</t:DateTimeReceived>
                          <t:DateTimeSent>2026-11-24T10:29:00Z</t:DateTimeSent>
                          <t:ConversationId Id="${isMixed ? 'conv-mixed' : 'conv-wire-1'}"/>
                          <t:InternetMessageId>&lt;wire-1@widevine.example&gt;</t:InternetMessageId>
                          <t:From><t:Mailbox><t:EmailAddress>support@widevine.example</t:EmailAddress></t:Mailbox></t:From>
                          <t:IsRead>false</t:IsRead>
                        </t:Message>
                      </t:Items>
                    </t:ConversationNode>
                    <t:ConversationNode>
                      <t:InternetMessageId>&lt;wire-2@widevine.example&gt;</t:InternetMessageId>
                      <t:ParentInternetMessageId>&lt;wire-1@widevine.example&gt;</t:ParentInternetMessageId>
                      <t:Items>
                        <t:Message>
                          <t:ItemId Id="wire-email-2" ChangeKey="ck-m2"/>
                          <t:ParentFolderId Id="${secondFolder}" ChangeKey="ck3"/>
                          <t:Subject>Re: Widevine Certification Follow-up</t:Subject>
                          <t:Body BodyType="Text">Reply in thread</t:Body>
                          <t:DateTimeReceived>2026-11-24T11:30:00Z</t:DateTimeReceived>
                          <t:DateTimeSent>2026-11-24T11:29:00Z</t:DateTimeSent>
                          <t:ConversationId Id="${isMixed ? 'conv-mixed' : 'conv-wire-1'}"/>
                          <t:InternetMessageId>&lt;wire-2@widevine.example&gt;</t:InternetMessageId>
                          <t:InReplyTo>&lt;wire-1@widevine.example&gt;</t:InReplyTo>
                          <t:References>&lt;wire-1@widevine.example&gt;</t:References>
                          <t:From><t:Mailbox><t:EmailAddress>pm@company.com</t:EmailAddress></t:Mailbox></t:From>
                          <t:IsRead>true</t:IsRead>
                        </t:Message>
                      </t:Items>
                    </t:ConversationNode>
                  </t:ConversationNodes>
                </m:Conversation>
              </m:GetConversationItemsResponseMessage>
            </m:ResponseMessages>
          </m:GetConversationItemsResponse>
        `)
      } else if (body.includes('FindItem')) {
        observed.soapActions.push('FindItem')
        const folderIdMatch = body.match(/<(?:[a-z]+:)?ParentFolderIds>[\s\S]*?<(?:[a-z]+:)?FolderId[^>]*\bId="([^"]+)"/)
        const folderId = folderIdMatch?.[1] || 'f-inbox'
        const viewMatch = body.match(/<(?:[a-z]+:)?IndexedPageItemView\b([^>]*)/)
        const maxEntriesMatch = viewMatch?.[1]?.match(/MaxEntriesReturned="(\d+)"/)
        const offsetMatch = viewMatch?.[1]?.match(/Offset="(\d+)"/)
        const offset = offsetMatch ? Number(offsetMatch[1]) : 0
        const maxEntries = maxEntriesMatch ? Number(maxEntriesMatch[1]) : 100
        const hasSearchCriteria = body.includes('QueryString')
          || Boolean(restrictionMatch && /FieldURI="item:Subject"|FieldURI="item:Importance"/.test(restrictionMatch[0]))

        let folderPool
        if (folderId === 'f-wv') {
          folderPool = [wireItems['wire-email-2']]
        } else if (folderId === 'f-hr') {
          folderPool = [wireItems['wire-email-hr']]
        } else {
          folderPool = hasSearchCriteria
            ? [wireItems['wire-email-1']]
            : [wireItems['wire-email-1'], wireItems['wire-email-3']]
        }

        const pageItems = folderPool.slice(offset, offset + maxEntries)
        const nextOffset = offset + pageItems.length
        const totalItemsInView = folderPool.length
        const includesLast = nextOffset >= totalItemsInView ? 'true' : 'false'

        observed.findItemPages.push({
          folderId,
          offset,
          maxEntries,
          returned: pageItems.length,
          total: totalItemsInView,
          includesLast,
        })

        const itemsXml = pageItems.map((item) => `
          <t:Message>
            <t:ItemId Id="${item.id}" ChangeKey="ck-m1"/>
            <t:ParentFolderId Id="${item.parentFolderId}" ChangeKey="${item.parentChangeKey}"/>
            <t:Subject>${xmlEscape(item.subject)}</t:Subject>
            <t:DateTimeReceived>${item.receivedTime}</t:DateTimeReceived>
            <t:DateTimeSent>${item.sentTime}</t:DateTimeSent>
            <t:HasAttachments>${item.hasAttachments ? 'true' : 'false'}</t:HasAttachments>
            <t:Size>${item.size}</t:Size>
            <t:Importance>${item.importance}</t:Importance>
            <t:IsDraft>false</t:IsDraft>
            <t:ConversationId Id="${item.conversationId}"/>
            <t:InternetMessageId>${xmlEscape(item.internetMessageId)}</t:InternetMessageId>
            <t:From><t:Mailbox><t:EmailAddress>${xmlEscape(item.from)}</t:EmailAddress></t:Mailbox></t:From>
            <t:IsRead>${item.isRead ? 'true' : 'false'}</t:IsRead>
          </t:Message>
        `).join('')

        responseXml = soapEnvelope(`
          <m:FindItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:FindItemResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:RootFolder IndexedPagingOffset="${nextOffset}" TotalItemsInView="${totalItemsInView}" IncludesLastItemInRange="${includesLast}">
                  <t:Items>${itemsXml}</t:Items>
                </m:RootFolder>
              </m:FindItemResponseMessage>
            </m:ResponseMessages>
          </m:FindItemResponse>
        `)
      } else if (body.includes('GetItem')) {
        observed.soapActions.push('GetItem')
        if (body.includes('Id="wire-reply-readback-fail"')) {
          responseXml = soapEnvelope(`
            <m:GetItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
              <m:ResponseMessages>
                <m:GetItemResponseMessage ResponseClass="Error">
                  <m:MessageText>The specified object was not found in the store.</m:MessageText>
                  <m:ResponseCode>ErrorItemNotFound</m:ResponseCode>
                </m:GetItemResponseMessage>
              </m:ResponseMessages>
            </m:GetItemResponse>
          `)
        } else if (body.includes('Id="wire-reply-draft-1"') || body.includes('Id="wire-reply-all-draft-2"') || body.includes('Id="wire-reply-retry-draft"')) {
          const isAll = body.includes('Id="wire-reply-all-draft-2"')
          const draftId = body.includes('Id="wire-reply-retry-draft"')
            ? 'wire-reply-retry-draft'
            : (isAll ? 'wire-reply-all-draft-2' : 'wire-reply-draft-1')
          const ccXml = isAll
            ? '<t:CcRecipients><t:Mailbox><t:EmailAddress>cc@widevine.example</t:EmailAddress></t:Mailbox></t:CcRecipients>'
            : ''
          responseXml = soapEnvelope(`
            <m:GetItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
              <m:ResponseMessages>
                <m:GetItemResponseMessage ResponseClass="Success">
                  <m:ResponseCode>NoError</m:ResponseCode>
                  <m:Items>
                    <t:Message>
                      <t:ItemId Id="${draftId}" ChangeKey="ck-rd1"/>
                      <t:Subject>RE: Widevine Certification Follow-up</t:Subject>
                      <t:IsDraft>true</t:IsDraft>
                      <t:ToRecipients><t:Mailbox><t:EmailAddress>support@widevine.example</t:EmailAddress></t:Mailbox></t:ToRecipients>
                      ${ccXml}
                    </t:Message>
                  </m:Items>
                </m:GetItemResponseMessage>
              </m:ResponseMessages>
            </m:GetItemResponse>
          `)
        } else {
          const wantsMime = body.includes('item:MimeContent')
          const isMixedAnchor = body.includes('Id="wire-email-mixed"')
          const isReadbackFailAnchor = body.includes('Id="wire-email-readback-fail"')
          const isRetryOverrideAnchor = body.includes('Id="wire-email-retry-override"')
          const isItem2 = body.includes('Id="wire-email-2"')
          const isItem3 = body.includes('Id="wire-email-3"')
          const isItemHr = body.includes('Id="wire-email-hr"')
          const itemId = isMixedAnchor
            ? 'wire-email-mixed'
            : (isReadbackFailAnchor
              ? 'wire-email-readback-fail'
              : (isRetryOverrideAnchor
                ? 'wire-email-retry-override'
                : (isItemHr
                  ? 'wire-email-hr'
                  : (isItem3
                    ? 'wire-email-3'
                    : (isItem2 ? 'wire-email-2' : 'wire-email-1')))))
          const wireItem = wireItems[itemId] || wireItems['wire-email-1']
          const convId = isMixedAnchor ? 'conv-mixed' : wireItem.conversationId
          if (wantsMime) {
            observed.mimeRequests.push(itemId)
          }
          const mimeXml = wantsMime
            ? `<t:MimeContent CharacterSet="UTF-8">${Buffer.from(wireItem.rawEml, 'utf8').toString('base64')}</t:MimeContent>`
            : ''
          const attachmentsXml = itemId === 'wire-email-2' || itemId === 'wire-email-3' || itemId === 'wire-email-hr'
            ? ''
            : `
                      <t:Attachments>
                        <t:FileAttachment>
                          <t:AttachmentId Id="att-file-1"/>
                          <t:Name>report.txt</t:Name>
                          <t:ContentType>text/plain</t:ContentType>
                          <t:Size>11</t:Size>
                          <t:IsInline>false</t:IsInline>
                        </t:FileAttachment>
                        <t:ItemAttachment>
                          <t:AttachmentId Id="att-item-2"/>
                          <t:Name>Forwarded Email</t:Name>
                          <t:ContentType>message/rfc822</t:ContentType>
                          <t:Size>128</t:Size>
                          <t:IsInline>false</t:IsInline>
                        </t:ItemAttachment>
                      </t:Attachments>`
          // Deliberately omit <t:Flag> to mirror real Exchange unflagged messages!
          responseXml = soapEnvelope(`
            <m:GetItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
              <m:ResponseMessages>
                <m:GetItemResponseMessage ResponseClass="Success">
                  <m:ResponseCode>NoError</m:ResponseCode>
                  <m:Items>
                    <t:Message>
                      <t:ItemId Id="${itemId}" ChangeKey="ck-m1"/>
                      <t:ParentFolderId Id="${wireItem.parentFolderId}" ChangeKey="${wireItem.parentChangeKey}"/>
                      ${mimeXml}
                      <t:Subject>${xmlEscape(wireItem.subject)}</t:Subject>
                      <t:Body BodyType="HTML">&lt;p&gt;Hello from &lt;b&gt;Widevine&lt;/b&gt; support!&lt;/p&gt;</t:Body>
                      <t:DateTimeReceived>${wireItem.receivedTime}</t:DateTimeReceived>
                      <t:DateTimeSent>${wireItem.sentTime}</t:DateTimeSent>
                      <t:Size>${wireItem.size}</t:Size>
                      <t:HasAttachments>${wireItem.hasAttachments ? 'true' : 'false'}</t:HasAttachments>
                      ${attachmentsXml}
                      <t:Importance>${wireItem.importance}</t:Importance>
                      <t:IsDraft>false</t:IsDraft>
                      <t:ConversationId Id="${convId}"/>
                      <t:InternetMessageId>${xmlEscape(wireItem.internetMessageId)}</t:InternetMessageId>
                      <t:From><t:Mailbox><t:EmailAddress>${xmlEscape(wireItem.from)}</t:EmailAddress></t:Mailbox></t:From>
                      <t:ToRecipients><t:Mailbox><t:EmailAddress>${xmlEscape(wireItem.to)}</t:EmailAddress></t:Mailbox></t:ToRecipients>
                      <t:IsRead>${wireItem.isRead ? 'true' : 'false'}</t:IsRead>
                    </t:Message>
                  </m:Items>
                </m:GetItemResponseMessage>
              </m:ResponseMessages>
            </m:GetItemResponse>
          `)
        }
      } else if (body.includes('GetAttachment')) {
        observed.soapActions.push('GetAttachment')
        if (body.includes('att-item-2')) {
          responseXml = soapEnvelope(`
            <m:GetAttachmentResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
              <m:ResponseMessages>
                <m:GetAttachmentResponseMessage ResponseClass="Success">
                  <m:ResponseCode>NoError</m:ResponseCode>
                  <m:Attachments>
                    <t:ItemAttachment>
                      <t:AttachmentId Id="att-item-2"/>
                      <t:Name>Forwarded Email</t:Name>
                      <t:ContentType>message/rfc822</t:ContentType>
                      <t:Message>
                        <t:Subject>Inner email without MimeContent</t:Subject>
                      </t:Message>
                    </t:ItemAttachment>
                  </m:Attachments>
                </m:GetAttachmentResponseMessage>
              </m:ResponseMessages>
            </m:GetAttachmentResponse>
          `)
        } else {
          const payloadB64 = Buffer.from('hello world', 'utf8').toString('base64')
          responseXml = soapEnvelope(`
            <m:GetAttachmentResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
              <m:ResponseMessages>
                <m:GetAttachmentResponseMessage ResponseClass="Success">
                  <m:ResponseCode>NoError</m:ResponseCode>
                  <m:Attachments>
                    <t:FileAttachment>
                      <t:AttachmentId Id="att-file-1"/>
                      <t:Name>report.txt</t:Name>
                      <t:ContentType>text/plain</t:ContentType>
                      <t:Size>11</t:Size>
                      <t:Content>${payloadB64}</t:Content>
                    </t:FileAttachment>
                  </m:Attachments>
                </m:GetAttachmentResponseMessage>
              </m:ResponseMessages>
            </m:GetAttachmentResponse>
          `)
        }
      } else if (body.includes('UpdateItem')) {
        observed.soapActions.push('UpdateItem')
        if (body.includes('Id="wire-reply-retry-draft"')) {
          observed.retryUpdateAttempts += 1
          if (observed.retryUpdateAttempts === 1) {
            res.writeHead(503, { 'Content-Type': 'text/xml; charset=utf-8' })
            res.end('ErrorServerBusy')
            return
          }
        }
        const updatedId = body.includes('Id="wire-reply-retry-draft"')
          ? 'wire-reply-retry-draft'
          : (body.includes('Id="wire-reply-all-draft-2"') ? 'wire-reply-all-draft-2' : 'wire-email-1')
        responseXml = soapEnvelope(`
          <m:UpdateItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:UpdateItemResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:Items>
                  <t:Message>
                    <t:ItemId Id="${updatedId}" ChangeKey="ck-m1-updated"/>
                  </t:Message>
                </m:Items>
                <m:ConflictResults>
                  <t:Count>0</t:Count>
                </m:ConflictResults>
              </m:UpdateItemResponseMessage>
            </m:ResponseMessages>
          </m:UpdateItemResponse>
        `)
      } else if (body.includes('CreateItem')) {
        observed.soapActions.push('CreateItem')
        let createdId = 'wire-draft-99'
        if (body.includes('<t:ReplyToItem') || body.includes('<t:ReplyAllToItem')) {
          if (!body.includes('MessageDisposition="SaveOnly"') || !body.includes('<t:DistinguishedFolderId Id="drafts"')) {
            res.writeHead(500, { 'Content-Type': 'text/xml; charset=utf-8' })
            res.end('ErrorPolicyViolation: Reply must use MessageDisposition=SaveOnly into drafts')
            return
          }
          if (body.includes('Id="wire-email-readback-fail"')) {
            createdId = 'wire-reply-readback-fail'
          } else if (body.includes('Id="wire-email-retry-override"')) {
            observed.retryCreateCalls += 1
            createdId = 'wire-reply-retry-draft'
          } else {
            createdId = body.includes('<t:ReplyAllToItem') ? 'wire-reply-all-draft-2' : 'wire-reply-draft-1'
          }
        }
        responseXml = soapEnvelope(`
          <m:CreateItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:CreateItemResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:Items>
                  <t:Message>
                    <t:ItemId Id="${createdId}" ChangeKey="ck-d99"/>
                  </t:Message>
                </m:Items>
              </m:CreateItemResponseMessage>
            </m:ResponseMessages>
          </m:CreateItemResponse>
        `)
      } else {
        res.writeHead(400)
        res.end('Unsupported SOAP op')
        return
      }

      // Return gzip-compressed SOAP response to exercise gzip decompression over NTLM.
      const gz = gzipSync(Buffer.from(responseXml, 'utf8'))
      res.writeHead(200, {
        'Content-Type': 'text/xml; charset=utf-8',
        'Content-Encoding': 'gzip',
        'Content-Length': gz.byteLength,
      })
      res.end(gz)
    })

    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
    const port = server.address().port
    const serverUrl = `https://127.0.0.1:${port}/EWS/Exchange.asmx`

    const ewsClient = createEwsClient({
      serverUrl,
      email: 'pm@company.com',
      domain: 'CORP',
      username: 'pm',
      password: 'test-ntlm-password',
      timeoutMs: 10000,
      retryDelaysMs: [5, 10, 20],
      rejectUnauthorized: false, // Self-signed localhost test cert ONLY
    })

    const state = {
      access: { mode: 'whitelist', folders: ['收件箱', '认证项目/Widevine'], emergencyLock: false },
    }

    const listed = await listFolders({ ewsClient, state, readableOnly: false })
    assert.deepEqual(
      listed.folders,
      [
        { path: '收件箱', name: '收件箱', readable: true },
        { path: '认证项目', name: '认证项目', readable: false },
        { path: '认证项目/Widevine', name: 'Widevine', readable: true },
        { path: '人事资料', name: '人事资料', readable: false },
      ],
    )

    // 1. Search with query + from + quotes uses AQS QueryString (never invalid item:Body/message:From Restriction)
    const searched = await searchEmails({
      ewsClient,
      state,
      limits: { maxSearchResults: 100, maxBodyChars: 20000 },
      args: { folder: '收件箱', query: 'Widevine "cert"', from: 'support@widevine.example' },
    })
    assert.equal(searched.emails.length, 1)
    assert.equal(searched.emails[0].id, 'wire-email-1')
    assert.equal(searched.emails[0].subject, 'Widevine Certification Follow-up')

    // 2. Search with important_only uses string "High" (not numeric 2) and quote-escaped Subject
    const impSearched = await searchEmails({
      ewsClient,
      state,
      limits: { maxSearchResults: 100, maxBodyChars: 20000 },
      args: { folder: '收件箱', subject: 'Widevine "v2"', important_only: true },
    })
    assert.equal(impSearched.emails.length, 1)

    const read = await readEmail({
      ewsClient,
      state,
      limits: { maxBodyChars: 20000 },
      args: { email_id: 'wire-email-1' },
    })
    assert.equal(read.id, 'wire-email-1')
    assert.equal(read.message_id, '<wire-1@widevine.example>')
    assert.equal(read.body_text, 'Hello from Widevine support!')
    assert.equal(read.folder, '收件箱')

    // 3. Thread reconstruction over real GetConversationItems (allowed + mixed-folder PERM_001)
    const thread = await getThread({
      ewsClient,
      state,
      limits: { maxBodyChars: 20000 },
      args: { email_id: 'wire-email-1' },
    })
    assert.deepEqual(thread.emails.map((e) => e.id), ['wire-email-1', 'wire-email-2'])
    assert.equal(thread.emails[1].folder, '认证项目/Widevine')

    await assert.rejects(
      () => getThread({
        ewsClient,
        state,
        limits: { maxBodyChars: 20000 },
        args: { email_id: 'wire-email-mixed' },
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )

    // 4. Mark an unflagged email (no <t:Flag> in GetItem) as flagged over real UpdateItem
    const marked = await markEmail({
      ewsClient,
      state,
      args: { email_id: 'wire-email-1', is_flagged: true },
    })
    assert.deepEqual(marked, { updated: true })

    // 5. Download FileAttachment works; ItemAttachment without MIME rejects cleanly with ATT_001 (never silent 0-byte file)
    const attOutDir = await mkdtemp(join(tmpdir(), 'dsh-ex-wire-att-'))
    try {
      const att = await downloadAttachment({
        ewsClient,
        state,
        limits: { maxAttachmentBytes: 25 * 1024 * 1024 },
        args: { email_id: 'wire-email-1', attachment_id: 'att-file-1', save_path: attOutDir },
      })
      assert.equal(att.size, 11)
      assert.equal(await readFile(att.file_path, 'utf8'), 'hello world')

      await assert.rejects(
        () => downloadAttachment({
          ewsClient,
          state,
          limits: { maxAttachmentBytes: 25 * 1024 * 1024 },
          args: { email_id: 'wire-email-1', attachment_id: 'att-item-2', save_path: attOutDir },
        }),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
      )
    } finally {
      await rm(attOutDir, { recursive: true, force: true })
    }

    // 6. Save draft with RFC-5322 "Display Name <email>" recipient + & character
    const draft = await saveDraft({
      ewsClient,
      state,
      args: {
        to: ['Widevine & Support <support@widevine.example>'],
        subject: 'Re: Widevine Certification Follow-up',
        body_text: 'Gentle follow-up draft',
        in_reply_to: 'wire-email-1',
      },
    })
    assert.equal(draft.draft_id, 'wire-draft-99')

    // 7. Native EWS Reply draft (default Reply on HTML email with plain-text bodyText -> HTML BodyPrefix, no UpdateItem)
    const updateCountBeforeReply = observed.soapActions.filter((a) => a === 'UpdateItem').length
    const replyDraftRes = await ewsClient.createReplyDraft({
      emailId: 'wire-email-1',
      replyAll: false,
      bodyText: 'Thanks & noted!\nWill share logs <today>.',
    })
    assert.equal(replyDraftRes.draftId, 'wire-reply-draft-1')
    assert.equal(replyDraftRes.subject, 'RE: Widevine Certification Follow-up')
    assert.deepEqual(replyDraftRes.to, ['support@widevine.example'])
    assert.deepEqual(replyDraftRes.cc, [])
    assert.equal(observed.soapActions.filter((a) => a === 'UpdateItem').length, updateCountBeforeReply)
    const replySoap = observed.soapBodies.find((b) => b.includes('<t:ReplyToItem'))
    assert.ok(replySoap, 'expected <t:ReplyToItem> SOAP body')
    assert.ok(replySoap.includes('MessageDisposition="SaveOnly"'))
    assert.ok(replySoap.includes('<t:DistinguishedFolderId Id="drafts"'))
    assert.ok(replySoap.includes('<t:ReferenceItemId Id="wire-email-1"'))
    assert.ok(
      replySoap.includes(
        '<t:NewBodyContent BodyType="HTML">&lt;div&gt;Thanks &amp;amp; noted!&lt;br/&gt;Will share logs &amp;lt;today&amp;gt;.&lt;/div&gt;</t:NewBodyContent>',
      ),
    )

    // 8. Native EWS Reply All draft with explicit overrides (cc: [], bcc, subject -> post-save UpdateItem)
    const replyAllRes = await ewsClient.createReplyDraft({
      emailId: 'wire-email-1',
      replyAll: true,
      bodyText: 'Looping in audit.',
      cc: [],
      bcc: ['audit@company.com'],
      subject: 'RE: Custom Subject',
    })
    assert.equal(replyAllRes.draftId, 'wire-reply-all-draft-2')
    assert.equal(replyAllRes.subject, 'RE: Custom Subject')
    assert.deepEqual(replyAllRes.to, ['support@widevine.example'])
    assert.deepEqual(replyAllRes.cc, [])
    const replyAllSoap = observed.soapBodies.find((b) => b.includes('<t:ReplyAllToItem'))
    assert.ok(replyAllSoap, 'expected <t:ReplyAllToItem> SOAP body')
    const replyUpdateSoap = observed.soapBodies.find((b) => b.includes('UpdateItem') && b.includes('Id="wire-reply-all-draft-2"'))
    assert.ok(replyUpdateSoap, 'expected UpdateItem for reply-all draft overrides')
    assert.ok(replyUpdateSoap.includes('<t:DeleteItemField><t:FieldURI FieldURI="message:CcRecipients"'))
    assert.ok(replyUpdateSoap.includes('audit@company.com'))
    assert.ok(replyUpdateSoap.includes('RE: Custom Subject'))

    // 9. Post-save read-back bind failure: degrades gracefully when no overrides; propagates error when overrides exist
    const fallbackRes = await ewsClient.createReplyDraft({
      emailId: 'wire-email-readback-fail',
      replyAll: false,
      bodyText: 'Checking in.',
    })
    assert.equal(fallbackRes.draftId, 'wire-reply-readback-fail')
    assert.equal(fallbackRes.subject, 'RE: Widevine Certification Follow-up')
    assert.deepEqual(fallbackRes.to, ['support@widevine.example'])

    await assert.rejects(
      () => ewsClient.createReplyDraft({
        emailId: 'wire-email-readback-fail',
        replyAll: false,
        bodyText: 'Checking in.',
        subject: 'Must Fail',
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001,
    )

    // 10. Transient RATE_001 during post-save override Update retries ONLY Bind+Update, never re-invoking reply.Save (no duplicate drafts)
    const retryOverrideRes = await ewsClient.createReplyDraft({
      emailId: 'wire-email-retry-override',
      replyAll: false,
      bodyText: 'Retry override body.',
      subject: 'RE: Retried Override',
    })
    assert.equal(retryOverrideRes.draftId, 'wire-reply-retry-draft')
    assert.equal(retryOverrideRes.subject, 'RE: Retried Override')
    assert.equal(observed.retryCreateCalls, 1, 'reply.Save(Drafts) must execute only once when UpdateItem hits RATE_001')
    assert.equal(observed.retryUpdateAttempts, 2, 'UpdateItem must retry against the already-saved draftId')

    // 11. exportEmailMime over real GetItem(item:MimeContent): 0600 RFC 822 .eml + attachment + PERM_001 on 人事资料
    const emlOutDir = await mkdtemp(join(tmpdir(), 'dsh-ex-wire-eml-'))
    try {
      const exported = await exportEmailMime({
        ewsClient,
        state,
        limits: { maxEmailExportBytes: 50 * 1024 * 1024, maxAttachmentBytes: 25 * 1024 * 1024 },
        args: { email_id: 'wire-email-1', save_path: emlOutDir, include_attachments: true },
      })
      assert.equal(exported.content_type, 'message/rfc822')
      assert.equal(exported.folder, '收件箱')
      assert.equal(exported.size, Buffer.byteLength(rawEml1, 'utf8'))
      assert.equal((await stat(exported.file_path)).mode & 0o777, 0o600)
      assert.equal(await readFile(exported.file_path, 'utf8'), rawEml1)
      assert.equal(exported.attachments.length, 1)
      assert.equal(exported.attachments[0].file_name, 'report.txt')
      assert.equal((await stat(exported.attachments[0].file_path)).mode & 0o777, 0o600)
      assert.equal(await readFile(exported.attachments[0].file_path, 'utf8'), 'hello world')
      assert.equal(exported.skipped_attachments.length, 1)
      assert.equal(exported.skipped_attachments[0].code, ERROR_CODES.ATT_001)

      await assert.rejects(
        () => exportEmailMime({
          ewsClient,
          state,
          limits: { maxEmailExportBytes: 50 * 1024 * 1024, maxAttachmentBytes: 25 * 1024 * 1024 },
          args: { email_id: 'wire-email-hr', save_path: emlOutDir },
        }),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )
      assert.equal(observed.mimeRequests.includes('wire-email-hr'), false)
    } finally {
      await rm(emlOutDir, { recursive: true, force: true })
    }

    // 12. runLocalBackup over real paginated FindItem (IndexedPagingOffset) + GetItem(item:MimeContent) + second-run deduplication
    const backupDir = await mkdtemp(join(tmpdir(), 'dsh-ex-wire-backup-'))
    try {
      observed.findItemPages.length = 0
      const firstBackup = await runLocalBackup({
        ewsClient,
        readLiveState: async () => state,
        limits: { maxEmailExportBytes: 50 * 1024 * 1024 },
        backupDir,
        range: 'all',
        pageSize: 1,
      })
      assert.equal(firstBackup.outcome, 'ok')
      assert.equal(firstBackup.foldersScanned, 2)
      assert.equal(firstBackup.savedCount, 3)
      assert.equal(firstBackup.skippedCount, 0)
      assert.equal(firstBackup.failedCount, 0)

      const inboxPages = observed.findItemPages.filter((p) => p.folderId === 'f-inbox')
      assert.equal(inboxPages.length, 2)
      assert.equal(inboxPages[0].offset, 0)
      assert.equal(inboxPages[0].includesLast, 'false')
      assert.equal(inboxPages[1].offset, 1)
      assert.equal(inboxPages[1].includesLast, 'true')

      const inboxMonthDir = join(backupDir, '收件箱', '2026-11')
      const inboxFiles = (await readdir(inboxMonthDir)).filter((name) => name.endsWith('.eml'))
      assert.equal(inboxFiles.length, 2)
      const inboxContents = await Promise.all(
        inboxFiles.map(async (name) => {
          const full = join(inboxMonthDir, name)
          assert.equal((await stat(full)).mode & 0o777, 0o600)
          return readFile(full, 'utf8')
        }),
      )
      assert.ok(inboxContents.includes(rawEml1))
      assert.ok(inboxContents.includes(rawEml3))

      const wvMonthDir = join(backupDir, '认证项目', 'Widevine', '2026-11')
      const wvFiles = (await readdir(wvMonthDir)).filter((name) => name.endsWith('.eml'))
      assert.equal(wvFiles.length, 1)
      assert.equal((await stat(join(wvMonthDir, wvFiles[0]))).mode & 0o777, 0o600)
      assert.equal(await readFile(join(wvMonthDir, wvFiles[0]), 'utf8'), rawEml2)

      await assert.rejects(() => stat(join(backupDir, '人事资料')), (err) => err?.code === 'ENOENT')

      const mimeCountBeforeSecond = observed.mimeRequests.length
      const secondBackup = await runLocalBackup({
        ewsClient,
        readLiveState: async () => state,
        limits: { maxEmailExportBytes: 50 * 1024 * 1024 },
        backupDir,
        range: 'all',
        pageSize: 1,
      })
      assert.equal(secondBackup.outcome, 'ok')
      assert.equal(secondBackup.savedCount, 0)
      assert.ok(secondBackup.skippedCount >= 1)
      assert.equal(secondBackup.skippedCount, 3)
      assert.equal(secondBackup.failedCount, 0)
      assert.equal(observed.mimeRequests.length, mimeCountBeforeSecond)
    } finally {
      await rm(backupDir, { recursive: true, force: true })
    }

    assert.equal(observed.sawSend, false)
    assert.ok(observed.soapActions.includes('GetConversationItems'))
    assert.ok(observed.soapActions.includes('UpdateItem'))
    assert.ok(observed.soapActions.includes('GetAttachment'))
    assert.ok(observed.ntlmHandshakes >= 4)
  } finally {
    if (server) {
      server.closeAllConnections?.()
      await new Promise((r) => server.close(r))
    }
    await rm(certDir, { recursive: true, force: true })
  }
})

const REAL_URL = process.env.DSH_EXCHANGE_TEST_URL
const REAL_PASS = process.env.DSH_EXCHANGE_PASSWORD

test(
  'live enterprise Exchange EWS integration (opt-in via DSH_EXCHANGE_TEST_URL)',
  { skip: !REAL_URL || !REAL_PASS },
  async () => {
    const ewsClient = createEwsClient({
      serverUrl: REAL_URL,
      email: process.env.DSH_EXCHANGE_TEST_EMAIL || '',
      domain: process.env.DSH_EXCHANGE_TEST_DOMAIN || '',
      username: process.env.DSH_EXCHANGE_TEST_USERNAME || '',
      password: REAL_PASS,
      timeoutMs: 30000,
    })
    const state = { access: { mode: 'blacklist', folders: [], emergencyLock: false } }
    const folders = await listFolders({ ewsClient, state })
    assert.ok(folders.folders.length > 0)
  },
)
