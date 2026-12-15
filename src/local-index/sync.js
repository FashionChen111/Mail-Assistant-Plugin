import { ERROR_CODES, ExchangeError, throwIfAborted } from '../errors.js'
import { isFolderAllowed } from '../security/permissions.js'

const MAX_SYNC_PAGES = 10000

function isInvalidSyncStateError(err) {
  return err instanceof ExchangeError && err.details?.reason === 'invalid_sync_state'
}

function applyFolderChanges(store, changes, rootId) {
  for (const change of changes ?? []) {
    if (!change || typeof change !== 'object') continue
    if (change.type === 'delete') {
      if (change.id && change.id !== rootId) store.deleteFolder(change.id)
      continue
    }
    const folder = change.folder
    if (!folder?.id || folder.id === rootId) continue
    store.upsertFolder(folder)
  }
}

/**
 * Incrementally sync folder hierarchy and allowed mail folders from EWS into the local SQLite index.
 */
export async function syncLocalIndex({
  store,
  state,
  ewsClient,
  signal,
  checkState,
  onProgress,
  now = new Date(),
}) {
  throwIfAborted(signal)
  if (state.access?.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权同步本地索引', {
      reason: 'emergency_lock',
    })
  }
  const startedAt = now instanceof Date ? now : new Date(now)
  const startedIso = Number.isNaN(startedAt.getTime()) ? new Date().toISOString() : startedAt.toISOString()

  await checkState?.()

  let rootId = store.getMeta('root_folder_id') || ''
  if (!rootId) {
    rootId = String(await ewsClient.getRootFolderId(signal) || '')
    if (rootId) store.setMeta('root_folder_id', rootId)
  }

  let hierarchyState = store.getMeta('hierarchy_sync_state') || ''
  let hierarchyDone = false
  for (let pageNo = 0; pageNo < MAX_SYNC_PAGES; pageNo += 1) {
    throwIfAborted(signal)
    await checkState?.()
    let page
    try {
      page = await ewsClient.syncFolderHierarchy(hierarchyState || null, signal)
    } catch (err) {
      if (isInvalidSyncStateError(err)) {
        store.resetHierarchy()
        hierarchyState = ''
        continue
      }
      throw err
    }
    applyFolderChanges(store, page?.changes, rootId)
    if (page?.syncState) {
      hierarchyState = String(page.syncState)
      store.setMeta('hierarchy_sync_state', hierarchyState)
    }
    if (!page?.moreChangesAvailable) {
      hierarchyDone = true
      break
    }
  }
  if (!hierarchyDone) {
    throw new ExchangeError(ERROR_CODES.NET_001, 'Exchange 目录同步分页过多，已中止本次本地索引同步', {
      reason: 'sync_page_limit',
    })
  }

  const tree = store.rebuildFolderPaths(rootId)
  const allowedFolders = tree.filter((folder) => isFolderAllowed(folder.path, state.access).allowed)
  const allowedIds = new Set(allowedFolders.map((folder) => folder.id))
  store.pruneOutsideFolders(allowedIds)

  let syncedFolders = 0
  let changedMessages = 0
  for (const folder of allowedFolders) {
    throwIfAborted(signal)
    await checkState?.()
    let syncState = store.getFolderSyncState(folder.id) || ''
    let done = false
    for (let pageNo = 0; pageNo < MAX_SYNC_PAGES; pageNo += 1) {
      throwIfAborted(signal)
      let page
      try {
        page = await ewsClient.syncFolderItems(folder.id, syncState || null, signal)
      } catch (err) {
        if (isInvalidSyncStateError(err) && syncState) {
          store.clearFolderSyncState(folder.id)
          store.deleteMessagesByFolder(folder.id)
          syncState = ''
          continue
        }
        throw err
      }
      const changes = Array.isArray(page?.changes) ? page.changes : []
      const deleteIds = []
      const readFlags = []
      const fetchIds = []
      for (const change of changes) {
        if (!change || typeof change !== 'object' || !change.id) continue
        if (change.type === 'delete') deleteIds.push(change.id)
        else if (change.type === 'readFlag') readFlags.push(change)
        else fetchIds.push(change.id)
      }
      for (const rf of readFlags) {
        store.setMessageRead(rf.id, Boolean(rf.isRead))
      }
      const uniqueFetchIds = Array.from(new Set(fetchIds))
      if (uniqueFetchIds.length > 0) {
        const detailsRaw = await ewsClient.getItemsDetails(uniqueFetchIds, signal)
        const details = Array.isArray(detailsRaw) ? detailsRaw : []
        const fetchedIds = new Set(details.map((detail) => String(detail?.id ?? '')))
        const missing = uniqueFetchIds.filter((id) => !fetchedIds.has(id))
        if (missing.length > 0) store.deleteMessagesInFolder(missing, folder.id)
        const accepted = []
        for (const detail of details) {
          const id = String(detail?.id ?? '')
          if (!id) continue
          if (detail.parentFolderId && allowedIds.has(String(detail.parentFolderId))) {
            accepted.push(detail)
          } else {
            store.deleteMessages([id])
          }
        }
        if (accepted.length > 0) {
          changedMessages += store.upsertMessages(accepted)
        }
      }
      if (deleteIds.length > 0) {
        store.deleteMessagesInFolder(deleteIds, folder.id)
      }
      if (page?.syncState) {
        syncState = String(page.syncState)
        store.setFolderSyncState(folder.id, syncState, startedIso)
      }
      onProgress?.({
        folder: folder.path,
        syncedFolders,
        changedMessages,
      })
      if (!page?.moreChangesAvailable) {
        done = true
        break
      }
    }
    if (!done) {
      throw new ExchangeError(ERROR_CODES.NET_001, `文件夹「${folder.path}」同步分页过多，已中止本次本地索引同步`, {
        folder: folder.path,
        reason: 'sync_page_limit',
      })
    }
    syncedFolders += 1
  }

  store.setMeta('initial_sync_complete', '1')
  store.setMeta('last_sync_at', startedIso)
  store.setMeta('last_sync_error', '')
  return {
    folderCount: syncedFolders,
    messageCount: store.getMessageCount(),
    syncState: hierarchyState,
  }
}
