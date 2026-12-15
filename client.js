window.__ModuleLoader__.load({
  id: '@local/dsh-exchange',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useMemo, useRef } = React;

    const NS = 'dsh-exchange';
    const SECTION_ID = 'dsh-exchange';
    const PKG_ID = '@local/dsh-exchange';

    const DICTIONARIES = {
      en: {
        nav: 'Mail Assistant',
        title: 'Mail Assistant',
        subtitle: 'Configure Network Exchange (EWS + NTLM) or Local Outlook (macOS) access and folder-level privacy boundaries. Draft-only; never sends email.',
        loadingText: 'Loading Mail Assistant status...',
        retryBtn: 'Retry',
        emergencyTitle: 'Emergency Access Lock',
        emergencyActive: 'Locked — All Blocked',
        emergencyInactive: 'Normal Access',
        emergencyDescLocked: 'All Exchange tool calls immediately return PERM_001 without contacting the server.',
        emergencyDescUnlocked: 'Immediately block the Agent from reading, searching, or modifying any folder.',
        emergencyLockBtn: 'Lock All Access',
        emergencyUnlockBtn: 'Unlock Access',
        emergencyLockingBtn: 'Updating...',
        emergencyLockedOk: 'Emergency Lock enabled. All Exchange access is blocked immediately.',
        emergencyUnlockedOk: 'Emergency Lock disabled. Folder policy is active again.',
        sectionAccount: 'Mail Source & Connection',
        sourceLabel: 'Mail Source',
        sourceEws: 'Network Exchange (EWS)',
        sourceOutlookLocal: 'Old Outlook — Classic (macOS)',
        sourceOutlookNew: 'New Outlook (Read-only, macOS)',
        sourceEwsShort: 'Exchange (EWS)',
        sourceOutlookLocalShort: 'Old Outlook',
        sourceOutlookNewShort: 'New Outlook',
        sourceOutlookMacOnlyTag: 'macOS only',
        sourceSwitchPreservedHint: 'Each source and mailbox account remembers its own folder permissions while preserving EWS settings, stored credentials, local email, and global Emergency Lock. First-time switches or account changes default to an empty whitelist (all folders blocked) until you load folders and re-authorize.',
        reauthNoticeUnprobedLocal: 'Switched to an unauthorized mail source or account. Folder permissions defaulted to an empty whitelist (all folders blocked) so the previous account\'s rules are not carried over. Click "Load Local Outlook Folders" above, then select folders to authorize and save.',
        reauthNoticeUnprobedNew: 'Switched to an unauthorized mail source or account. Folder permissions defaulted to an empty whitelist (all folders blocked). Click "Load New Outlook Folders" above (requires Full Disk Access), then select folders to authorize and save.',
        reauthNoticeUnprobedEws: 'Switched to an unauthorized mail source or account. Folder permissions defaulted to an empty whitelist (all folders blocked) so the previous account\'s rules are not carried over. Click "Connect & Load Folders" above, then select folders to authorize and save.',
        reauthNoticeProbedEmpty: 'Folders loaded for this account, but no folders are authorized yet (empty whitelist blocks all folders). Check the folders you want to allow (or switch to Blacklist mode) and click Save.',
        reauthNoticeSavedEmpty: 'No folders are currently authorized for this account (empty whitelist blocks all access). Load folders above, select directories to allow, and click Save.',
        savedSuccessReauthNeeded: 'Settings saved. This account currently uses an empty whitelist (all folders blocked) — load folders and select directories to authorize access.',
        errUnverifiedFolders: 'Selected folders do not match the currently probed account. Please reload folders and select again.',
        localEmailLabel: 'Matched Exchange Email Address',
        localEmailPlaceholder: 'user@company.com',
        localEmailHint: 'Enter the uniquely matched Exchange email address in Old/Classic Microsoft Outlook for Mac. This mode uses classic Outlook Automation; no EWS URL or password is required or accessed.',
        localEmailHintNew: 'Enter the uniquely matched Exchange email address shown in New Outlook for Mac. This mode reads the local HxStore cache only (read-only); no EWS URL or password is required or accessed.',
        outlookNoticeTitle: 'Old Outlook — Classic (macOS) Notes',
        outlookNoticePerm: 'Automation permission: First access prompts for macOS Automation permission (System Settings → Privacy & Security → Automation → Microsoft Outlook).',
        outlookNoticeSynced: 'Synced content only: Reads only folders and emails already synced locally in Microsoft Outlook for Mac.',
        outlookNoticeSelfSync: 'Client self-sync: Mail Assistant never connects to EWS in this mode; Microsoft Outlook handles synchronization on its own.',
        outlookVersionGuideTitle: 'How to tell Old vs New Outlook',
        outlookVersionGuideOld: 'Old/Classic Outlook: shows the classic Mail/Calendar/Contacts tabs and folder sidebar, with a "New Outlook" switch at top right.',
        outlookVersionGuideNew: 'New Outlook: uses the modern top search/toolbar layout with no such switch (Outlook menu has "Revert to Legacy Outlook").',
        outlookNewNoticeTitle: 'New Outlook (Read-only, macOS)',
        outlookNewLocalOnly: 'Reads only emails already synced in local New Outlook; never connects to the mail server and needs no server address or password.',
        outlookNewCanDo: 'Can do: browse folders, search emails, list recent emails, read email content, and view related messages in the same conversation.',
        outlookNewCannotDo: 'Cannot do: write drafts or reply/forward, create folders, move, mark, delete, download attachments, export emails, or local backup.',
        outlookNewFda: 'First use requires granting Full Disk Access to the host app in System Settings and restarting it.',
        outlookNewCacheLimit: 'Shows only synced local content; unopened emails may show a summary only, and attachments show basic info only.',
        outlookNewUnsupportedBanner: 'New Outlook mode is only supported on macOS (current environment: {platform}). Please switch back to Network Exchange (EWS).',
        outlookUnsupportedBanner: 'Old Outlook mode is only supported on macOS (current environment: {platform}). Please switch back to Network Exchange (EWS).',
        probeLocalBtn: 'Load Old Outlook Folders',
        probingLocalBtn: 'Loading...',
        probeNewBtn: 'Load New Outlook Folders',
        probingNewBtn: 'Loading...',
        probeLocalSuccess: 'Loaded {count} mail folder(s) from local Microsoft Outlook (Old Outlook).',
        probeNewSuccess: 'Loaded {count} mail folder(s) from New Outlook local cache.',
        folderEmptyLocal: 'Click "Load Old Outlook Folders" above to load your synced classic Outlook folder tree.',
        folderEmptyNew: 'Click "Load New Outlook Folders" above to read folders from the New Outlook local cache (Full Disk Access required).',
        backupBlockedLocalConfig: 'Enter and save a valid matched Exchange email address for Old Outlook first.',
        backupBlockedNewOutlook: 'New Outlook mode is read-only and its cache has no raw MIME; local .eml backup is unavailable. Use EWS or Old Outlook for backup.',
        backupBlockedUnsupportedPlatform: 'Outlook local modes are only supported on macOS.',
        errInvalidSource: 'Invalid mail source mode. Choose Network Exchange (EWS), Old Outlook (Classic, macOS), or New Outlook (Read-only, macOS).',
        errInvalidLocalEmail: 'Enter a valid Exchange email address (e.g. user@company.com).',
        errOutlookUnsupportedPlatform: 'Old/New Outlook local modes are only supported on macOS. Switch to Network Exchange (EWS).',
        errOutlookGeneric: 'Failed to read from local Old Microsoft Outlook. Ensure classic Outlook for Mac is running and Automation permission is granted.',
        errOutlookPerm: 'macOS Automation permission for Microsoft Outlook was denied. Enable it in System Settings → Privacy & Security → Automation.',
        errNewOutlookFda: 'Cannot access the New Outlook local cache. Grant Full Disk Access to the host app in System Settings → Privacy & Security → Full Disk Access and restart it.',
        errNewOutlookGeneric: 'Failed to read the New Outlook local cache. Ensure New Outlook is synced, Full Disk Access is granted, and HxStore.hxd exists.',
        serverUrl: 'EWS URL',
        serverUrlPlaceholder: 'https://exchange.company.com/EWS/Exchange.asmx',
        httpsHint: 'HTTPS is strictly required. Plain http:// endpoints are rejected.',
        domain: 'Domain (optional)',
        domainPlaceholder: 'COMPANY (leave blank for email login)',
        username: 'Login Account (Email or AD Username)',
        usernamePlaceholder: 'user@company.com or user123',
        usernameHint: 'Enter your Exchange login email or AD username (not your display name).',
        password: 'Password',
        passwordSetCred: 'Configured (credential store)',
        passwordSetEnv: 'Configured (DSH_EXCHANGE_PASSWORD env)',
        passwordUnset: 'Not configured',
        passwordEnvHint: 'Managed by the DSH_EXCHANGE_PASSWORD environment variable, which takes priority over stored credentials.',
        setPassword: 'Set Password',
        changePassword: 'Change',
        cancelChange: 'Cancel',
        clearPasswordBtn: 'Clear',
        passwordClearedOk: 'Stored password removed from host credential store.',
        showPassword: 'Show',
        hidePassword: 'Hide',
        passwordPlaceholder: 'Enter Exchange password (stored securely in host credentials)',
        probeBtn: 'Connect & Load Folders',
        probingBtn: 'Connecting...',
        probeSuccess: 'Connected to Exchange and loaded {count} mail folder(s).',
        probeUnsavedHint: 'Next, select the folders to allow (or switch to Blacklist mode) in "Folder Access Policy" below, then click Save above to persist the connection settings and folder permissions together.',
        sectionAccess: 'Folder Access Policy',
        policySummaryLocked: 'Emergency Lock active — all folders blocked',
        policySummaryWhitelist: 'Whitelist: {allowed} allowed · {blocked} blocked',
        policySummaryBlacklist: 'Blacklist: {blocked} blocked · {allowed} allowed',
        modeLabel: 'Access mode',
        modeWhitelist: 'Whitelist (allow only checked folders)',
        modeBlacklist: 'Blacklist (block checked folders and their subfolders)',
        folderTreeLabel: 'Folder permissions',
        folderFilterPlaceholder: 'Filter folders...',
        selectAllBtn: 'Select All',
        clearAllBtn: 'Clear All',
        folderEmpty: 'Click "Connect & Load Folders" above to load your Exchange folder tree.',
        folderFilterEmpty: 'No folders match the current filter.',
        badgeAllowed: 'Allowed',
        badgeDenied: 'Blocked',
        badgeInherited: 'Inherited',
        badgeStale: 'Not found',
        unsavedBadge: 'Unsaved changes',
        saveBtn: 'Save',
        savingBtn: 'Saving...',
        resetBtn: 'Reset Policy',
        resetConfirmText: 'Reset to default Blacklist (empty list) and turn off Emergency Lock? All folders will become accessible.',
        resetConfirmBtn: 'Confirm Reset',
        savedSuccess: 'Settings saved. Policy takes effect immediately.',
        resetSuccess: 'Access policy reset to default (blacklist, empty list, lock off).',
        limitsTitle: 'Active Runtime Limits',
        limitsSummary: 'Max search: {search} · Max attachment: {att} MiB · Max email export: {exportMb} MiB · Max body: {body} chars · Timeout: {timeout}s · Trigger: {prefix}',
        loadError: 'Failed to load Mail Assistant status: {msg}',
        errHttpsOnly: 'Only https:// URLs are allowed. Plain http:// endpoints are rejected.',
        errInvalidUrl: 'Enter a valid https:// EWS URL (e.g. https://exchange.company.com/EWS/Exchange.asmx).',
        errInvalidBackupDir: 'Invalid local backup directory path.',
        errInvalidBackupDirRoot: 'Filesystem root paths (such as / or C:\\) cannot be used as the backup directory.',
        errBackupDirEmpty: 'Backup directory cannot be empty.',
        errBackupInProgress: 'A local backup is already running.',
        errAuth: 'Authentication failed. Check your login account (email or AD username, not display name), domain, and password.',
        errRate: 'Exchange server is busy or rate-limited. Please retry shortly.',
        errPerm: 'Access denied by current folder policy or Emergency Lock.',
        errNetDns: 'Could not resolve Exchange server hostname (DNS failure).',
        errNetTls: 'HTTPS TLS certificate verification failed for the Exchange server.',
        errNetTimeout: 'Connection to the Exchange server timed out.',
        errNetConn: 'Could not reach the Exchange server. Check the URL, TLS certificate, or network.',
        errNetGeneric: 'Exchange request failed. Check server address and connectivity.',
        errUnauthorized: 'Session is not authorized to access Mail Assistant API (HTTP {status}).',
        errGeneric: 'Request failed (HTTP {status}).',
        triggerSection: 'Mail Assistant',
        triggerDescription: 'Activate Exchange email tools for this session (draft-only)',
        sectionInterface: 'Navigation Shortcut',
        sidebarShortcutLabel: 'Show shortcut in top-left global sidebar',
        sidebarShortcutHint: 'Places a one-click Mail Assistant entry alongside Plugins and Automation tasks. You can re-enable it anytime from Settings or Plugins.',
        sidebarShortcutVisible: 'Visible',
        sidebarShortcutHidden: 'Hidden',
        sidebarShortcutShownOk: 'Top-left sidebar shortcut is now visible.',
        sidebarShortcutHiddenOk: 'Top-left sidebar shortcut hidden. You can re-enable it anytime in Settings or Plugins.',
        backToChatBtn: '← Back to Chat',
        tabSettings: 'Configuration',
        tabHistory: 'Activity History',
        historyTitle: 'Agent Activity History',
        historySubtitle: 'Local log of emails read, drafts saved, searches, analyses, and blocked attempts. Never stores passwords or email bodies.',
        historyRefreshBtn: 'Refresh',
        historyRefreshingBtn: 'Refreshing...',
        historyClearBtn: 'Clear History',
        historyClearingBtn: 'Clearing...',
        historyClearConfirmText: 'Clear visible Agent activity history? The underlying redacted security audit log (audit.jsonl) stays intact.',
        historyClearConfirmBtn: 'Confirm Clear',
        historyClearedOk: 'Agent activity history cleared.',
        historySearchPlaceholder: 'Search subject, sender, folder, project, or keyword...',
        historyStatTotal: 'Total Actions',
        historyStatRead: 'Emails Read',
        historyStatDraft: 'Drafts',
        historyStatBlocked: 'Blocked / Failed',
        historyFilterAll: 'All',
        historyFilterRead: 'Read',
        historyFilterDraft: 'Drafts',
        historyFilterSearch: 'Search',
        historyFilterAnalyze: 'Analysis',
        historyFilterModify: 'Organize',
        historyFilterBlocked: 'Blocked',
        historyLoading: 'Loading Agent activity history...',
        historyEmpty: 'No Agent activity recorded yet. Invoke @mail in a conversation to see read emails, saved drafts, and analyses here.',
        historyFilterEmpty: 'No activity records match the current filter.',
        historyLoadMoreBtn: 'Load More ({remaining} remaining)',
        historyUnavailable: 'Activity history API is not available on the currently running DSH backend (HTTP 404). Restart DSH to enable it.',
        historyPrivacyNote: 'Stored locally in $DSH_HOME/dsh-exchange/activity.jsonl (mode 0600, up to 500 entries). Email bodies, attachment contents, and passwords are never saved.',
        historyOutcomeOk: 'Success',
        historyOutcomeDenied: 'Blocked',
        historyOutcomeError: 'Failed',
        historySourceAudit: 'Audit log',
        act_list_folders: 'List Folders',
        act_create_folder: 'Create Folder',
        act_search_emails: 'Search Emails',
        act_read_email: 'Read Email',
        act_list_recent_emails: 'Recent Emails',
        act_save_draft: 'Save Draft',
        act_reply_draft: 'Reply Draft',
        act_forward_draft: 'Forward Draft',
        act_update_draft: 'Update Draft',
        act_delete_draft: 'Delete Draft',
        act_get_thread: 'Read Thread',
        act_parse_jira_notifications: 'Parse Jira',
        act_extract_todos: 'Extract Todos',
        act_summarize_project: 'Project Summary',
        act_download_attachment: 'Download Attachment',
        act_save_email: 'Save Email (.eml)',
        act_move_email: 'Move Email',
        act_mark_email: 'Mark Email',
        act_delete_email: 'Delete Email',
        histFrom: 'From: {val}',
        histTo: 'To: {val}',
        histCcCount: '+{count} CC',
        histFolder: 'Folder: {val}',
        histDraftReply: 'Reply draft',
        histDraftReplyThreaded: 'Reply (with quoted thread)',
        histDraftReplyAll: 'Reply all (with quoted thread)',
        histDraftForward: 'Forward (with original quote & attachments)',
        histDraftOnly: 'Draft-only (not sent)',
        histChars: '{count} chars',
        histMarkedRead: 'Marked as read',
        histAttachments: '{count} attachment(s)',
        histHits: '{count} matched',
        histReturned: '{count} returned',
        histDays: 'Last {days}d',
        histUnreadOnly: 'Unread only',
        histImportantOnly: 'Important only',
        histFoldersSummary: '{total} folder(s), {readable} readable',
        histFoldersCount: '{count} folder(s)',
        histCreateFolderHeadline: 'Created folder "{folder}"',
        histCreateFolderDenied: 'Blocked creating folder in {folder}',
        histCreateFolderFailed: 'Failed to create folder "{folder}"',
        histParentFolder: 'Parent: {val}',
        histThreadCount: '{count} message(s) in thread',
        histJiraSummary: 'Parsed Jira notifications ({days}d): {count} update(s)',
        histJiraNonOk: 'Jira notification scan ({days}d)',
        histIssues: 'Issues: {val}',
        histTodosSummary: 'Extracted todos ({days}d): {count} item(s)',
        histTodosNonOk: 'Todo extraction ({days}d)',
        histUrgentCount: '{count} high/urgent',
        histProjectSummary: 'Project "{project}" ({days}d)',
        histProjectCounts: '{related} email(s) · {blocking} blocker(s) · {actions} action(s)',
        histAttachmentHeadline: 'Downloaded attachment: {name}',
        histSaveEmailHeadline: 'Saved email: {name}',
        histSaveEmailFailed: 'Failed to save email (.eml)',
        histSkippedAttachments: '{count} attachment(s) skipped',
        histMoveHeadline: 'Moved email to {folder}',
        histMoveDenied: 'Blocked moving email to {folder}',
        histMoveFailed: 'Failed to move email to {folder}',
        histMarkRead: 'Read',
        histMarkUnread: 'Unread',
        histMarkFlagged: 'Flagged',
        histMarkUnflagged: 'Unflagged',
        histMarkImportance: 'Importance: {val}',
        histMarkCategories: 'Categories: {val}',
        histMarkCategoriesCleared: 'Categories cleared',
        histPermDeleteBlocked: 'Blocked permanent delete attempt (PERM_001)',
        histDeleteRecoverable: 'Moved email to Deleted Items (recoverable)',
        histBatchCount: '{count} succeeded',
        histBatchFailedCount: '{count} failed',
        histDeleteEmailDenied: 'Blocked delete email attempt',
        histDeleteEmailFailed: 'Failed to delete email',
        histDeleteDraft: 'Moved draft to Deleted Items',
        histDeleteDraftDenied: 'Blocked delete draft attempt',
        histDeleteDraftFailed: 'Failed to delete draft',
        histUpdatedFields: 'Updated: {val}',
        histBlockedFolder: 'Blocked access to restricted folder',
        histSearchQuery: 'Query: "{q}"',
        histAllReadableFolders: 'All permitted folders',
        histCc: 'CC: {val}',
        histHasAttachmentsOnly: 'Has attachments',
        histReadFallback: 'Read email in {folder}',
        histReadFallbackNoFolder: 'Read email',
        histDraftHeadline: 'Draft: "{subject}"',
        histUpdateDraftFallback: 'Updated existing draft',
        histRecentHeadline: 'Browsed recent emails ({days}d)',
        histSearchFallback: 'Searched emails',
        histFoldersFallback: 'Listed mailbox folders',
        histThreadFallback: 'Reconstructed conversation thread',
        histMarkFallback: 'Updated email flags',
        versionBarLabel: 'Plugin Version',
        checkUpdateBtn: 'Check for updates',
        checkingUpdateBtn: 'Checking…',
        updateUpToDate: 'Up to date',
        updateAvailableText: 'Update available: v{version}',
        updateAvailableTarballText: 'New version v{version} available (installed from local .tgz)',
        updateNowBtn: 'Update to v{version}',
        updateConfirmText: 'Update from v{from} to v{to}? During the update, Mail Assistant will temporarily exit and its sidebar icon will briefly disappear (typically 10–30 seconds) before reappearing automatically. Your Exchange settings, folder rules, and credentials are preserved.',
        updateConfirmBtn: 'Confirm Update',
        updateApplyingText: 'Updating to v{version}… Mail Assistant will briefly exit and its sidebar icon will disappear (~10–30s) until DSH finishes reloading',
        updateCompletedText: 'Updated to v{version}!',
        updateReloadPageBtn: 'Refresh UI',
        updateCopyGitSpecBtn: 'Copy Git Install URL',
        updateCopiedGitSpec: 'Copied! Uninstall the old .tgz once and install via this URL to unlock one-click updates.',
        updateDownloadReleaseBtn: 'Download Release',
        updateCheckFailed: 'Update check failed: {msg}',
        updateApplyFailed: 'Update failed: {msg}',
        updateTimeoutHint: 'Update was triggered in DSH. Refresh the page in a moment to verify the new version.',
        whatsNewBtn: "What's New",
        whatsNewUpgradedTitle: 'Updated to Mail Assistant v{version}',
        whatsNewVersionTitle: 'Mail Assistant v{version} Release Notes',
        whatsNewFromTo: 'Upgraded from v{from} → v{to}',
        whatsNewHighlightsLabel: 'What changed in this version',
        whatsNewOpenPanelBtn: 'Open Mail Assistant',
        whatsNewGotItBtn: 'Got it',
        whatsNewEmptyFallback: 'Includes stability improvements and bug fixes.',
        sectionLocalIndex: 'Local Index (Preview)',
        localIndexHint: 'Incrementally syncs authorized EWS folders into a local 0600 SQLite FTS5 index (built-in node:sqlite) for fast offline Chinese search. All writes still go directly to EWS.',
        localIndexEwsOnly: 'Local Index (Preview) is only available for the Network Exchange (EWS) source.',
        localIndexUnavailable: 'The current Node.js runtime does not provide built-in node:sqlite (requires Node 22.19+ or 24+).',
        localIndexEnabledLabel: 'Enable Local Index (Preview)',
        localIndexBadgeDisabled: 'Disabled',
        localIndexBadgeEnabled: 'Enabled',
        localIndexBadgeSyncing: 'Syncing…',
        localIndexBadgeReady: 'Ready',
        localIndexStatusNever: 'Not synced yet. Enable and sync to build the local index.',
        localIndexStatusRunning: 'Syncing in the background…',
        localIndexStatusSummary: 'Last sync: {time} · {messages} emails · {folders} folders',
        localIndexSyncNowBtn: 'Sync now',
        localIndexSyncingBtn: 'Syncing…',
        localIndexToggleOnOk: 'Local Index enabled. Initial sync started in the background.',
        localIndexToggleOffOk: 'Local Index disabled. Future reads will use live EWS.',
        localIndexSyncStartedOk: 'Local index sync started in the background.',
        localIndexErrorLabel: 'Last error: {msg}',
        sectionBackup: 'Local Backup',
        backupPolicyNote: 'Reuses Folder Access Policy and Emergency Lock above. Saves lossless .eml files locally (importable into Outlook) and never deletes local backups when server emails are removed or moved.',
        backupDirLabel: 'Backup Directory',
        backupDirPlaceholder: '~/Mail-Assistant-Backup',
        backupDirHint: 'Default: {dir}. Supports ~/ paths; archived by mailbox folder and YYYY-MM.',
        backupRangeLabel: 'Backup Range',
        backupRangeAll: 'All emails',
        backupRange90d: 'Last 90 days',
        backupRange365d: 'Last 365 days',
        backupScheduleLabel: 'Auto Backup Schedule',
        backupScheduleOff: 'Off (manual only)',
        backupScheduleEvery6h: 'Every 6 hours',
        backupScheduleDaily: 'Daily',
        backupScheduleWeekly: 'Weekly',
        backupTimeLabel: 'Run Time (local)',
        backupWeekdayLabel: 'Day of Week',
        backupWeekday0: 'Sunday',
        backupWeekday1: 'Monday',
        backupWeekday2: 'Tuesday',
        backupWeekday3: 'Wednesday',
        backupWeekday4: 'Thursday',
        backupWeekday5: 'Friday',
        backupWeekday6: 'Saturday',
        backupSchedulerHint: 'Runs automatically while DSH is open; missed scheduled windows catch up once on next launch.',
        backupBadgeIdle: 'Manual only',
        backupBadgeScheduled: 'Scheduled',
        backupBadgeRunning: 'Backing up',
        backupBadgeStopping: 'Stopping',
        backupStartBtn: 'Back Up Now',
        backupStartingBtn: 'Starting...',
        backupStopBtn: 'Stop',
        backupStoppingBtn: 'Stopping...',
        backupNeverRun: 'No local backup has run yet.',
        backupPhaseScanning: 'Scanning folders',
        backupPhaseDownloading: 'Exporting emails',
        backupPhaseStopping: 'Stopping backup...',
        backupTriggerManual: 'Manual',
        backupTriggerScheduled: 'Scheduled',
        backupProgressSummary: 'Saved {saved} · Skipped {skipped} · Failed {failed}',
        backupFolderProgress: 'Folder: {folder}',
        backupLastRunLabel: 'Last Run',
        backupOutcomeOk: 'Succeeded',
        backupOutcomePartial: 'Partial',
        backupOutcomeStopped: 'Stopped',
        backupOutcomeError: 'Failed',
        backupOutcomeDenied: 'Blocked',
        backupLastRunStats: '{time} ({trigger}) · Saved {saved} · Skipped {skipped} · Failed {failed} · {size}',
        backupNextRun: 'Next scheduled: {time}',
        backupRetryAt: 'Auto retry scheduled: {time}',
        backupBlockedLock: 'Blocked by Emergency Lock above.',
        backupBlockedConfig: 'Configure and save your Exchange URL and password first.',
        backupBlockedUnsaved: 'Save pending account, folder policy, or backup changes before starting.',
        backupViewHistoryBtn: 'View History',
        backupTriggerUnknown: 'Local Backup',
        tabBackupHistory: 'Backup History',
        backupHistoryTitle: 'Local Backup History',
        backupHistorySubtitle: 'Log of manual and scheduled local .eml backup runs. Never stores email bodies, subjects, or passwords.',
        backupHistoryStatRuns: 'Total Runs',
        backupHistoryStatSaved: 'Emails Backed Up',
        backupHistoryStatSize: 'Total Size',
        backupHistoryStatIssues: 'Issues',
        backupHistoryFilterAll: 'All',
        backupHistoryFilterManual: 'Manual',
        backupHistoryFilterScheduled: 'Scheduled',
        backupHistoryFilterOk: 'Succeeded',
        backupHistoryFilterPartial: 'Partial',
        backupHistoryFilterFailed: 'Failed / Stopped',
        backupHistorySearchPlaceholder: 'Search backup directory, range, error code, or failure folder...',
        backupHistoryClearConfirmText: 'Clear visible backup history? Backed-up .eml files, the backup index, scheduled backup slots, and audit.jsonl stay intact.',
        backupHistoryClearedOk: 'Backup history cleared.',
        backupHistoryEmpty: 'No local backup runs recorded yet. Start a backup or enable a schedule in Configuration.',
        backupHistoryFilterEmpty: 'No backup runs match the current filter.',
        backupHistoryLoading: 'Loading local backup history...',
        backupHistoryUnavailable: 'Backup history API is not available on the currently running DSH backend (HTTP 404). Restart DSH to enable it.',
        backupHistoryPrivacyNote: 'Stored locally in $DSH_HOME/dsh-exchange/backup-history.jsonl (mode 0600, up to 200 runs). Clearing history never deletes .eml backups, index files, schedule state, or audit.jsonl.',
        backupHistoryHeadlineDir: 'Backup to {dir}',
        backupHistoryHeadlineFallback: 'Local email backup run',
        backupHistorySavedTag: 'Saved {count}',
        backupHistorySkippedTag: 'Skipped {count}',
        backupHistoryFailedTag: 'Failed {count}',
        backupHistoryFoldersTag: '{count} folder(s)',
        backupHistoryFailuresToggle: 'Failure details ({count})',
      },
      zh: {
        nav: 'Mail Assistant',
        title: 'Mail Assistant 邮箱助理',
        subtitle: '配置联网 Exchange（EWS + NTLM）或本地 Outlook（macOS）读取来源与文件夹级隐私边界。仅保存草稿、不直接发送、不永久删除。',
        loadingText: '正在加载 Mail Assistant 状态...',
        retryBtn: '重试',
        emergencyTitle: '紧急访问锁定',
        emergencyActive: '已锁定 — 全部禁止',
        emergencyInactive: '正常运行',
        emergencyDescLocked: '已启用紧急锁定：所有邮箱工具调用将直接返回 PERM_001，不发起任何服务器请求。',
        emergencyDescUnlocked: '开启后将立即生效，阻止 Agent 访问或修改任意邮箱目录。',
        emergencyLockBtn: '立即紧急锁定',
        emergencyUnlockBtn: '解除紧急锁定',
        emergencyLockingBtn: '更新中...',
        emergencyLockedOk: '已启用紧急锁定，所有邮箱访问已立即阻断。',
        emergencyUnlockedOk: '已解除紧急锁定，当前目录权限策略已恢复生效。',
        sectionAccount: '邮箱读取来源与连接',
        sourceLabel: '读取来源',
        sourceEws: '联网 Exchange (EWS)',
        sourceOutlookLocal: '旧版 Outlook（经典版，macOS）',
        sourceOutlookNew: '新 Outlook（只读，macOS）',
        sourceEwsShort: '联网 EWS',
        sourceOutlookLocalShort: '旧版 Outlook',
        sourceOutlookNewShort: '新 Outlook',
        sourceOutlookMacOnlyTag: '仅 macOS',
        sourceSwitchPreservedHint: '不同来源与邮箱账号会分别记住各自的目录授权，并保留 EWS 地址、域账号、已存密码、本地邮箱地址与全局紧急锁定。首次切换或更换账号默认为空白名单（拒绝所有目录），需加载目录后重新授权。',
        reauthNoticeUnprobedLocal: '已切换至未授权的新来源或新邮箱账号，目录权限已默认重置为空白名单（拒绝所有目录），避免沿用上一账号权限。请先点击上方「读取旧版 Outlook 文件夹」，再勾选允许访问的文件夹并保存。',
        reauthNoticeUnprobedNew: '已切换至未授权的新来源或新邮箱账号，目录权限已默认重置为空白名单（拒绝所有目录）。请先授予完全磁盘访问权限，再点击上方「读取新 Outlook 文件夹」，勾选允许访问的文件夹并保存。',
        reauthNoticeUnprobedEws: '已切换至未授权的新来源或新邮箱账号，目录权限已默认重置为空白名单（拒绝所有目录），避免沿用上一账号权限。请先点击上方「连接并加载文件夹」，再勾选允许访问的文件夹并保存。',
        reauthNoticeProbedEmpty: '已加载当前账号的目录树，但尚未授权任何文件夹（空白名单会拒绝所有访问）。请明确勾选允许访问的文件夹（或选择黑名单模式）后点击「保存」。',
        reauthNoticeSavedEmpty: '当前账号尚未授权任何文件夹（空白名单会拒绝所有访问）。请先点击上方加载文件夹并明确勾选要授权的目录后再保存。',
        savedSuccessReauthNeeded: '配置已保存。当前账号权限为空白名单（拒绝所有目录），请加载文件夹并勾选需要授权的目录后再保存。',
        errUnverifiedFolders: '所选文件夹不属于当前已探测的邮箱账号，请重新加载文件夹后选择。',
        localEmailLabel: '精确匹配的 Exchange 邮箱地址',
        localEmailPlaceholder: 'user@company.com',
        localEmailHint: '请填写本机 macOS 版旧版/经典版 Microsoft Outlook 中唯一匹配的 Exchange 邮箱地址。本模式通过经典版 Outlook 自动化读取；不要求 EWS 地址或密码，也不访问密码服务。',
        localEmailHintNew: '请填写本机新版 Outlook 中对应的 Exchange 邮箱地址。本模式仅以只读方式读取本机 HxStore 缓存，不要求 EWS 地址或密码，也不访问密码服务。',
        outlookNoticeTitle: '旧版 Outlook（经典版，macOS）使用说明',
        outlookNoticePerm: '自动化授权：首次读取需在 macOS 授予自动化权限（系统设置 → 隐私与安全性 → 自动化 → 允许控制 Microsoft Outlook）。',
        outlookNoticeSynced: '仅已同步内容：仅读取本机 Microsoft Outlook 中已同步到本地的目录与邮件。',
        outlookNoticeSelfSync: '客户端自行同步：本模式不连 EWS 服务器，由 Microsoft Outlook 客户端自行完成与服务器的同步。',
        outlookVersionGuideTitle: '如何区分旧版与新版 Outlook',
        outlookVersionGuideOld: '旧版/经典版：有经典「邮件/日历/联系人」标签和左侧文件夹栏，右上角有「新版 Outlook」开关。',
        outlookVersionGuideNew: '新 Outlook：顶部为搜索/工具栏布局，右上角没有该开关，菜单「Outlook」中有「还原到旧版 Outlook」。',
        outlookNewNoticeTitle: '新 Outlook（只读，macOS）',
        outlookNewLocalOnly: '仅读取本机新 Outlook 已同步的邮件，不连接邮件服务器，也不需要填写服务器地址或密码。',
        outlookNewCanDo: '可以：查看文件夹、搜索邮件、查看最近邮件、阅读邮件内容、查看同一会话的往来邮件。',
        outlookNewCannotDo: '不可以：写草稿或回复/转发、新建文件夹、移动、标记、删除、下载附件、导出邮件或本地备份。',
        outlookNewFda: '首次使用需在系统设置中为宿主应用开启「完全磁盘访问权限」并重启。',
        outlookNewCacheLimit: '仅显示已同步到本机的内容；未打开过的邮件可能只有摘要，附件只显示基本信息。',
        outlookNewUnsupportedBanner: '新 Outlook 模式仅支持 macOS（当前运行环境：{platform}），请切换回「联网 Exchange (EWS)」。',
        outlookUnsupportedBanner: '旧版 Outlook 模式仅支持 macOS（当前运行环境：{platform}），请切换回「联网 Exchange (EWS)」。',
        probeLocalBtn: '读取旧版 Outlook 文件夹',
        probingLocalBtn: '读取中...',
        probeNewBtn: '读取新 Outlook 文件夹',
        probingNewBtn: '读取中...',
        probeLocalSuccess: '已从本地 Microsoft Outlook 加载 {count} 个邮件文件夹（旧版 Outlook）。',
        probeNewSuccess: '已从新 Outlook 本地缓存加载 {count} 个邮件文件夹。',
        folderEmptyLocal: '点击上方「读取旧版 Outlook 文件夹」加载本机旧版 Outlook 已同步的目录树。',
        folderEmptyNew: '点击上方「读取新 Outlook 文件夹」读取新版 Outlook 本地缓存中的目录（需要完全磁盘访问权限）。',
        backupBlockedLocalConfig: '请先填写并保存有效的旧版 Outlook 匹配邮箱地址。',
        backupBlockedNewOutlook: '新 Outlook 模式为只读且本地缓存不含原始 MIME，不支持本地 .eml 备份；请改用联网 EWS 或旧版 Outlook。',
        backupBlockedUnsupportedPlatform: '当前操作系统不支持 Outlook 本地模式（仅支持 macOS）。',
        errInvalidSource: '无效的邮箱读取来源模式，请选择「联网 Exchange (EWS)」、「旧版 Outlook（经典版，macOS）」或「新 Outlook（只读，macOS）」。',
        errInvalidLocalEmail: '请输入有效的完整 Exchange 邮箱地址（例如 user@company.com）。',
        errOutlookUnsupportedPlatform: '旧版/新 Outlook 本地模式仅支持 macOS，请切换到「联网 Exchange (EWS)」。',
        errOutlookGeneric: '旧版 Microsoft Outlook 读取失败，请确认经典版 Outlook 已运行并已授予自动化权限。',
        errOutlookPerm: 'macOS 未授予 Microsoft Outlook 自动化权限，请前往「系统设置 → 隐私与安全性 → 自动化」开启后重试。',
        errNewOutlookFda: '无法访问新 Outlook 本地缓存，请前往「系统设置 → 隐私与安全性 → 完全磁盘访问权限」授权宿主应用并重启后重试。',
        errNewOutlookGeneric: '读取新 Outlook 本地缓存失败，请确认新版 Outlook 已同步、已授予完全磁盘访问权限且 HxStore.hxd 存在。',
        serverUrl: 'EWS 地址',
        serverUrlPlaceholder: 'https://exchange.company.com/EWS/Exchange.asmx',
        httpsHint: '强制使用 HTTPS，保存与连接两处均拒绝 http:// 端点。',
        domain: '域（可选）',
        domainPlaceholder: 'COMPANY（使用邮箱地址登录时可留空）',
        username: '登录账号（邮箱或域账号）',
        usernamePlaceholder: 'user@company.com 或 user123',
        usernameHint: '请填写用于登录 Exchange 的邮箱地址或 AD 登录账号（不是中文/英文显示姓名）。',
        password: '密码',
        passwordSetCred: '已设置（宿主凭据库）',
        passwordSetEnv: '已设置（环境变量 DSH_EXCHANGE_PASSWORD）',
        passwordUnset: '未设置',
        passwordEnvHint: '当前由环境变量 DSH_EXCHANGE_PASSWORD 提供密码，优先级高于宿主凭据库。',
        setPassword: '设置密码',
        changePassword: '修改',
        cancelChange: '取消',
        clearPasswordBtn: '清除已存密码',
        passwordClearedOk: '已从宿主凭据库清除存储的密码。',
        showPassword: '显示',
        hidePassword: '隐藏',
        passwordPlaceholder: '输入 Exchange 密码（仅存宿主凭据服务，不落盘配置文件）',
        probeBtn: '连接并加载文件夹',
        probingBtn: '连接中...',
        probeSuccess: '连接成功，已加载 {count} 个邮件文件夹。',
        probeUnsavedHint: '请先在下方「文件夹权限控制」中勾选允许访问的文件夹（或切换为黑名单模式），再点击上方「保存」，连接配置与目录授权将一并生效。',
        sectionAccess: '文件夹权限控制',
        policySummaryLocked: '紧急锁定已启用 — 全部禁止',
        policySummaryWhitelist: '白名单：已允许 {allowed} 个 · 已禁止 {blocked} 个',
        policySummaryBlacklist: '黑名单：已禁止 {blocked} 个 · 已允许 {allowed} 个',
        modeLabel: '访问模式',
        modeWhitelist: '白名单（仅允许勾选的文件夹）',
        modeBlacklist: '黑名单（禁止勾选的文件夹及其子目录）',
        folderTreeLabel: '文件夹权限',
        folderFilterPlaceholder: '筛选文件夹...',
        selectAllBtn: '全选',
        clearAllBtn: '清空',
        folderEmpty: '点击上方「连接并加载文件夹」拉取您的 Exchange 目录树。',
        folderFilterEmpty: '没有匹配当前筛选条件的文件夹。',
        badgeAllowed: '允许',
        badgeDenied: '禁止',
        badgeInherited: '受上级继承',
        badgeStale: '服务器未找到',
        unsavedBadge: '有未保存的更改',
        saveBtn: '保存',
        savingBtn: '保存中...',
        resetBtn: '重置权限策略',
        resetConfirmText: '确认重置为默认黑名单（空列表）并关闭紧急锁定？重置后所有文件夹将恢复可访问。',
        resetConfirmBtn: '确认重置',
        savedSuccess: '配置已保存，新权限策略即时生效，无需重启。',
        resetSuccess: '已重置为默认访问策略（黑名单模式、空列表、关闭紧急锁定）。',
        limitsTitle: '当前运行时上限（来自 profile patch 配置）',
        limitsSummary: '搜索上限：{search} 条 · 附件上限：{att} MB · 邮件导出上限：{exportMb} MB · 正文上限：{body} 字符 · 超时：{timeout}s · 触发词：{prefix}',
        loadError: '加载 Mail Assistant 状态失败：{msg}',
        errHttpsOnly: '仅允许使用 https:// 协议，已拒绝非加密的 http:// 地址。',
        errInvalidUrl: '请输入合法的 https:// EWS 地址（例如 https://exchange.company.com/EWS/Exchange.asmx）。',
        errInvalidBackupDir: '本地备份目录路径无效。',
        errInvalidBackupDirRoot: '不允许将文件系统根目录（如 / 或 C:\\）作为本地备份目录。',
        errBackupDirEmpty: '本地备份目录不能为空。',
        errBackupInProgress: '本地备份正在进行中，请稍候。',
        errAuth: 'Exchange 认证失败，请检查登录账号（邮箱或 AD 账号，非显示姓名）、域及密码配置。',
        errRate: 'Exchange 服务器繁忙或触发速率限制，请稍后重试。',
        errPerm: '当前目录权限策略或紧急锁定已拒绝该访问。',
        errNetDns: '无法解析 Exchange 服务器域名（DNS 失败）。',
        errNetTls: 'Exchange 服务器 HTTPS 证书校验失败。',
        errNetTimeout: '连接 Exchange 服务器超时。',
        errNetConn: '无法连接到 Exchange 服务器，请检查地址、HTTPS 证书或网络连通性。',
        errNetGeneric: 'Exchange 请求失败，请检查服务器地址和网络状态。',
        errUnauthorized: '当前会话无权访问 Mail Assistant 接口（HTTP {status}）。',
        errGeneric: '请求失败（HTTP {status}）。',
        triggerSection: 'Mail Assistant',
        triggerDescription: '在本会话按需启用 Exchange 邮箱工具（仅草稿，不发送）',
        sectionInterface: '快捷入口',
        sidebarShortcutLabel: '在左上角全局面板显示快捷入口',
        sidebarShortcutHint: '在左上角「插件 / 自动化任务」区域显示 Mail Assistant 入口，一键直达邮箱配置；关闭后可随时在「设置」或「插件」中重新开启。',
        sidebarShortcutVisible: '显示中',
        sidebarShortcutHidden: '已隐藏',
        sidebarShortcutShownOk: '已在左上角全局面板显示 Mail Assistant 快捷入口。',
        sidebarShortcutHiddenOk: '已隐藏左上角快捷入口，可随时在「设置」或「插件」中重新开启。',
        backToChatBtn: '← 返回对话',
        tabSettings: '配置与权限',
        tabHistory: 'Agent 操作历史',
        historyTitle: 'Agent 操作历史',
        historySubtitle: '记录 Agent 最近阅读的邮件、生成的草稿、搜索分析及安全拦截明细。仅存本地，绝不记录密码或邮件正文。',
        historyRefreshBtn: '刷新',
        historyRefreshingBtn: '刷新中...',
        historyClearBtn: '清空历史',
        historyClearingBtn: '清空中...',
        historyClearConfirmText: '确认清空页面显示的 Agent 操作历史？底层脱敏安全审计日志（audit.jsonl）不会被删除。',
        historyClearConfirmBtn: '确认清空',
        historyClearedOk: '已清空 Agent 操作历史。',
        historySearchPlaceholder: '搜索主题、发件人、文件夹、项目或关键词...',
        historyStatTotal: '总操作',
        historyStatRead: '阅读邮件',
        historyStatDraft: '草稿操作',
        historyStatBlocked: '拦截 / 失败',
        historyFilterAll: '全部',
        historyFilterRead: '阅读邮件',
        historyFilterDraft: '草稿箱',
        historyFilterSearch: '搜索浏览',
        historyFilterAnalyze: '智能分析',
        historyFilterModify: '整理操作',
        historyFilterBlocked: '拦截 / 失败',
        historyLoading: '正在加载 Agent 操作历史...',
        historyEmpty: '暂无 Agent 操作历史。在对话中输入 @mail 调用邮箱能力后，阅读过的邮件与撰写的草稿会实时显示在这里。',
        historyFilterEmpty: '没有匹配当前筛选条件的操作记录。',
        historyLoadMoreBtn: '加载更多（剩余 {remaining} 条）',
        historyUnavailable: '当前运行的 DSH 后台服务尚未加载操作历史接口（HTTP 404），重启 DSH 后即可使用。',
        historyPrivacyNote: '仅存储在本地 $DSH_HOME/dsh-exchange/activity.jsonl（权限 0600，最多保留 500 条），绝不保存邮件正文、附件内容或密码。',
        historyOutcomeOk: '成功',
        historyOutcomeDenied: '已拦截',
        historyOutcomeError: '失败',
        historySourceAudit: '基础审计',
        act_list_folders: '查看文件夹',
        act_create_folder: '新建文件夹',
        act_search_emails: '搜索邮件',
        act_read_email: '阅读邮件',
        act_list_recent_emails: '浏览最近邮件',
        act_save_draft: '新建草稿',
        act_reply_draft: '回复草稿',
        act_forward_draft: '转发草稿',
        act_update_draft: '更新草稿',
        act_delete_draft: '删除草稿',
        act_get_thread: '重建邮件会话',
        act_parse_jira_notifications: '解析 Jira 通知',
        act_extract_todos: '提取待办事项',
        act_summarize_project: '汇总项目进展',
        act_download_attachment: '下载附件',
        act_save_email: '保存邮件原件',
        act_move_email: '移动邮件',
        act_mark_email: '标记邮件',
        act_delete_email: '删除邮件',
        histFrom: '发件人：{val}',
        histTo: '收件人：{val}',
        histCcCount: '抄送 {count} 人',
        histFolder: '目录：{val}',
        histDraftReply: '回复原邮件',
        histDraftReplyThreaded: '回复原邮件（含引用历史）',
        histDraftReplyAll: '回复全部（含原邮件引用）',
        histDraftForward: '转发原邮件（含原附件与引用）',
        histDraftOnly: '仅存草稿箱，未发送',
        histChars: '约 {count} 字',
        histMarkedRead: '已同步标为已读',
        histAttachments: '{count} 个附件',
        histHits: '命中 {count} 封',
        histReturned: '返回 {count} 封',
        histDays: '近 {days} 天',
        histUnreadOnly: '仅未读',
        histImportantOnly: '仅重要',
        histFoldersSummary: '共 {total} 个目录，可读 {readable} 个',
        histFoldersCount: '共 {count} 个目录',
        histCreateFolderHeadline: '已创建文件夹「{folder}」',
        histCreateFolderDenied: '尝试在「{folder}」下创建目录（已拦截）',
        histCreateFolderFailed: '创建文件夹「{folder}」失败',
        histParentFolder: '父目录：{val}',
        histThreadCount: '共 {count} 封往来邮件',
        histJiraSummary: '解析近 {days} 天 Jira 通知 · 命中 {count} 条',
        histJiraNonOk: '解析近 {days} 天 Jira 通知',
        histIssues: '工单：{val}',
        histTodosSummary: '提取近 {days} 天待办 · 共 {count} 项',
        histTodosNonOk: '提取近 {days} 天待办事项',
        histUrgentCount: '高优/紧急 {count} 项',
        histProjectSummary: '汇总项目「{project}」（近 {days} 天）',
        histProjectCounts: '关联 {related} 封邮件 · 阻塞 {blocking} 项 · 下一步 {actions} 项',
        histAttachmentHeadline: '下载附件：{name}',
        histSaveEmailHeadline: '已导出邮件：{name}',
        histSaveEmailFailed: '导出邮件原件失败',
        histSkippedAttachments: '跳过 {count} 个附件',
        histMoveHeadline: '移动邮件至「{folder}」',
        histMoveDenied: '尝试移动邮件至「{folder}」（已拦截）',
        histMoveFailed: '移动邮件至「{folder}」失败',
        histMarkRead: '标为已读',
        histMarkUnread: '标为未读',
        histMarkFlagged: '加星标',
        histMarkUnflagged: '取消星标',
        histMarkImportance: '重要度：{val}',
        histMarkCategories: '分类：{val}',
        histMarkCategoriesCleared: '清空分类',
        histPermDeleteBlocked: '尝试永久删除邮件（已安全拦截 PERM_001）',
        histDeleteRecoverable: '移至「已删除项目」（可恢复）',
        histBatchCount: '成功 {count} 封',
        histBatchFailedCount: '失败 {count} 封',
        histDeleteEmailDenied: '尝试删除邮件（已拦截）',
        histDeleteEmailFailed: '删除邮件失败',
        histDeleteDraft: '删除草稿（移至已删除项目）',
        histDeleteDraftDenied: '尝试删除草稿（已拦截）',
        histDeleteDraftFailed: '删除草稿失败',
        histUpdatedFields: '更新字段：{val}',
        histBlockedFolder: '尝试访问受限目录（已拦截）',
        histSearchQuery: '关键词：「{q}」',
        histAllReadableFolders: '全部有权限目录',
        histCc: '抄送：{val}',
        histHasAttachmentsOnly: '仅含附件',
        histReadFallback: '阅读「{folder}」中的邮件',
        histReadFallbackNoFolder: '阅读邮件',
        histDraftHeadline: '草稿：《{subject}》',
        histUpdateDraftFallback: '更新已有草稿',
        histRecentHeadline: '浏览近 {days} 天邮件',
        histSearchFallback: '按条件搜索邮件',
        histFoldersFallback: '获取邮箱目录列表',
        histThreadFallback: '重建邮件往来会话',
        histMarkFallback: '更新邮件状态标记',
        versionBarLabel: '插件版本',
        checkUpdateBtn: '检查更新',
        checkingUpdateBtn: '正在检查…',
        updateUpToDate: '已是最新版本',
        updateAvailableText: '发现新版本：v{version}',
        updateAvailableTarballText: '发现新版本 v{version}（当前通过本地 .tgz 安装）',
        updateNowBtn: '一键更新到 v{version}',
        updateConfirmText: '确认从 v{from} 更新到 v{to}？升级过程中会暂时退出 Mail Assistant 页面且左侧入口图标会短暂消失（通常约 10–30 秒），安装完成后会自动恢复，邮箱配置、权限与凭据完整保留。',
        updateConfirmBtn: '确认更新',
        updateApplyingText: '正在更新至 v{version}…期间页面会暂时退出且左侧图标会短暂消失，请稍候约 10–30 秒待其自动恢复',
        updateCompletedText: '已成功更新至 v{version}！',
        updateReloadPageBtn: '刷新界面',
        updateCopyGitSpecBtn: '复制 Git 安装地址',
        updateCopiedGitSpec: '已复制！在插件页卸载旧版并用此地址重装一次，以后即可直接一键更新。',
        updateDownloadReleaseBtn: '下载最新安装包',
        updateCheckFailed: '检查更新失败：{msg}',
        updateApplyFailed: '更新失败：{msg}',
        updateTimeoutHint: '已向 DSH 发起更新，请稍后刷新页面确认新版本状态。',
        whatsNewBtn: '更新内容',
        whatsNewUpgradedTitle: 'Mail Assistant 已更新至 v{version}',
        whatsNewVersionTitle: 'Mail Assistant v{version} 更新说明',
        whatsNewFromTo: '已从 v{from} 升级至 v{to}',
        whatsNewHighlightsLabel: '本次更新内容',
        whatsNewOpenPanelBtn: '打开 Mail Assistant',
        whatsNewGotItBtn: '我知道了',
        whatsNewEmptyFallback: '包含稳定性优化与问题修复。',
        sectionLocalIndex: '本地索引（Preview）',
        localIndexHint: '将已授权 EWS 目录增量同步到本机 0600 SQLite FTS5 索引（内置 node:sqlite），支持离线毫秒级中文检索；所有写操作仍直连 EWS。',
        localIndexEwsOnly: '本地索引（Preview）仅适用于「联网 Exchange (EWS)」读取来源。',
        localIndexUnavailable: '当前 Node.js 运行环境不支持内置 node:sqlite（需要 Node 22.19+ 或 24+）。',
        localIndexEnabledLabel: '启用本地索引（Preview）',
        localIndexBadgeDisabled: '未启用',
        localIndexBadgeEnabled: '已启用',
        localIndexBadgeSyncing: '同步中…',
        localIndexBadgeReady: '已就绪',
        localIndexStatusNever: '尚未同步。启用后即可在后台建立本地索引。',
        localIndexStatusRunning: '正在后台同步…',
        localIndexStatusSummary: '上次同步：{time} · {messages} 封邮件 · {folders} 个目录',
        localIndexSyncNowBtn: '立即同步',
        localIndexSyncingBtn: '同步中…',
        localIndexToggleOnOk: '已启用本地索引，初始化同步已在后台启动。',
        localIndexToggleOffOk: '已关闭本地索引，后续读取将直接访问 EWS。',
        localIndexSyncStartedOk: '已在后台启动本地索引同步。',
        localIndexErrorLabel: '最近错误：{msg}',
        sectionBackup: '本地备份',
        backupPolicyNote: '复用上方的「文件夹权限控制」与「紧急访问锁定」。以原始 .eml 格式无损保存至本地（可直接拖入 Outlook 恢复），服务器端删除或移动邮件时不会删除本地备份。',
        backupDirLabel: '本地备份目录',
        backupDirPlaceholder: '~/Mail-Assistant-Backup',
        backupDirHint: '默认目录：{dir}。支持 ~/ 路径，按邮箱目录与年月自动归档。',
        backupRangeLabel: '备份范围',
        backupRangeAll: '全部历史邮件',
        backupRange90d: '近 90 天',
        backupRange365d: '近 365 天',
        backupScheduleLabel: '自动备份频率',
        backupScheduleOff: '关闭（仅手动备份）',
        backupScheduleEvery6h: '每 6 小时',
        backupScheduleDaily: '每天',
        backupScheduleWeekly: '每周',
        backupTimeLabel: '执行时间（本地）',
        backupWeekdayLabel: '每周执行日',
        backupWeekday0: '周日',
        backupWeekday1: '周一',
        backupWeekday2: '周二',
        backupWeekday3: '周三',
        backupWeekday4: '周四',
        backupWeekday5: '周五',
        backupWeekday6: '周六',
        backupSchedulerHint: '仅在 DSH 运行期间按本地时钟自动执行；若错过计划窗口，下次启动时会自动补跑一次。',
        backupBadgeIdle: '仅手动',
        backupBadgeScheduled: '已定时',
        backupBadgeRunning: '备份中',
        backupBadgeStopping: '停止中',
        backupStartBtn: '立即备份',
        backupStartingBtn: '启动中...',
        backupStopBtn: '停止',
        backupStoppingBtn: '正在停止...',
        backupNeverRun: '尚未执行过本地备份。',
        backupPhaseScanning: '正在扫描目录',
        backupPhaseDownloading: '正在导出邮件',
        backupPhaseStopping: '正在停止备份...',
        backupTriggerManual: '手动',
        backupTriggerScheduled: '定时',
        backupProgressSummary: '新增 {saved} 封 · 跳过 {skipped} 封 · 失败 {failed} 封',
        backupFolderProgress: '当前目录：{folder}',
        backupLastRunLabel: '最近一次备份',
        backupOutcomeOk: '成功',
        backupOutcomePartial: '部分成功',
        backupOutcomeStopped: '已停止',
        backupOutcomeError: '失败',
        backupOutcomeDenied: '已拦截',
        backupLastRunStats: '{time}（{trigger}）· 新增 {saved} 封 · 跳过 {skipped} 封 · 失败 {failed} 封 · {size}',
        backupNextRun: '下次计划时间：{time}',
        backupRetryAt: '已安排自动重试：{time}',
        backupBlockedLock: '已启用紧急访问锁定，无法启动本地备份。',
        backupBlockedConfig: '请先填写并保存 Exchange 服务器地址与密码。',
        backupBlockedUnsaved: '账号、目录权限或备份配置有未保存更改，请先点击「保存」后再立即备份。',
        backupViewHistoryBtn: '查看历史',
        backupTriggerUnknown: '本地备份',
        tabBackupHistory: '备份历史',
        backupHistoryTitle: '本地备份历史',
        backupHistorySubtitle: '记录每次手动与定时本地 .eml 备份的执行结果与失败摘要。绝不保存邮件正文、主题或密码。',
        backupHistoryStatRuns: '总次数',
        backupHistoryStatSaved: '累计新增',
        backupHistoryStatSize: '累计体积',
        backupHistoryStatIssues: '异常次数',
        backupHistoryFilterAll: '全部',
        backupHistoryFilterManual: '手动',
        backupHistoryFilterScheduled: '定时',
        backupHistoryFilterOk: '成功',
        backupHistoryFilterPartial: '部分成功',
        backupHistoryFilterFailed: '失败 / 停止',
        backupHistorySearchPlaceholder: '搜索备份目录、范围、错误码或失败目录...',
        backupHistoryClearConfirmText: '确定清空可见的备份历史记录？已备份的 .eml 邮件、去重索引、定时计划槽位及底层 audit.jsonl 均不受影响。',
        backupHistoryClearedOk: '备份历史记录已清空。',
        backupHistoryEmpty: '尚无本地备份记录。可在「配置与权限」中手动执行备份或开启定时计划。',
        backupHistoryFilterEmpty: '没有符合当前筛选条件的备份记录。',
        backupHistoryLoading: '正在加载本地备份历史...',
        backupHistoryUnavailable: '当前运行中的 DSH 后端暂不支持备份历史接口（HTTP 404），请重启 DSH 后启用。',
        backupHistoryPrivacyNote: '记录保存在本机 $DSH_HOME/dsh-exchange/backup-history.jsonl（0600 权限，滚动保留最新 200 条）。清空历史绝不会删除 .eml 备份、索引文件、定时槽位或 audit.jsonl。',
        backupHistoryHeadlineDir: '备份至 {dir}',
        backupHistoryHeadlineFallback: '本地邮件备份任务',
        backupHistorySavedTag: '新增 {count} 封',
        backupHistorySkippedTag: '跳过 {count} 封',
        backupHistoryFailedTag: '失败 {count} 封',
        backupHistoryFoldersTag: '扫描 {count} 个目录',
        backupHistoryFailuresToggle: '失败明细（{count}）',
      },
    };

    const STYLES = `
      .dsh-ex-root {
        display: flex;
        flex-direction: column;
        gap: 16px;
        color: var(--dsw-alias-label-primary, #111827);
        font-size: 13px;
        line-height: 1.5;
        max-width: 740px;
        color-scheme: light dark;
        accent-color: var(--dsw-alias-state-business-primary, #4176e6);
        padding-bottom: 12px;
      }
      .dsh-ex-root input[type="checkbox"],
      .dsh-ex-root input[type="radio"] {
        color-scheme: light dark;
        accent-color: var(--dsw-alias-state-business-primary, #4176e6);
      }
      .dsh-ex-header {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dsh-ex-title {
        margin: 0;
        font-size: 16px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary, #111827);
      }
      .dsh-ex-subtitle {
        margin: 0;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, #6b7280);
      }
      .dsh-ex-card {
        background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, transparent));
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
        border-radius: 10px;
        padding: 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .dsh-ex-card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .dsh-ex-card-title {
        margin: 0;
        font-size: 13px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary, #111827);
      }
      .dsh-ex-lock-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
        background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, transparent));
        flex-wrap: wrap;
      }
      .dsh-ex-lock-bar-active {
        color: var(--dsw-alias-state-error-primary, #dc2626);
        border-color: color-mix(in srgb, currentColor 40%, transparent);
        background: color-mix(in srgb, currentColor 10%, transparent);
      }
      .dsh-ex-lock-info {
        display: flex;
        flex-direction: column;
        gap: 3px;
        flex: 1;
        min-width: 220px;
      }
      .dsh-ex-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dsh-ex-row-2 {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 12px;
      }
      .dsh-ex-label {
        font-size: 12px;
        font-weight: 500;
        color: var(--dsw-alias-label-secondary, #4b5563);
      }
      .dsh-ex-input {
        width: 100%;
        box-sizing: border-box;
        padding: 7px 10px;
        border-radius: 6px;
        border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.3));
        background: var(--dsw-alias-bg-base, transparent);
        color: var(--dsw-alias-label-primary, inherit);
        font-size: 13px;
        outline: none;
      }
      .dsh-ex-input:focus {
        border-color: var(--dsw-alias-state-business-primary, #4176e6);
      }
      .dsh-ex-input-error {
        border-color: var(--dsw-alias-state-error-primary, #dc2626);
      }
      .dsh-ex-input:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
      .dsh-ex-hint {
        font-size: 11px;
        color: var(--dsw-alias-label-tertiary, #6b7280);
      }
      .dsh-ex-error-text {
        font-size: 11px;
        color: var(--dsw-alias-state-error-primary, #dc2626);
      }
      .dsh-ex-inline {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .dsh-ex-btn {
        appearance: none;
        border-radius: 6px;
        padding: 6px 12px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.3));
        background: var(--dsw-alias-button-floating-fill, transparent);
        color: var(--dsw-alias-label-primary, inherit);
        transition: background-color 120ms ease, opacity 120ms ease;
      }
      .dsh-ex-btn:hover:not(:disabled) {
        background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1));
      }
      .dsh-ex-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .dsh-ex-btn-primary {
        background: var(--dsw-alias-button-primary-fill, #111827);
        color: var(--dsw-alias-label-primary-foreground, #ffffff);
        border-color: transparent;
      }
      .dsh-ex-btn-primary:hover:not(:disabled) {
        background: var(--dsw-alias-button-primary-hover, #374151);
      }
      .dsh-ex-btn-danger {
        color: var(--dsw-alias-state-error-primary, #dc2626);
        border-color: color-mix(in srgb, currentColor 45%, transparent);
        background: color-mix(in srgb, currentColor 10%, transparent);
      }
      .dsh-ex-btn-danger:hover:not(:disabled) {
        background: color-mix(in srgb, currentColor 18%, transparent);
      }
      .dsh-ex-banner {
        padding: 8px 12px;
        border-radius: 8px;
        font-size: 12px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .dsh-ex-banner-ok {
        color: var(--dsw-alias-state-success-primary, #16a34a);
        border-color: color-mix(in srgb, currentColor 35%, transparent);
        background: color-mix(in srgb, currentColor 10%, transparent);
      }
      .dsh-ex-banner-err {
        color: var(--dsw-alias-state-error-primary, #dc2626);
        border-color: color-mix(in srgb, currentColor 35%, transparent);
        background: color-mix(in srgb, currentColor 10%, transparent);
      }
      .dsh-ex-banner-warn {
        color: var(--dsw-alias-state-warn-label, #d97706);
        border-color: color-mix(in srgb, currentColor 40%, transparent);
        background: color-mix(in srgb, currentColor 12%, transparent);
      }
      .dsh-ex-radios {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .dsh-ex-radio-row {
        display: flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
        font-size: 13px;
      }
      .dsh-ex-tree-toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .dsh-ex-tree {
        display: flex;
        flex-direction: column;
        gap: 3px;
        max-height: 260px;
        overflow-y: auto;
        padding: 6px;
        border-radius: 6px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
        background: var(--dsw-alias-bg-base, transparent);
      }
      .dsh-ex-folder-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 8px;
        border-radius: 5px;
      }
      .dsh-ex-folder-row:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08));
      }
      .dsh-ex-folder-left {
        display: flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
        flex: 1;
        min-width: 0;
      }
      .dsh-ex-folder-left-disabled {
        cursor: not-allowed;
        opacity: 0.72;
      }
      .dsh-ex-folder-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dsh-ex-folder-meta {
        font-size: 11px;
        color: var(--dsw-alias-label-tertiary, #6b7280);
        flex-shrink: 0;
      }
      .dsh-ex-pill {
        font-size: 11px;
        font-weight: 500;
        padding: 2px 9px;
        border-radius: 999px;
        border: 1px solid transparent;
        flex-shrink: 0;
      }
      .dsh-ex-pill-allow {
        color: var(--dsw-alias-state-success-primary, #16a34a);
        border-color: color-mix(in srgb, currentColor 35%, transparent);
        background: color-mix(in srgb, currentColor 12%, transparent);
      }
      .dsh-ex-pill-deny {
        color: var(--dsw-alias-state-error-primary, #dc2626);
        border-color: color-mix(in srgb, currentColor 35%, transparent);
        background: color-mix(in srgb, currentColor 12%, transparent);
      }
      .dsh-ex-pill-warn {
        color: var(--dsw-alias-state-warn-label, #d97706);
        border-color: color-mix(in srgb, currentColor 40%, transparent);
        background: color-mix(in srgb, currentColor 12%, transparent);
      }
      .dsh-ex-pill-neutral {
        color: var(--dsw-alias-label-secondary, #6b7280);
        border-color: var(--dsw-alias-border-l3, rgba(128,128,128,0.3));
        background: color-mix(in srgb, currentColor 8%, transparent);
      }
      .dsh-ex-version-bar {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 14px;
        border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
        background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04));
      }
      .dsh-ex-version-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .dsh-ex-version-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 12px;
      }
      .dsh-ex-version-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .dsh-ex-version-pill {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 999px;
        border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.3));
        background: var(--dsw-alias-bg-base, transparent);
        color: var(--dsw-alias-label-primary, #111827);
      }
      .dsh-ex-link-btn {
        text-decoration: none;
        display: inline-flex;
        align-items: center;
      }
      .dsh-ex-footer-bar {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px 14px;
        border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
        background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, transparent));
      }
      .dsh-ex-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .dsh-ex-limits {
        font-size: 11px;
        color: var(--dsw-alias-label-tertiary, #6b7280);
      }
      .dsh-ex-main-page {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-width: 0;
        min-height: 0;
        overflow: hidden;
        background: var(--dsw-alias-bg-base, transparent);
        color: var(--dsw-alias-label-primary, #111827);
      }
      .dsh-ex-main-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        scrollbar-gutter: stable;
      }
      .dsh-ex-main-content {
        max-width: 780px;
        margin: 0 auto;
        padding: calc(var(--dsh-frame-top-clearance, 0px) + 28px) clamp(20px, 4vw, 48px) 48px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .dsh-ex-main-topbar {
        display: flex;
        align-items: center;
        justify-content: flex-start;
      }
      .dsh-ex-back-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .dsh-ex-switch-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .dsh-ex-switch-info {
        display: flex;
        flex-direction: column;
        gap: 4px;
        flex: 1;
        min-width: 0;
      }
      .dsh-ex-switch {
        position: relative;
        flex-shrink: 0;
        width: 40px;
        height: 22px;
        border-radius: 999px;
        corner-shape: round;
        border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.42));
        background: var(--dsw-alias-border-l3, rgba(128,128,128,0.38));
        padding: 0;
        cursor: pointer;
        transition: background-color 140ms ease, border-color 140ms ease;
      }
      .dsh-ex-switch:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-alias-state-business-primary, #4176e6);
        outline-offset: 2px;
      }
      .dsh-ex-switch[aria-checked="true"] {
        background: var(--dsw-alias-state-business-primary, #4176e6);
        border-color: transparent;
      }
      .dsh-ex-switch:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .dsh-ex-switch-thumb {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 16px;
        height: 16px;
        border-radius: 999px;
        corner-shape: round;
        background: var(--dsw-alias-switch-thumb, #ffffff);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
        transition: transform 140ms ease;
      }
      .dsh-ex-switch[aria-checked="true"] .dsh-ex-switch-thumb {
        transform: translateX(18px);
      }
      .dsh-ex-tabs {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px;
        border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
        background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.06));
      }
      .dsh-ex-tab {
        appearance: none;
        flex: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: 7px 12px;
        border-radius: 7px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--dsw-alias-label-secondary, #6b7280);
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
      }
      .dsh-ex-tab:hover:not(.dsh-ex-tab-active) {
        color: var(--dsw-alias-label-primary, #111827);
        background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08));
      }
      .dsh-ex-tab-active {
        background: var(--dsw-alias-button-floating-fill, var(--dsw-alias-bg-base, #ffffff));
        color: var(--dsw-alias-label-primary, #111827);
        border-color: var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
        font-weight: 600;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
      }
      .dsh-ex-tab-count {
        font-size: 11px;
        font-weight: 600;
        padding: 1px 7px;
        border-radius: 999px;
        corner-shape: round;
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4176e6) 14%, transparent);
        color: var(--dsw-alias-state-business-primary, #4176e6);
      }
      .dsh-ex-source-switch {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
        padding: 4px;
        border-radius: 9px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
        background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.06));
      }
      .dsh-ex-source-opt {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: 8px 10px;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--dsw-alias-label-secondary, #6b7280);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
      }
      .dsh-ex-source-opt:hover:not(:disabled):not(.dsh-ex-source-opt-active) {
        color: var(--dsw-alias-label-primary, #111827);
        background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08));
      }
      .dsh-ex-source-opt:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-alias-state-business-primary, #4176e6);
        outline-offset: 1px;
      }
      .dsh-ex-source-opt:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      .dsh-ex-source-opt-active {
        background: var(--dsw-alias-button-floating-fill, var(--dsw-alias-bg-base, #ffffff));
        color: var(--dsw-alias-label-primary, #111827);
        border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4176e6) 45%, transparent);
        font-weight: 600;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
      }
      .dsh-ex-info-box {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
        background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.05));
      }
      .dsh-ex-info-title {
        font-size: 12px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary, #111827);
      }
      .dsh-ex-info-list {
        margin: 0;
        padding-left: 16px;
        display: flex;
        flex-direction: column;
        gap: 4px;
        font-size: 11px;
        color: var(--dsw-alias-label-secondary, #4b5563);
      }
      .dsh-ex-stat-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
        gap: 8px;
      }
      .dsh-ex-stat-card {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18));
        background: var(--dsw-alias-bg-base, transparent);
      }
      .dsh-ex-stat-val {
        font-size: 18px;
        font-weight: 700;
        line-height: 1.2;
        color: var(--dsw-alias-label-primary, #111827);
      }
      .dsh-ex-stat-val-warn {
        color: var(--dsw-alias-state-error-primary, #dc2626);
      }
      .dsh-ex-stat-label {
        font-size: 11px;
        color: var(--dsw-alias-label-tertiary, #6b7280);
      }
      .dsh-ex-chips {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .dsh-ex-chip {
        appearance: none;
        padding: 4px 10px;
        border-radius: 999px;
        corner-shape: round;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.24));
        background: var(--dsw-alias-bg-base, transparent);
        color: var(--dsw-alias-label-secondary, #4b5563);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
      }
      .dsh-ex-chip:hover:not(.dsh-ex-chip-active) {
        background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1));
        color: var(--dsw-alias-label-primary, #111827);
      }
      .dsh-ex-chip-active {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4176e6) 14%, transparent);
        border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4176e6) 45%, transparent);
        color: var(--dsw-alias-state-business-primary, #4176e6);
        font-weight: 600;
      }
      .dsh-ex-activity-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .dsh-ex-activity-item {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 11px 13px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
        border-left-width: 3px;
        background: var(--dsw-alias-bg-base, transparent);
      }
      .dsh-ex-activity-cat-read { border-left-color: var(--dsw-alias-state-business-primary, #4176e6); }
      .dsh-ex-activity-cat-draft { border-left-color: var(--dsw-alias-state-success-primary, #16a34a); }
      .dsh-ex-activity-cat-search { border-left-color: #6366f1; }
      .dsh-ex-activity-cat-analyze { border-left-color: #9333ea; }
      .dsh-ex-activity-cat-modify { border-left-color: var(--dsw-alias-state-warn-label, #d97706); }
      .dsh-ex-activity-cat-denied { border-left-color: var(--dsw-alias-state-error-primary, #dc2626); }
      .dsh-ex-activity-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .dsh-ex-activity-headline {
        font-size: 13px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary, #111827);
        word-break: break-word;
      }
      .dsh-ex-activity-details {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, #4b5563);
      }
      .dsh-ex-activity-tag {
        padding: 1px 7px;
        border-radius: 5px;
        background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.08));
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
        font-size: 11px;
        color: var(--dsw-alias-label-secondary, #4b5563);
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dsh-ex-activity-time {
        font-size: 11px;
        color: var(--dsw-alias-label-tertiary, #6b7280);
        font-variant-numeric: tabular-nums;
      }
      .dsh-ex-pill-info {
        color: var(--dsw-alias-state-business-primary, #4176e6);
        border-color: color-mix(in srgb, currentColor 35%, transparent);
        background: color-mix(in srgb, currentColor 11%, transparent);
      }
      .dsh-ex-empty-box {
        padding: 24px 16px;
        text-align: center;
        border-radius: 8px;
        border: 1px dashed var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
        color: var(--dsw-alias-label-secondary, #6b7280);
        font-size: 12px;
      }
      .dsh-ex-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 9999;
        background: rgba(0, 0, 0, 0.48);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .dsh-ex-modal {
        width: 100%;
        max-width: 480px;
        border-radius: 12px;
        padding: 18px 20px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
        background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, #ffffff));
        color: var(--dsw-alias-label-primary, #111827);
        box-shadow: 0 20px 48px rgba(0, 0, 0, 0.28);
        display: flex;
        flex-direction: column;
        gap: 12px;
        font-size: 13px;
        line-height: 1.55;
      }
      .dsh-ex-modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .dsh-ex-modal-title {
        margin: 0;
        font-size: 15px;
        font-weight: 700;
        color: var(--dsw-alias-label-primary, #111827);
      }
      .dsh-ex-modal-sub {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, #4b5563);
      }
      .dsh-ex-modal-section-label {
        font-size: 12px;
        font-weight: 600;
        color: var(--dsw-alias-label-secondary, #4b5563);
      }
      .dsh-ex-modal-list {
        margin: 0;
        padding-left: 18px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        color: var(--dsw-alias-label-primary, #111827);
      }
      .dsh-ex-modal-footer {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 4px;
      }
      .dsh-ex-backup-status-box {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
        background: var(--dsw-alias-bg-base, transparent);
        font-size: 12px;
      }
      .dsh-ex-backup-status-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .dsh-ex-backup-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, #4b5563);
        font-variant-numeric: tabular-nums;
      }
      .dsh-ex-backup-failures {
        margin-top: 2px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, #4b5563);
      }
      .dsh-ex-backup-failures summary {
        cursor: pointer;
        font-weight: 500;
        color: var(--dsw-alias-state-warning-primary, #d97706);
        user-select: none;
      }
      .dsh-ex-backup-failure-list {
        margin: 6px 0 0;
        padding-left: 16px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dsh-ex-backup-failure-item {
        word-break: break-word;
      }
    `;

    const STORAGE_KEY_SIDEBAR = 'dsh-exchange:showSidebarEntry';
    const STORAGE_KEY_LAST_SEEN_VERSION = 'dsh-exchange:lastSeenVersion';
    const GLOBAL_STYLE_ID = 'dsh-ex-global-styles';
    const PANEL_ID = SECTION_ID;

    function ensureGlobalStyles() {
      if (typeof document === 'undefined' || !document.head) return;
      if (document.getElementById(GLOBAL_STYLE_ID)) return;
      const style = document.createElement('style');
      style.id = GLOBAL_STYLE_ID;
      style.textContent = STYLES;
      document.head.appendChild(style);
    }

    function readStoredLastSeenVersion() {
      try {
        if (typeof localStorage !== 'undefined' && localStorage) {
          return String(localStorage.getItem(STORAGE_KEY_LAST_SEEN_VERSION) || '').trim();
        }
      } catch {
        // Ignore storage errors in restricted contexts.
      }
      return '';
    }

    function writeStoredLastSeenVersion(ver) {
      const clean = String(ver || '').trim();
      if (!clean) return;
      try {
        if (typeof localStorage !== 'undefined' && localStorage) {
          localStorage.setItem(STORAGE_KEY_LAST_SEEN_VERSION, clean);
        }
      } catch {
        // Ignore storage errors in restricted contexts.
      }
    }

    let dismissedReleaseVersion = '';
    let activeBootReleaseModalDispose = null;

    function resolveReleaseModalState({
      pluginVersion,
      serverLastSeen = '',
      storedLastSeen = '',
      dismissedInMemory = dismissedReleaseVersion,
    }) {
      const cleanCurrent = String(pluginVersion || '').trim();
      if (!cleanCurrent) {
        return { shouldShow: false, previousVersion: '' };
      }
      const cleanDismissed = String(dismissedInMemory || '').trim();
      const cleanServer = String(serverLastSeen || '').trim();
      const cleanStored = String(storedLastSeen || '').trim();
      if (cleanDismissed === cleanCurrent || cleanServer === cleanCurrent || cleanStored === cleanCurrent) {
        return { shouldShow: false, previousVersion: cleanServer || cleanStored };
      }
      const previousVersion = cleanServer || cleanStored;
      return { shouldShow: true, previousVersion };
    }

    function acknowledgeReleaseVersion(ver) {
      const clean = String(ver || '').trim();
      if (!clean) return;
      dismissedReleaseVersion = clean;
      writeStoredLastSeenVersion(clean);
      if (typeof fetch === 'function') {
        void fetch('dsh-exchange/api/save', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ui: { lastSeenVersion: clean } }),
        }).catch(() => {});
      }
    }

    function pickReleaseNoteLocale(releaseNote, t, version) {
      const isZh = t('whatsNewGotItBtn') === '我知道了';
      const langKey = isZh ? 'zh' : 'en';
      const altKey = isZh ? 'en' : 'zh';
      const title =
        (releaseNote && releaseNote.title && (releaseNote.title[langKey] || releaseNote.title[altKey])) ||
        t('whatsNewVersionTitle', { version });
      const rawItems =
        (releaseNote && releaseNote.highlights && (releaseNote.highlights[langKey] || releaseNote.highlights[altKey])) ||
        [];
      const items = Array.isArray(rawItems) && rawItems.length > 0 ? rawItems : [t('whatsNewEmptyFallback')];
      return { title, items };
    }

    function showBootReleaseNotesModal({ ctx, t, pluginVersion, previousVersion, hasAccount, releaseNote }) {
      if (typeof document === 'undefined' || !document.body) return null;
      if (activeBootReleaseModalDispose) {
        try {
          activeBootReleaseModalDispose();
        } catch {
          // Ignore prior modal teardown errors.
        }
      }
      ensureGlobalStyles();

      const backdrop = document.createElement('div');
      backdrop.className = 'dsh-ex-modal-backdrop';
      backdrop.setAttribute('data-testid', 'dsh-ex-boot-whats-new-modal');

      const dialog = document.createElement('div');
      dialog.className = 'dsh-ex-modal';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');

      const header = document.createElement('div');
      header.className = 'dsh-ex-modal-header';

      const titleEl = document.createElement('h3');
      titleEl.className = 'dsh-ex-modal-title';
      titleEl.textContent = previousVersion || hasAccount
        ? t('whatsNewUpgradedTitle', { version: pluginVersion })
        : t('whatsNewVersionTitle', { version: pluginVersion });

      const badge = document.createElement('span');
      badge.className = 'dsh-ex-version-pill';
      badge.textContent = `v${pluginVersion}`;
      header.appendChild(titleEl);
      header.appendChild(badge);
      dialog.appendChild(header);

      const { title: noteTitle, items } = pickReleaseNoteLocale(releaseNote, t, pluginVersion);
      const subEl = document.createElement('div');
      subEl.className = 'dsh-ex-modal-sub';
      subEl.textContent = previousVersion && previousVersion !== pluginVersion
        ? `${t('whatsNewFromTo', { from: previousVersion, to: pluginVersion })} · ${noteTitle}`
        : noteTitle;
      dialog.appendChild(subEl);

      const secLabel = document.createElement('div');
      secLabel.className = 'dsh-ex-modal-section-label';
      secLabel.textContent = t('whatsNewHighlightsLabel');
      dialog.appendChild(secLabel);

      const listEl = document.createElement('ul');
      listEl.className = 'dsh-ex-modal-list';
      for (const line of items) {
        const li = document.createElement('li');
        li.textContent = String(line);
        listEl.appendChild(li);
      }
      dialog.appendChild(listEl);

      const footer = document.createElement('div');
      footer.className = 'dsh-ex-modal-footer';

      let cleaned = false;
      const dispose = () => {
        if (cleaned) return;
        cleaned = true;
        document.removeEventListener('keydown', onKeyDown);
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
        if (activeBootReleaseModalDispose === dispose) activeBootReleaseModalDispose = null;
      };
      const confirmClose = () => {
        acknowledgeReleaseVersion(pluginVersion);
        dispose();
      };
      const onKeyDown = (e) => {
        if (e && e.key === 'Escape') confirmClose();
      };

      const layout = getLayoutService(ctx);
      if (layout && typeof layout.selectPanel === 'function') {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'dsh-ex-btn';
        openBtn.textContent = t('whatsNewOpenPanelBtn');
        openBtn.addEventListener('click', () => {
          confirmClose();
          try {
            layout.selectPanel(PANEL_ID);
          } catch {
            // Ignore panel navigation errors.
          }
        });
        footer.appendChild(openBtn);
      }

      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'dsh-ex-btn dsh-ex-btn-primary';
      okBtn.textContent = t('whatsNewGotItBtn');
      okBtn.addEventListener('click', confirmClose);
      footer.appendChild(okBtn);

      dialog.appendChild(footer);
      backdrop.appendChild(dialog);
      backdrop.addEventListener('click', (e) => {
        if (e && e.target === backdrop) confirmClose();
      });
      document.addEventListener('keydown', onKeyDown);
      document.body.appendChild(backdrop);

      activeBootReleaseModalDispose = dispose;
      return dispose;
    }

    function readStoredSidebarVisibility() {
      try {
        if (typeof localStorage !== 'undefined' && localStorage) {
          const val = localStorage.getItem(STORAGE_KEY_SIDEBAR);
          if (val === 'false') return false;
          if (val === 'true') return true;
        }
      } catch {
        // Ignore storage errors in restricted contexts.
      }
      return true;
    }

    function writeStoredSidebarVisibility(visible) {
      try {
        if (typeof localStorage !== 'undefined' && localStorage) {
          localStorage.setItem(STORAGE_KEY_SIDEBAR, visible ? 'true' : 'false');
        }
      } catch {
        // Ignore storage errors in restricted contexts.
      }
    }

    function getLayoutService(ctx) {
      if (!ctx) return undefined;
      if (typeof ctx.get === 'function') return ctx.get('layout');
      return ctx.layout;
    }

    function leaveMainPanelIfActive(ctx) {
      const layout = getLayoutService(ctx);
      if (!layout || typeof layout.selectPanel !== 'function') return;
      const snap = layout.panelInfo && typeof layout.panelInfo.getSnapshot === 'function'
        ? layout.panelInfo.getSnapshot()
        : layout.panelInfo;
      if (snap && snap.activePanelId === PANEL_ID) {
        layout.selectPanel(null);
      }
    }

    function createSidebarVisibilityController(ctx, t, MainPageComponent) {
      let visible = readStoredSidebarVisibility();
      let slotDisposers = [];
      let disposed = false;
      let userExplicitlyToggled = false;
      const listeners = new Set();

      const notify = () => {
        for (const fn of listeners) {
          try {
            fn(visible);
          } catch {
            // Isolate listener errors.
          }
        }
      };

      const mountSlots = () => {
        if (disposed || slotDisposers.length > 0) return;
        const dMain = ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: PANEL_ID,
              locale: NS,
            },
            MainPageComponent,
          ),
        );
        const dPanel = ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 20,
              label: () => t('nav'),
              locale: NS,
            },
            MailSvgIcon,
          ),
        );
        if (typeof dMain === 'function') slotDisposers.push(dMain);
        if (typeof dPanel === 'function') slotDisposers.push(dPanel);
      };

      const unmountSlots = () => {
        leaveMainPanelIfActive(ctx);
        for (const dispose of slotDisposers.splice(0)) {
          try {
            dispose();
          } catch {
            // Ignore disposal errors.
          }
        }
      };

      const setVisible = (next, opts) => {
        if (disposed) return;
        const boolNext = Boolean(next);
        if (!opts || opts.fromServer !== true) {
          userExplicitlyToggled = true;
        }
        if (!opts || opts.persistLocal !== false) {
          writeStoredSidebarVisibility(boolNext);
        }
        visible = boolNext;
        if (visible) mountSlots();
        else unmountSlots();
        notify();
      };

      const syncFromServer = (data, opts) => {
        if (disposed) return;
        if (opts && opts.fromBoot && userExplicitlyToggled) return;
        if (data && data.ui && typeof data.ui.showSidebarEntry === 'boolean') {
          setVisible(data.ui.showSidebarEntry, { fromServer: true });
        }
      };

      if (visible) {
        mountSlots();
      }

      return {
        getSnapshot() {
          return visible;
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        setVisible,
        syncFromServer,
        dispose() {
          disposed = true;
          unmountSlots();
          listeners.clear();
        },
      };
    }

    let activeSidebarController = null;

    function normalizePath(p) {
      return String(p || '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/\/+/g, '/')
        .replace(/^\/+|\/+$/g, '');
    }

    /**
     * Segment-by-segment tree sort so parent + descendants always stay contiguous
     * ahead of hyphenated siblings (e.g. 认证项目, 认证项目/Widevine, 认证项目-归档).
     */
    function sortFolderPaths(paths) {
      return Array.from(paths || []).sort((a, b) => {
        const segA = String(a).split('/');
        const segB = String(b).split('/');
        const len = Math.min(segA.length, segB.length);
        for (let i = 0; i < len; i++) {
          if (segA[i] !== segB[i]) {
            return segA[i].localeCompare(segB[i]);
          }
        }
        return segA.length - segB.length;
      });
    }

    /**
     * Pure folder toggle with parent -> child cascade (PRD 3.2.4):
     * Checking or unchecking a folder toggles that folder AND all its known descendants.
     */
    function toggleFolderSelection(currentSelected, targetPath, checked, allKnownPaths) {
      const target = normalizePath(targetPath);
      if (!target) return Array.isArray(currentSelected) ? currentSelected.slice() : [];
      const set = new Set((currentSelected || []).map(normalizePath).filter(Boolean));
      const descendants = (allKnownPaths || [])
        .map(normalizePath)
        .filter((p) => p === target || p.startsWith(target + '/'));
      if (descendants.length === 0) descendants.push(target);

      for (const p of descendants) {
        if (checked) set.add(p);
        else set.delete(p);
      }
      return Array.from(set);
    }

    /**
     * Returns the nearest strict ancestor in selectedSet (used in Blacklist mode
     * so children inherited from a blocked parent show disabled + Inherited).
     */
    function getAncestorBlockedPath(path, selectedSet) {
      const norm = normalizePath(path);
      if (!norm || !selectedSet) return null;
      const segs = norm.split('/');
      for (let i = segs.length - 1; i >= 1; i--) {
        const prefix = segs.slice(0, i).join('/');
        if (selectedSet.has(prefix)) return prefix;
      }
      return null;
    }

    /**
     * In Whitelist mode, a parent folder that is itself unchecked while at least one
     * descendant is checked renders as indeterminate.
     */
    function isFolderIndeterminate(path, mode, selectedSet, allKnownPaths) {
      if (mode !== 'whitelist') return false;
      const norm = normalizePath(path);
      if (!norm || !selectedSet || selectedSet.has(norm)) return false;
      const prefix = norm + '/';
      for (const p of allKnownPaths || []) {
        if (p.startsWith(prefix) && selectedSet.has(p)) {
          return true;
        }
      }
      return false;
    }

    function computeRowAllowed(path, mode, selectedSet, emergencyLock) {
      if (emergencyLock) return false;
      if (mode === 'whitelist') {
        return selectedSet.has(path);
      }
      for (const blocked of selectedSet) {
        if (path === blocked || path.startsWith(blocked + '/')) {
          return false;
        }
      }
      return true;
    }

    function validateClientServerUrl(raw) {
      const trimmed = String(raw || '').trim();
      if (!trimmed) return null;
      let parsed;
      try {
        parsed = new URL(trimmed);
      } catch {
        return 'errInvalidUrl';
      }
      if (parsed.protocol !== 'https:') {
        return 'errHttpsOnly';
      }
      if (!parsed.hostname) {
        return 'errInvalidUrl';
      }
      return null;
    }

    function validateClientLocalEmail(raw, { requireNonEmpty = false } = {}) {
      const str = String(raw ?? '');
      if (/[\x00-\x1f\x7f]/.test(str)) return 'errInvalidLocalEmail';
      const trimmed = str.trim();
      if (!trimmed) {
        return requireNonEmpty ? 'errInvalidLocalEmail' : null;
      }
      if (!/^[^\s@<>",;:\x00-\x1f\x7f]+@[^\s@<>",;:\x00-\x1f\x7f]+\.[^\s@<>",;:\x00-\x1f\x7f]+$/.test(trimmed)) {
        return 'errInvalidLocalEmail';
      }
      const atIdx = trimmed.indexOf('@');
      const domainPart = trimmed.slice(atIdx + 1);
      if (
        atIdx <= 0 ||
        trimmed.indexOf('@', atIdx + 1) !== -1 ||
        domainPart.startsWith('.') ||
        domainPart.endsWith('.') ||
        domainPart.includes('..')
      ) {
        return 'errInvalidLocalEmail';
      }
      return null;
    }

    function suggestInitialLocalEmail({ email, username } = {}) {
      const candidates = [email, username];
      for (const candidate of candidates) {
        const trimmed = String(candidate || '').trim();
        if (trimmed && validateClientLocalEmail(trimmed) === null) {
          return trimmed;
        }
      }
      return '';
    }

    function normalizeMailSource(raw) {
      const src = String(raw || '');
      return src === 'outlook-local' || src === 'outlook-new' ? src : 'ews';
    }

    function isOutlookModeSource(src) {
      return src === 'outlook-local' || src === 'outlook-new';
    }

    function buildAccountContextKey({ accountSource, serverUrl, domain, username, email, localEmail }) {
      const src = normalizeMailSource(accountSource);
      if (isOutlookModeSource(src)) {
        const cleanLocal = String(localEmail || '').trim().toLowerCase();
        return cleanLocal ? `${src}:${cleanLocal}` : '';
      }
      const cleanUrl = String(serverUrl || '').trim().toLowerCase();
      const cleanDomain = String(domain || '').trim().toLowerCase();
      const cleanUser = String(username || '').trim().toLowerCase();
      const cleanEmail = String(email || '').trim().toLowerCase();
      const principal = cleanUser || cleanEmail;
      if (!cleanUrl && !principal) return '';
      return `ews:${cleanUrl}|${cleanDomain}|${principal}`;
    }

    function normalizeClientAccessPolicies(rawMap, activeKey, activeAccess) {
      const out = {};
      if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
        for (const [rawKey, entry] of Object.entries(rawMap)) {
          const key = String(rawKey || '').trim().toLowerCase();
          if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
          out[key] = {
            mode: entry.mode === 'whitelist' ? 'whitelist' : 'blacklist',
            folders: Array.isArray(entry.folders) ? entry.folders.map(normalizePath).filter(Boolean) : [],
          };
        }
      }
      if (activeKey && activeAccess && typeof activeAccess === 'object') {
        out[activeKey] = {
          mode: activeAccess.mode === 'whitelist' ? 'whitelist' : 'blacklist',
          folders: Array.isArray(activeAccess.folders) ? activeAccess.folders.map(normalizePath).filter(Boolean) : [],
        };
      }
      return out;
    }

    function validateClientBackupDir(rawDir, { requireNonEmpty = false } = {}) {
      const str = String(rawDir ?? '');
      if (str.includes('\0')) return 'errInvalidBackupDir';
      const trimmed = str.trim();
      if (!trimmed) {
        return requireNonEmpty ? 'errBackupDirEmpty' : null;
      }
      if (/^\/+$/.test(trimmed) || /^[A-Za-z]:[\\/]*$/.test(trimmed)) {
        return 'errInvalidBackupDirRoot';
      }
      return null;
    }

    function formatApiError(data, status, t, opts) {
      const code = data && typeof data.error === 'string' ? data.error : '';
      const details = data && data.details && typeof data.details === 'object' ? data.details : {};
      if (status === 401 && !code) return t('errUnauthorized', { status: String(status) });
      if (status === 403 && !code) return t('errUnauthorized', { status: String(status) });

      const reason = typeof details.reason === 'string' ? details.reason : '';
      const isOutlookLocal =
        details.source === 'outlook-local' ||
        Boolean(opts && opts.source === 'outlook-local');
      const isOutlookNew =
        details.source === 'outlook-new' ||
        Boolean(opts && opts.source === 'outlook-new');

      let msg = '';
      if (reason === 'invalid_source') {
        msg = t('errInvalidSource');
      } else if (reason === 'unsupported_platform') {
        msg = t('errOutlookUnsupportedPlatform');
      } else if (reason === 'missing_local_email' || reason === 'invalid_local_email') {
        msg = t('errInvalidLocalEmail');
      } else if (reason === 'unverified_folders') {
        msg = t('errUnverifiedFolders');
      } else if (reason === 'outlook_automation_denied') {
        msg = t('errOutlookPerm');
      } else if (isOutlookNew) {
        if (
          code === 'PERM_001' &&
          (reason === 'emergency_lock' || reason === 'in_blacklist' || reason === 'not_in_whitelist')
        ) {
          msg = t('errPerm');
        } else if (reason === 'full_disk_access_denied') {
          msg = t('errNewOutlookFda');
        } else if (data && typeof data.message === 'string' && data.message.trim()) {
          msg = data.message.trim();
        } else if (code === 'PERM_001') {
          msg = t('errNewOutlookFda');
        } else {
          msg = t('errNewOutlookGeneric');
        }
      } else if (isOutlookLocal) {
        if (
          code === 'PERM_001' &&
          (reason === 'emergency_lock' || reason === 'in_blacklist' || reason === 'not_in_whitelist')
        ) {
          msg = t('errPerm');
        } else if (data && typeof data.message === 'string' && data.message.trim()) {
          msg = data.message.trim();
        } else if (code === 'PERM_001') {
          msg = t('errOutlookPerm');
        } else {
          msg = t('errOutlookGeneric');
        }
      } else if (code === 'AUTH_001') {
        msg = t('errAuth');
      } else if (code === 'RATE_001') {
        msg = t('errRate');
      } else if (code === 'PERM_001') {
        msg = t('errPerm');
      } else if (code === 'BACKUP_IN_PROGRESS') {
        msg = t('errBackupInProgress');
      } else if (code === 'NET_001') {
        if (details.protocol && details.protocol !== 'https:') {
          msg = t('errHttpsOnly');
        } else if (details.serverUrl !== undefined) {
          msg = t('errInvalidUrl');
        } else if (details.backupDir !== undefined) {
          const dirStr = String(details.backupDir).trim();
          if (!dirStr) msg = t('errBackupDirEmpty');
          else if (/^\/+$/.test(dirStr) || /^[A-Za-z]:[\\/]*$/.test(dirStr)) msg = t('errInvalidBackupDirRoot');
          else msg = t('errInvalidBackupDir');
        } else if (details.category === 'dns') {
          msg = t('errNetDns');
        } else if (details.category === 'tls') {
          msg = t('errNetTls');
        } else if (details.category === 'timeout') {
          msg = t('errNetTimeout');
        } else if (details.category === 'connection') {
          msg = t('errNetConn');
        } else {
          msg = t('errNetGeneric');
        }
      } else if (data && typeof data.message === 'string' && data.message) {
        msg = data.message;
      } else {
        msg = t('errGeneric', { status: String(status || 0) });
      }
      return code ? `[${code}] ${msg}` : msg;
    }

    function extractTriggerToken(prefix) {
      const clean = String(prefix || '@mail').trim().replace(/^@+/, '');
      return clean || 'mail';
    }

    function matchesMailTrigger(query, triggerName) {
      const q = String(query || '').trim().toLowerCase();
      const target = String(triggerName || 'mail').trim().toLowerCase();
      if (q === '') return true;
      return target.startsWith(q);
    }

    function MailSvgIcon(props) {
      const size = props && props.size ? props.size : 16;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.9,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('rect', { x: 2.5, y: 4.5, width: 19, height: 15, rx: 2.5 }),
        h('path', { d: 'm3.5 6.5 8.5 6.2 8.5-6.2' }),
      );
    }

    async function readJsonSafely(resp) {
      const text = await resp.text();
      if (!text) return {};
      try {
        return JSON.parse(text);
      } catch {
        return { message: text.slice(0, 200) };
      }
    }

    function makeFormSnapshot({
      accountSource,
      serverUrl,
      domain,
      username,
      localEmail,
      mode,
      folders,
      backupDir,
      backupRange,
      backupSchedule,
      backupTime,
      backupDayOfWeek,
    }) {
      const src = normalizeMailSource(accountSource);
      return JSON.stringify({
        accountSource: src,
        ...(isOutlookModeSource(src)
          ? { localEmail: String(localEmail || '').trim() }
          : {
              serverUrl: String(serverUrl || '').trim(),
              domain: String(domain || '').trim(),
              username: String(username || '').trim(),
            }),
        mode,
        folders: sortFolderPaths(folders || []),
        backupDir: String(backupDir || '').trim(),
        backupRange: backupRange || 'all',
        backupSchedule: backupSchedule || 'off',
        backupTime: String(backupTime || '02:00').trim() || '02:00',
        backupDayOfWeek: Number.isInteger(Number(backupDayOfWeek)) ? Number(backupDayOfWeek) : 0,
      });
    }

    function makeBackupPreconditionsSnapshot({
      accountSource,
      serverUrl,
      domain,
      username,
      localEmail,
      mode,
      folders,
      backupDir,
      backupRange,
    }) {
      const src = normalizeMailSource(accountSource);
      return JSON.stringify({
        accountSource: src,
        ...(isOutlookModeSource(src)
          ? { localEmail: String(localEmail || '').trim() }
          : {
              serverUrl: String(serverUrl || '').trim(),
              domain: String(domain || '').trim(),
              username: String(username || '').trim(),
            }),
        mode: mode === 'whitelist' ? 'whitelist' : 'blacklist',
        folders: sortFolderPaths(folders || []),
        backupDir: String(backupDir || '').trim(),
        backupRange: backupRange || 'all',
      });
    }

    function extractBackupSnapshot(raw) {
      const src = raw && typeof raw === 'object' ? raw : {};
      return {
        running: Boolean(src.running),
        trigger: src.trigger === 'manual' || src.trigger === 'scheduled' ? src.trigger : null,
        phase: typeof src.phase === 'string' && src.phase ? src.phase : 'idle',
        currentFolder: typeof src.currentFolder === 'string' ? src.currentFolder : '',
        processedCount: Number.isFinite(Number(src.processedCount)) ? Number(src.processedCount) : 0,
        savedCount: Number.isFinite(Number(src.savedCount)) ? Number(src.savedCount) : 0,
        skippedCount: Number.isFinite(Number(src.skippedCount)) ? Number(src.skippedCount) : 0,
        failedCount: Number.isFinite(Number(src.failedCount)) ? Number(src.failedCount) : 0,
        startedAt: typeof src.startedAt === 'string' ? src.startedAt : null,
        lastRun: src.lastRun && typeof src.lastRun === 'object' ? src.lastRun : null,
        nextScheduledAt: typeof src.nextScheduledAt === 'string' ? src.nextScheduledAt : null,
      };
    }

    const HISTORY_PAGE_SIZE = 50;
    const EMPTY_HISTORY_STATS = {
      total: 0,
      read: 0,
      draft: 0,
      search: 0,
      analyze: 0,
      modify: 0,
      denied: 0,
      error: 0,
    };

    const EMPTY_BACKUP_HISTORY_STATS = {
      totalRuns: 0,
      totalSaved: 0,
      totalBytes: 0,
      issueRuns: 0,
      manualRuns: 0,
      scheduledRuns: 0,
    };

    function formatBytes(bytes) {
      const n = Number(bytes);
      if (!Number.isFinite(n) || n < 0) return '0 B';
      if (n < 1024) return `${Math.round(n)} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    }

    function formatDurationMs(ms) {
      const n = Number(ms);
      if (!Number.isFinite(n) || n < 0) return '0ms';
      if (n < 1000) return `${Math.round(n)}ms`;
      const secs = Math.round(n / 1000);
      if (secs < 60) return `${secs}s`;
      const mins = Math.floor(secs / 60);
      const rem = secs % 60;
      return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
    }

    function formatLocalTimestamp(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso);
      const pad = (x) => String(x).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    function formatActivityEntry(item, t) {
      const action = String((item && item.action) || 'unknown');
      const outcome = (item && item.outcome) || 'ok';
      const folder = item && item.folder ? String(item.folder) : '';
      const s = (item && item.summary && typeof item.summary === 'object') ? item.summary : {};
      const actionKey = `act_${action}`;
      const translatedAction = t(actionKey);
      const actionLabel = translatedAction !== actionKey ? translatedAction : action;
      const details = [];
      let headline = actionLabel;

      if (action === 'read_email') {
        if (outcome === 'denied') {
          headline = t('histBlockedFolder');
        } else if (s.subject) {
          headline = s.subject;
        } else if (folder) {
          headline = t('histReadFallback', { folder });
        } else {
          headline = t('histReadFallbackNoFolder');
        }
        if (s.from) details.push(t('histFrom', { val: s.from }));
        if (folder) details.push(t('histFolder', { val: folder }));
        if (s.attachmentCount > 0) details.push(t('histAttachments', { count: String(s.attachmentCount) }));
        if (outcome === 'ok' && s.markAsRead) details.push(t('histMarkedRead'));
      } else if (action === 'save_draft') {
        headline = s.subject ? t('histDraftHeadline', { subject: s.subject }) : actionLabel;
        if (Array.isArray(s.to) && s.to.length > 0) {
          const toText = s.toCount > s.to.length ? `${s.to.join(', ')} (+${s.toCount - s.to.length})` : s.to.join(', ');
          details.push(t('histTo', { val: toText }));
        }
        if (s.ccCount > 0) details.push(t('histCcCount', { count: String(s.ccCount) }));
        if (s.isReply) details.push(t('histDraftReply'));
        if (typeof s.bodyChars === 'number' && s.bodyChars > 0) {
          details.push(t('histChars', { count: String(s.bodyChars) }));
        }
        if (outcome === 'ok') details.push(t('histDraftOnly'));
      } else if (action === 'reply_draft') {
        if (outcome === 'denied') {
          headline = t('histBlockedFolder');
        } else {
          headline = s.subject ? t('histDraftHeadline', { subject: s.subject }) : actionLabel;
        }
        if (Array.isArray(s.to) && s.to.length > 0) {
          const toText = s.toCount > s.to.length ? `${s.to.join(', ')} (+${s.toCount - s.to.length})` : s.to.join(', ');
          details.push(t('histTo', { val: toText }));
        }
        if (s.ccCount > 0) details.push(t('histCcCount', { count: String(s.ccCount) }));
        if (outcome !== 'ok' && folder) details.push(t('histFolder', { val: folder }));
        if (typeof s.replyAll === 'boolean') {
          details.push(s.replyAll ? t('histDraftReplyAll') : t('histDraftReplyThreaded'));
        }
        if (typeof s.bodyChars === 'number' && s.bodyChars > 0) {
          details.push(t('histChars', { count: String(s.bodyChars) }));
        }
        if (outcome === 'ok') details.push(t('histDraftOnly'));
      } else if (action === 'forward_draft') {
        if (outcome === 'denied') {
          headline = t('histBlockedFolder');
        } else {
          headline = s.subject ? t('histDraftHeadline', { subject: s.subject }) : actionLabel;
        }
        if (Array.isArray(s.to) && s.to.length > 0) {
          const toText = s.toCount > s.to.length ? `${s.to.join(', ')} (+${s.toCount - s.to.length})` : s.to.join(', ');
          details.push(t('histTo', { val: toText }));
        }
        if (s.ccCount > 0) details.push(t('histCcCount', { count: String(s.ccCount) }));
        if (outcome !== 'ok' && folder) details.push(t('histFolder', { val: folder }));
        details.push(t('histDraftForward'));
        if (typeof s.bodyChars === 'number' && s.bodyChars > 0) {
          details.push(t('histChars', { count: String(s.bodyChars) }));
        }
        if (outcome === 'ok') details.push(t('histDraftOnly'));
      } else if (action === 'update_draft') {
        headline = s.subject ? t('histDraftHeadline', { subject: s.subject }) : t('histUpdateDraftFallback');
        if (Array.isArray(s.updatedFields) && s.updatedFields.length > 0) {
          details.push(t('histUpdatedFields', { val: s.updatedFields.join(', ') }));
        }
        if (Array.isArray(s.to) && s.to.length > 0) {
          details.push(t('histTo', { val: s.to.join(', ') }));
        }
      } else if (action === 'delete_draft') {
        headline = outcome === 'denied'
          ? t('histDeleteDraftDenied')
          : outcome === 'error'
            ? t('histDeleteDraftFailed')
            : t('histDeleteDraft');
      } else if (action === 'search_emails') {
        headline = s.query
          ? t('histSearchQuery', { q: s.query })
          : s.subject
            ? t('histSearchQuery', { q: s.subject })
            : t('histSearchFallback');
        if (folder) {
          details.push(t('histFolder', { val: folder === '*' ? t('histAllReadableFolders') : folder }));
        }
        const hitCount = typeof s.total === 'number' ? s.total : item.count;
        if (outcome === 'ok' && typeof hitCount === 'number') details.push(t('histHits', { count: String(hitCount) }));
        if (s.from) details.push(t('histFrom', { val: s.from }));
        if (s.ccFilter) details.push(t('histCc', { val: s.ccFilter }));
        if (typeof s.days === 'number') details.push(t('histDays', { days: String(s.days) }));
        if (s.unreadOnly) details.push(t('histUnreadOnly'));
        if (s.importantOnly) details.push(t('histImportantOnly'));
        if (s.hasAttachments) details.push(t('histHasAttachmentsOnly'));
      } else if (action === 'list_recent_emails') {
        headline = t('histRecentHeadline', { days: String(s.days || 7) });
        const retCount = typeof s.returnedCount === 'number' ? s.returnedCount : item.count;
        if (outcome === 'ok' && typeof retCount === 'number') details.push(t('histReturned', { count: String(retCount) }));
        if (s.unreadOnly) details.push(t('histUnreadOnly'));
        if (Array.isArray(s.sampleSubjects) && s.sampleSubjects.length > 0) {
          details.push(s.sampleSubjects.join(' · '));
        }
      } else if (action === 'list_folders') {
        headline = t('histFoldersFallback');
        if (typeof s.folderCount === 'number' && typeof s.readableCount === 'number') {
          details.push(t('histFoldersSummary', { total: String(s.folderCount), readable: String(s.readableCount) }));
        } else if (outcome === 'ok' && typeof item.count === 'number') {
          details.push(t('histFoldersCount', { count: String(item.count) }));
        }
      } else if (action === 'create_folder') {
        const targetPath = folder || s.parentFolder || '';
        headline = outcome === 'denied'
          ? t('histCreateFolderDenied', { folder: s.parentFolder || targetPath })
          : outcome === 'error'
            ? t('histCreateFolderFailed', { folder: targetPath })
            : t('histCreateFolderHeadline', { folder: targetPath });
        if (s.parentFolder) details.push(t('histParentFolder', { val: s.parentFolder }));
      } else if (action === 'get_thread') {
        if (outcome === 'denied') {
          headline = t('histBlockedFolder');
        } else {
          headline = s.subject ? s.subject : t('histThreadFallback');
        }
        const msgCount = typeof s.messageCount === 'number' ? s.messageCount : item.count;
        if (outcome === 'ok' && typeof msgCount === 'number') details.push(t('histThreadCount', { count: String(msgCount) }));
        if (folder) details.push(t('histFolder', { val: folder }));
      } else if (action === 'parse_jira_notifications') {
        if (outcome !== 'ok') {
          headline = t('histJiraNonOk', { days: String(s.days || 7) });
        } else {
          const cnt = typeof s.matchedCount === 'number' ? s.matchedCount : (item.count ?? 0);
          headline = t('histJiraSummary', { days: String(s.days || 7), count: String(cnt) });
        }
        if (Array.isArray(s.issueKeys) && s.issueKeys.length > 0) {
          details.push(t('histIssues', { val: s.issueKeys.join(', ') }));
        }
      } else if (action === 'extract_todos') {
        if (outcome !== 'ok') {
          headline = t('histTodosNonOk', { days: String(s.days || 7) });
        } else {
          const cnt = typeof s.todoCount === 'number' ? s.todoCount : (item.count ?? 0);
          headline = t('histTodosSummary', { days: String(s.days || 7), count: String(cnt) });
        }
        if (s.urgentCount > 0) details.push(t('histUrgentCount', { count: String(s.urgentCount) }));
        if (Array.isArray(s.sampleTitles) && s.sampleTitles.length > 0) {
          details.push(s.sampleTitles.join(' · '));
        }
      } else if (action === 'summarize_project') {
        headline = s.project
          ? t('histProjectSummary', { project: s.project, days: String(s.days || 30) })
          : actionLabel;
        if (outcome === 'ok' && typeof s.relatedCount === 'number') {
          details.push(t('histProjectCounts', {
            related: String(s.relatedCount),
            blocking: String(s.blockingCount || 0),
            actions: String(s.nextActionCount || 0),
          }));
        } else if (outcome === 'ok' && typeof item.count === 'number') {
          details.push(t('histHits', { count: String(item.count) }));
        }
      } else if (action === 'download_attachment') {
        headline = s.fileName ? t('histAttachmentHeadline', { name: s.fileName }) : actionLabel;
        if (typeof s.size === 'number') details.push(formatBytes(s.size));
      } else if (action === 'save_email') {
        if (outcome === 'denied') {
          headline = t('histBlockedFolder');
        } else if (outcome === 'error') {
          headline = s.subject ? s.subject : t('histSaveEmailFailed');
        } else {
          headline = s.fileName
            ? t('histSaveEmailHeadline', { name: s.fileName })
            : (s.subject ? s.subject : actionLabel);
        }
        if (s.subject && s.fileName && outcome === 'ok') details.push(s.subject);
        if (typeof s.size === 'number') details.push(formatBytes(s.size));
        if (folder) details.push(t('histFolder', { val: folder }));
        if (outcome === 'ok' && s.attachmentCount > 0) details.push(t('histAttachments', { count: String(s.attachmentCount) }));
        if (outcome === 'ok' && s.skippedAttachmentCount > 0) details.push(t('histSkippedAttachments', { count: String(s.skippedAttachmentCount) }));
      } else if (action === 'move_email') {
        const dest = s.targetFolder || folder;
        if (dest) {
          headline = outcome === 'denied'
            ? t('histMoveDenied', { folder: dest })
            : outcome === 'error'
              ? t('histMoveFailed', { folder: dest })
              : t('histMoveHeadline', { folder: dest });
        } else {
          headline = actionLabel;
        }
        if (typeof s.batchCount === 'number') details.push(t('histBatchCount', { count: String(s.batchCount) }));
        if (typeof s.failedCount === 'number' && s.failedCount > 0) details.push(t('histBatchFailedCount', { count: String(s.failedCount) }));
      } else if (action === 'mark_email') {
        const marks = [];
        if (s.isRead === true) marks.push(t('histMarkRead'));
        if (s.isRead === false) marks.push(t('histMarkUnread'));
        if (s.isFlagged === true) marks.push(t('histMarkFlagged'));
        if (s.isFlagged === false) marks.push(t('histMarkUnflagged'));
        if (s.importance) marks.push(t('histMarkImportance', { val: s.importance }));
        if (Array.isArray(s.categories)) {
          marks.push(s.categories.length > 0
            ? t('histMarkCategories', { val: s.categories.join(', ') })
            : t('histMarkCategoriesCleared'));
        }
        headline = marks.length > 0 ? `${actionLabel}: ${marks.join(' · ')}` : t('histMarkFallback');
        if (typeof s.batchCount === 'number') details.push(t('histBatchCount', { count: String(s.batchCount) }));
        if (typeof s.failedCount === 'number' && s.failedCount > 0) details.push(t('histBatchFailedCount', { count: String(s.failedCount) }));
      } else if (action === 'delete_email') {
        if (s.permanentAttempt) {
          headline = t('histPermDeleteBlocked');
        } else if (outcome === 'denied') {
          headline = t('histDeleteEmailDenied');
        } else if (outcome === 'error') {
          headline = t('histDeleteEmailFailed');
        } else {
          headline = t('histDeleteRecoverable');
        }
        if (folder) details.push(t('histFolder', { val: folder }));
        if (typeof s.batchCount === 'number') details.push(t('histBatchCount', { count: String(s.batchCount) }));
        if (typeof s.failedCount === 'number' && s.failedCount > 0) details.push(t('histBatchFailedCount', { count: String(s.failedCount) }));
      } else {
        if (folder) details.push(t('histFolder', { val: folder }));
        if (typeof item.count === 'number') details.push(t('histReturned', { count: String(item.count) }));
      }

      return {
        actionLabel,
        headline,
        details,
      };
    }

    function ExchangeSettingsPanel(props) {
      const t = props.t || ((k) => k);
      const hideHeader = Boolean(props && props.hideHeader);
      const tRef = useRef(t);
      tRef.current = t;
      const mountedRef = useRef(true);

      useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
        };
      }, []);

      const [loading, setLoading] = useState(true);
      const [loadFailed, setLoadFailed] = useState(false);
      const [loadErrorMsg, setLoadErrorMsg] = useState('');

      const [serverUrl, setServerUrl] = useState('');
      const [domain, setDomain] = useState('');
      const [username, setUsername] = useState('');
      const [passwordSet, setPasswordSet] = useState(false);
      const [passwordSource, setPasswordSource] = useState('none');
      const [editingPassword, setEditingPassword] = useState(false);
      const [showPassword, setShowPassword] = useState(false);
      const [passwordInput, setPasswordInput] = useState('');

      const [mode, setMode] = useState('blacklist');
      // Separate per-mode folder sets prevent switching Whitelist <-> Blacklist from inverting sensitive folders (UX C4).
      const [modeFolders, setModeFolders] = useState({ whitelist: [], blacklist: [] });
      const [knownFolders, setKnownFolders] = useState([]);
      const [probedPaths, setProbedPaths] = useState(null);
      const [folderFilter, setFolderFilter] = useState('');
      const [emergencyLock, setEmergencyLock] = useState(false);
      const [togglingLock, setTogglingLock] = useState(false);
      const [showSidebarEntry, setShowSidebarEntry] = useState(() =>
        activeSidebarController ? activeSidebarController.getSnapshot() : readStoredSidebarVisibility(),
      );
      const [togglingSidebar, setTogglingSidebar] = useState(false);
      const [limits, setLimits] = useState(null);

      const [savedSnapshot, setSavedSnapshot] = useState('');
      const [probing, setProbing] = useState(false);
      const [saving, setSaving] = useState(false);
      const [confirmingReset, setConfirmingReset] = useState(false);
      const [feedback, setFeedback] = useState(null); // { scope: 'top' | 'bottom', tone: 'ok' | 'err' | 'warn', text: string }

      // Segmented tab & Agent Activity History states (declared after `loading` to preserve hook ordering)
      const [activeTab, setActiveTab] = useState('settings'); // 'settings' | 'history'
      const [historyItems, setHistoryItems] = useState([]);
      const [historyTotal, setHistoryTotal] = useState(0);
      const [historyHasMore, setHistoryHasMore] = useState(false);
      const [historyStats, setHistoryStats] = useState(EMPTY_HISTORY_STATS);
      const [historyCategory, setHistoryCategory] = useState('all');
      const [historyQuery, setHistoryQuery] = useState('');
      const [historyLoading, setHistoryLoading] = useState(false);
      const [historyError, setHistoryError] = useState('');
      const [historyFeedback, setHistoryFeedback] = useState(null); // { tone: 'ok' | 'err', text: string }
      const [confirmingClearHistory, setConfirmingClearHistory] = useState(false);
      const [clearingHistory, setClearingHistory] = useState(false);
      const [pluginVersion, setPluginVersion] = useState('');
      const [releaseNote, setReleaseNote] = useState(null);
      const [whatsNewModal, setWhatsNewModal] = useState(null);
      const [updateCheck, setUpdateCheck] = useState(null);
      const [checkingUpdate, setCheckingUpdate] = useState(false);
      const [updateError, setUpdateError] = useState('');
      const [confirmingUpdate, setConfirmingUpdate] = useState(false);
      const [updatingTo, setUpdatingTo] = useState('');
      const [updatedVersion, setUpdatedVersion] = useState('');
      const [copiedGitSpec, setCopiedGitSpec] = useState(false);
      const [backupDir, setBackupDir] = useState('');
      const [defaultBackupDirPath, setDefaultBackupDirPath] = useState('');
      const [backupRange, setBackupRange] = useState('all');
      const [backupSchedule, setBackupSchedule] = useState('off');
      const [backupTime, setBackupTime] = useState('02:00');
      const [backupDayOfWeek, setBackupDayOfWeek] = useState(0);
      const [backupSupported, setBackupSupported] = useState(false);
      const [backupStatus, setBackupStatus] = useState(null);
      const [startingBackup, setStartingBackup] = useState(false);
      const [stoppingBackup, setStoppingBackup] = useState(false);
      const [backupFeedback, setBackupFeedback] = useState(null);
      const [savedBackupPreconditionsSnapshot, setSavedBackupPreconditionsSnapshot] = useState('');
      const [backupHistoryItems, setBackupHistoryItems] = useState([]);
      const [backupHistoryTotal, setBackupHistoryTotal] = useState(0);
      const [backupHistoryHasMore, setBackupHistoryHasMore] = useState(false);
      const [backupHistoryStats, setBackupHistoryStats] = useState(EMPTY_BACKUP_HISTORY_STATS);
      const [backupHistoryFilter, setBackupHistoryFilter] = useState('all');
      const [backupHistoryQuery, setBackupHistoryQuery] = useState('');
      const [backupHistoryLoading, setBackupHistoryLoading] = useState(false);
      const [backupHistoryError, setBackupHistoryError] = useState('');
      const [backupHistoryFeedback, setBackupHistoryFeedback] = useState(null);
      const [confirmingClearBackupHistory, setConfirmingClearBackupHistory] = useState(false);
      const [clearingBackupHistory, setClearingBackupHistory] = useState(false);
      const [localIndexEnabled, setLocalIndexEnabled] = useState(false);
      const [localIndexStatus, setLocalIndexStatus] = useState(null);
      const [togglingLocalIndex, setTogglingLocalIndex] = useState(false);
      const [syncingLocalIndex, setSyncingLocalIndex] = useState(false);
      const [localIndexFeedback, setLocalIndexFeedback] = useState(null);
      const [accountSource, setAccountSource] = useState('ews');
      const [localEmail, setLocalEmail] = useState('');
      const [ewsEmail, setEwsEmail] = useState('');
      const [savedUsername, setSavedUsername] = useState('');
      const [savedSource, setSavedSource] = useState('ews');
      const [savedAccountKey, setSavedAccountKey] = useState('');
      const [savedAccessPolicies, setSavedAccessPolicies] = useState({});
      const [probedGrant, setProbedGrant] = useState(null);
      const [passwordChecked, setPasswordChecked] = useState(true);
      const [hostPlatform, setHostPlatform] = useState('darwin');
      const [outlookLocalSupported, setOutlookLocalSupported] = useState(true);
      const updatePollTimerRef = useRef(null);
      const statusReqSeqRef = useRef(0);
      const probeReqSeqRef = useRef(0);
      const passwordSyncReqSeqRef = useRef(0);
      const accountSourceRef = useRef(accountSource);
      accountSourceRef.current = accountSource;
      const modeRef = useRef(mode);
      modeRef.current = mode;
      const modeFoldersRef = useRef(modeFolders);
      modeFoldersRef.current = modeFolders;
      const savedSourceRef = useRef(savedSource);
      savedSourceRef.current = savedSource;
      const savedAccountKeyRef = useRef(savedAccountKey);
      savedAccountKeyRef.current = savedAccountKey;
      const savedAccessPoliciesRef = useRef(savedAccessPolicies);
      savedAccessPoliciesRef.current = savedAccessPolicies;
      const policyDraftsRef = useRef({});
      const accountContextKey = buildAccountContextKey({
        accountSource,
        serverUrl,
        domain,
        username,
        email: ewsEmail,
        localEmail,
      });
      const accountContextKeyRef = useRef(accountContextKey);
      accountContextKeyRef.current = accountContextKey;
      const historyReqSeqRef = useRef(0);
      const historyDebounceRef = useRef(null);
      const historyCategoryRef = useRef(historyCategory);
      historyCategoryRef.current = historyCategory;
      const historyQueryRef = useRef(historyQuery);
      historyQueryRef.current = historyQuery;
      const backupHistoryReqSeqRef = useRef(0);
      const backupHistoryDebounceRef = useRef(null);
      const backupHistoryFilterRef = useRef(backupHistoryFilter);
      backupHistoryFilterRef.current = backupHistoryFilter;
      const backupHistoryQueryRef = useRef(backupHistoryQuery);
      backupHistoryQueryRef.current = backupHistoryQuery;

      const cancelHistoryDebounce = useCallback(() => {
        if (historyDebounceRef.current) {
          clearTimeout(historyDebounceRef.current);
          historyDebounceRef.current = null;
        }
      }, []);

      const cancelBackupHistoryDebounce = useCallback(() => {
        if (backupHistoryDebounceRef.current) {
          clearTimeout(backupHistoryDebounceRef.current);
          backupHistoryDebounceRef.current = null;
        }
      }, []);

      const selectedFolders = modeFolders[mode] || [];
      const setSelectedFoldersForMode = useCallback((targetMode, updater) => {
        setModeFolders((prev) => {
          const currentList = prev[targetMode] || [];
          const nextList = typeof updater === 'function' ? updater(currentList) : updater;
          const nextMap = { ...prev, [targetMode]: nextList };
          modeFoldersRef.current = nextMap;
          const key = accountContextKeyRef.current;
          if (key && Object.hasOwn(savedAccessPoliciesRef.current, key)) {
            const rem = savedAccessPoliciesRef.current[key];
            const remIsDenyAll = rem.mode === 'whitelist' && (!Array.isArray(rem.folders) || rem.folders.length === 0);
            if (!remIsDenyAll) {
              policyDraftsRef.current[key] = {
                mode: modeRef.current,
                whitelist: (nextMap.whitelist || []).slice(),
                blacklist: (nextMap.blacklist || []).slice(),
              };
            }
          }
          return nextMap;
        });
      }, []);

      const buildAclOnlyFolders = useCallback((foldersMap) => {
        const src = foldersMap || modeFoldersRef.current || { whitelist: [], blacklist: [] };
        const paths = new Set([...(src.whitelist || []), ...(src.blacklist || [])]);
        return Array.from(paths).map((p) => {
          const segs = p.split('/');
          return { path: p, name: segs[segs.length - 1] || p };
        });
      }, []);

      const switchToAccountContext = useCallback((nextFields) => {
        const nextSource = normalizeMailSource(nextFields.accountSource);
        const nextKey = buildAccountContextKey(nextFields);
        const prevKey = accountContextKeyRef.current;

        accountSourceRef.current = nextSource;
        accountContextKeyRef.current = nextKey;

        probeReqSeqRef.current += 1;
        setProbing(false);
        setProbedPaths(null);
        setProbedGrant(null);
        setFeedback((prev) => (prev && prev.scope === 'top' ? null : prev));

        const isFreshInitialEws =
          nextSource === 'ews' &&
          savedSourceRef.current === 'ews' &&
          !savedAccountKeyRef.current &&
          Object.keys(savedAccessPoliciesRef.current).length === 0;

        if (isFreshInitialEws) {
          setKnownFolders(buildAclOnlyFolders(modeFoldersRef.current));
          return;
        }

        if (nextKey && nextKey === prevKey) {
          setKnownFolders(buildAclOnlyFolders(modeFoldersRef.current));
          return;
        }

        const draft = nextKey && Object.hasOwn(policyDraftsRef.current, nextKey)
          ? policyDraftsRef.current[nextKey]
          : null;
        const remembered = nextKey && Object.hasOwn(savedAccessPoliciesRef.current, nextKey)
          ? savedAccessPoliciesRef.current[nextKey]
          : null;

        if (draft) {
          const nextMode = draft.mode === 'whitelist' ? 'whitelist' : 'blacklist';
          const nextMap = {
            whitelist: Array.isArray(draft.whitelist) ? draft.whitelist.slice() : [],
            blacklist: Array.isArray(draft.blacklist) ? draft.blacklist.slice() : [],
          };
          modeRef.current = nextMode;
          modeFoldersRef.current = nextMap;
          setMode(nextMode);
          setModeFolders(nextMap);
          setKnownFolders(buildAclOnlyFolders(nextMap));
        } else if (remembered) {
          const nextMode = remembered.mode === 'whitelist' ? 'whitelist' : 'blacklist';
          const folders = Array.isArray(remembered.folders) ? remembered.folders.slice() : [];
          const nextMap = {
            whitelist: nextMode === 'whitelist' ? folders : [],
            blacklist: nextMode === 'blacklist' ? folders : [],
          };
          modeRef.current = nextMode;
          modeFoldersRef.current = nextMap;
          setMode(nextMode);
          setModeFolders(nextMap);
          setKnownFolders(
            folders.map((p) => {
              const segs = p.split('/');
              return { path: p, name: segs[segs.length - 1] || p };
            }),
          );
        } else {
          const emptyMap = { whitelist: [], blacklist: [] };
          modeRef.current = 'whitelist';
          modeFoldersRef.current = emptyMap;
          setMode('whitelist');
          setModeFolders(emptyMap);
          setKnownFolders([]);
        }
      }, [buildAclOnlyFolders]);

      const syncEwsPasswordStatus = useCallback(async () => {
        const reqSeq = ++passwordSyncReqSeqRef.current;
        try {
          const resp = await fetch('dsh-exchange/api/status?source=ews', { method: 'GET', cache: 'no-store' });
          const data = await readJsonSafely(resp);
          if (
            !mountedRef.current ||
            reqSeq !== passwordSyncReqSeqRef.current ||
            accountSourceRef.current !== 'ews'
          ) {
            return;
          }
          if (!resp.ok || !data.ok) return;
          const nextPassSet = Boolean(data.passwordSet);
          const nextPassSource = data.passwordSource || 'none';
          setPasswordSet(nextPassSet);
          setPasswordSource(nextPassSource);
          setPasswordChecked(true);
          setEditingPassword(!nextPassSet && nextPassSource !== 'env');
        } catch {
          // Keep current state cleanly if background sync fails.
        }
      }, []);

      const loadStatus = useCallback(async () => {
        const reqSeq = ++statusReqSeqRef.current;
        probeReqSeqRef.current += 1;
        passwordSyncReqSeqRef.current += 1;
        setProbing(false);
        setLoading(true);
        setLoadFailed(false);
        setLoadErrorMsg('');
        try {
          const resp = await fetch('dsh-exchange/api/status', { method: 'GET' });
          const data = await readJsonSafely(resp);
          if (!mountedRef.current || reqSeq !== statusReqSeqRef.current) return;
          if (!resp.ok || !data.ok) {
            throw new Error(formatApiError(data, resp.status, tRef.current));
          }
          const nextAccountSource = normalizeMailSource(data.account?.source);
          const nextUrl = data.account?.serverUrl || '';
          const nextDomain = data.account?.domain || '';
          const nextEwsEmail = data.account?.email || '';
          const nextUser = data.account?.username || nextEwsEmail || '';
          const nextLocalEmail = typeof data.account?.localEmail === 'string' ? data.account.localEmail : '';
          const nextPassChecked = data.passwordChecked !== false;
          const nextPassSet = nextPassChecked ? Boolean(data.passwordSet) : false;
          const nextPassSource = nextPassChecked ? (data.passwordSource || 'none') : 'none';
          const nextPlatform = typeof data.platform === 'string' && data.platform ? data.platform : 'darwin';
          const nextOutlookSupported = typeof data.outlookLocalSupported === 'boolean'
            ? data.outlookLocalSupported
            : true;
          const nextMode = data.access?.mode === 'whitelist' ? 'whitelist' : 'blacklist';
          const savedFolders = Array.isArray(data.access?.folders) ? data.access.folders : [];
          const nextKey = buildAccountContextKey({
            accountSource: nextAccountSource,
            serverUrl: nextUrl,
            domain: nextDomain,
            username: nextUser,
            email: nextEwsEmail,
            localEmail: nextLocalEmail,
          });
          const nextPolicies = normalizeClientAccessPolicies(
            data.accessPolicies,
            nextKey,
            { mode: nextMode, folders: savedFolders },
          );

          accountSourceRef.current = nextAccountSource;
          accountContextKeyRef.current = nextKey;
          savedSourceRef.current = nextAccountSource;
          savedAccountKeyRef.current = nextKey;
          savedAccessPoliciesRef.current = nextPolicies;
          policyDraftsRef.current = {};
          setAccountSource(nextAccountSource);
          setSavedSource(nextAccountSource);
          setSavedAccountKey(nextKey);
          setSavedAccessPolicies(nextPolicies);
          setProbedGrant(null);
          setServerUrl(nextUrl);
          setDomain(nextDomain);
          setEwsEmail(nextEwsEmail);
          setUsername(nextUser);
          setSavedUsername(nextUser);
          setLocalEmail(nextLocalEmail);
          setHostPlatform(nextPlatform);
          setOutlookLocalSupported(nextOutlookSupported);
          setPasswordChecked(nextPassChecked);
          setPasswordSet(nextPassSet);
          setPasswordSource(nextPassSource);
          // Auto-expand password input on first-time setup when not set via env or store (UX I3)
          setEditingPassword(nextPassChecked && !nextPassSet && nextPassSource !== 'env');
          setPasswordInput('');
          setShowPassword(false);
          modeRef.current = nextMode;
          setMode(nextMode);
          const nextModeFolders = {
            whitelist: nextMode === 'whitelist' ? savedFolders : [],
            blacklist: nextMode === 'blacklist' ? savedFolders : [],
          };
          modeFoldersRef.current = nextModeFolders;
          setModeFolders(nextModeFolders);
          setProbedPaths(null);
          setKnownFolders(
            savedFolders.map((p) => {
              const segs = p.split('/');
              return { path: p, name: segs[segs.length - 1] || p };
            }),
          );
          setEmergencyLock(Boolean(data.access?.emergencyLock));
          if (activeSidebarController) {
            activeSidebarController.syncFromServer(data);
            setShowSidebarEntry(activeSidebarController.getSnapshot());
          } else if (typeof data.ui?.showSidebarEntry === 'boolean') {
            setShowSidebarEntry(data.ui.showSidebarEntry);
            writeStoredSidebarVisibility(data.ui.showSidebarEntry);
          }
          setLimits(data.limits || null);
          const hasBackupPayload = Boolean(data.backup || data.defaultBackupDir);
          const nextDefaultBackupDir = typeof data.defaultBackupDir === 'string' ? data.defaultBackupDir : '';
          const nextBackupDir = typeof data.backup?.dir === 'string' && data.backup.dir
            ? data.backup.dir
            : nextDefaultBackupDir;
          const nextBackupRange = data.backup?.range === '90d' || data.backup?.range === '365d'
            ? data.backup.range
            : 'all';
          const nextBackupSchedule = ['off', 'every_6h', 'daily', 'weekly'].includes(data.backup?.schedule)
            ? data.backup.schedule
            : 'off';
          const nextBackupTime = typeof data.backup?.time === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(data.backup.time.trim())
            ? data.backup.time.trim()
            : '02:00';
          const rawDow = data.backup?.dayOfWeek;
          const nextBackupDayOfWeek = Number.isInteger(Number(rawDow)) && Number(rawDow) >= 0 && Number(rawDow) <= 6
            ? Number(rawDow)
            : 0;

          setDefaultBackupDirPath(nextDefaultBackupDir);
          setBackupDir(nextBackupDir);
          setBackupRange(nextBackupRange);
          setBackupSchedule(nextBackupSchedule);
          setBackupTime(nextBackupTime);
          setBackupDayOfWeek(nextBackupDayOfWeek);
          setBackupSupported(hasBackupPayload);
          setBackupStatus(data.backupStatus && typeof data.backupStatus === 'object'
            ? extractBackupSnapshot(data.backupStatus)
            : null);
          if (Number.isFinite(Number(data.backupHistoryCount)) && Number(data.backupHistoryCount) >= 0) {
            const count = Math.trunc(Number(data.backupHistoryCount));
            setBackupHistoryStats((prev) => ({ ...prev, totalRuns: count }));
          }
          const nextLocalIndex = data.localIndex && typeof data.localIndex === 'object' ? data.localIndex : null;
          setLocalIndexEnabled(Boolean(nextLocalIndex?.enabled));
          setLocalIndexStatus(nextLocalIndex);
          setSavedBackupPreconditionsSnapshot(
            makeBackupPreconditionsSnapshot({
              accountSource: nextAccountSource,
              serverUrl: nextUrl,
              domain: nextDomain,
              username: nextUser,
              localEmail: nextLocalEmail,
              mode: nextMode,
              folders: savedFolders,
              backupDir: nextBackupDir,
              backupRange: nextBackupRange,
            }),
          );
          if (typeof data.pluginVersion === 'string' && data.pluginVersion.trim()) {
            const ver = data.pluginVersion.trim();
            setPluginVersion(ver);
            setReleaseNote(data.releaseNote || null);
            const modalState = resolveReleaseModalState({
              pluginVersion: ver,
              serverLastSeen: data.ui?.lastSeenVersion,
              storedLastSeen: readStoredLastSeenVersion(),
            });
            if (modalState.shouldShow && !activeBootReleaseModalDispose) {
              setWhatsNewModal({
                version: ver,
                previousVersion: modalState.previousVersion,
                hasAccount: Boolean(nextUrl || nextUser || nextLocalEmail),
                releaseNote: data.releaseNote || null,
              });
            }
          }
          setSavedSnapshot(
            makeFormSnapshot({
              accountSource: nextAccountSource,
              serverUrl: nextUrl,
              domain: nextDomain,
              username: nextUser,
              localEmail: nextLocalEmail,
              mode: nextMode,
              folders: savedFolders,
              backupDir: nextBackupDir,
              backupRange: nextBackupRange,
              backupSchedule: nextBackupSchedule,
              backupTime: nextBackupTime,
              backupDayOfWeek: nextBackupDayOfWeek,
            }),
          );
        } catch (err) {
          if (!mountedRef.current || reqSeq !== statusReqSeqRef.current) return;
          setLoadFailed(true);
          setLoadErrorMsg(tRef.current('loadError', { msg: err?.message || String(err) }));
        } finally {
          if (mountedRef.current && reqSeq === statusReqSeqRef.current) {
            setLoading(false);
          }
        }
      }, []);

      const loadHistory = useCallback(async ({
        category = historyCategory,
        q = historyQuery,
        offset = 0,
        append = false,
        silent = false,
      } = {}) => {
        const reqSeq = ++historyReqSeqRef.current;
        if (!silent) {
          setHistoryLoading(true);
          setHistoryError('');
        }
        try {
          const params = new URLSearchParams();
          params.set('limit', String(HISTORY_PAGE_SIZE));
          params.set('offset', String(offset));
          if (category && category !== 'all') params.set('category', category);
          if (q && q.trim()) params.set('q', q.trim());
          const resp = await fetch(`dsh-exchange/api/history?${params.toString()}`, { method: 'GET' });
          const data = await readJsonSafely(resp);
          if (!mountedRef.current || reqSeq !== historyReqSeqRef.current) return;
          if (resp.status === 404) {
            if (!silent) setHistoryError(tRef.current('historyUnavailable'));
            return;
          }
          if (!resp.ok || !data.ok) {
            if (!silent) setHistoryError(formatApiError(data, resp.status, tRef.current));
            return;
          }
          const incoming = Array.isArray(data.items) ? data.items : [];
          setHistoryItems((prev) => {
            if (!append) return incoming;
            const seen = new Set(prev.map((x) => x.id).filter(Boolean));
            const uniqueNew = incoming.filter((x) => !x.id || !seen.has(x.id));
            return prev.concat(uniqueNew);
          });
          setHistoryTotal(Number.isFinite(Number(data.total)) ? Number(data.total) : incoming.length);
          setHistoryHasMore(Boolean(data.hasMore));
          if (data.stats && typeof data.stats === 'object') {
            setHistoryStats({ ...EMPTY_HISTORY_STATS, ...data.stats });
          }
        } catch (err) {
          if (!mountedRef.current || reqSeq !== historyReqSeqRef.current) return;
          if (!silent) setHistoryError(err?.message || String(err));
        } finally {
          if (mountedRef.current && reqSeq === historyReqSeqRef.current) {
            setHistoryLoading(false);
          }
        }
      }, [historyCategory, historyQuery]);

      useEffect(() => {
        if (activeTab !== 'history') return undefined;
        const timer = setInterval(() => {
          if (!mountedRef.current) return;
          void loadHistory({
            category: historyCategoryRef.current,
            q: historyQueryRef.current,
            offset: 0,
            append: false,
            silent: true,
          });
        }, 3000);
        if (timer && typeof timer.unref === 'function') timer.unref();
        return () => clearInterval(timer);
      }, [activeTab, loadHistory]);

      const loadBackupHistory = useCallback(async ({
        filter = backupHistoryFilter,
        q = backupHistoryQuery,
        offset = 0,
        append = false,
        silent = false,
      } = {}) => {
        const reqSeq = ++backupHistoryReqSeqRef.current;
        if (!silent) {
          setBackupHistoryLoading(true);
          setBackupHistoryError('');
        }
        try {
          const params = new URLSearchParams();
          params.set('limit', String(HISTORY_PAGE_SIZE));
          params.set('offset', String(offset));
          if (filter && filter !== 'all') params.set('filter', filter);
          if (q && q.trim()) params.set('q', q.trim());
          const resp = await fetch(`dsh-exchange/api/backup/history?${params.toString()}`, { method: 'GET', cache: 'no-store' });
          const data = await readJsonSafely(resp);
          if (!mountedRef.current || reqSeq !== backupHistoryReqSeqRef.current) return;
          if (resp.status === 404) {
            if (!silent) setBackupHistoryError(tRef.current('backupHistoryUnavailable'));
            return;
          }
          if (!resp.ok || !data.ok) {
            if (!silent) setBackupHistoryError(formatApiError(data, resp.status, tRef.current));
            return;
          }
          const incoming = Array.isArray(data.items) ? data.items : [];
          setBackupHistoryItems((prev) => {
            if (!append) return incoming;
            const seen = new Set(prev.map((x) => x.id).filter(Boolean));
            const uniqueNew = incoming.filter((x) => !x.id || !seen.has(x.id));
            return prev.concat(uniqueNew);
          });
          setBackupHistoryTotal(Number.isFinite(Number(data.total)) ? Number(data.total) : incoming.length);
          setBackupHistoryHasMore(Boolean(data.hasMore));
          if (data.stats && typeof data.stats === 'object') {
            setBackupHistoryStats({ ...EMPTY_BACKUP_HISTORY_STATS, ...data.stats });
          }
        } catch (err) {
          if (!mountedRef.current || reqSeq !== backupHistoryReqSeqRef.current) return;
          if (!silent) setBackupHistoryError(err?.message || String(err));
        } finally {
          if (mountedRef.current && reqSeq === backupHistoryReqSeqRef.current) {
            setBackupHistoryLoading(false);
          }
        }
      }, [backupHistoryFilter, backupHistoryQuery]);

      const handleCheckUpdate = useCallback(async ({ silent = false } = {}) => {
        if (checkingUpdate) return;
        setCheckingUpdate(true);
        if (!silent) {
          setUpdateError('');
          setCopiedGitSpec(false);
        }
        try {
          const resp = await fetch('dsh-exchange/api/update/check', { method: 'GET', cache: 'no-store' });
          const data = await readJsonSafely(resp);
          if (!mountedRef.current) return;
          if (resp.status === 404) return;
          if (!resp.ok || !data.ok) {
            if (!silent) {
              setUpdateError(tRef.current('updateCheckFailed', { msg: formatApiError(data, resp.status, tRef.current) }));
            }
            return;
          }
          if (typeof data.currentVersion === 'string' && data.currentVersion.trim()) {
            setPluginVersion(data.currentVersion.trim());
          }
          setUpdateCheck(data);
          setUpdateError('');
        } catch (err) {
          if (mountedRef.current && !silent) {
            setUpdateError(tRef.current('updateCheckFailed', { msg: err?.message || String(err) }));
          }
        } finally {
          if (mountedRef.current) setCheckingUpdate(false);
        }
      }, [checkingUpdate]);

      const handleCopyGitSpec = async () => {
        const spec = updateCheck?.targetSpec;
        if (!spec) return;
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(spec);
            if (mountedRef.current) setCopiedGitSpec(true);
          }
        } catch {
          // Clipboard may be unavailable in restricted contexts; the spec stays visible inline.
        }
      };

      const handleApplyUpdateConfirmed = async () => {
        if (updatingTo || !updateCheck?.latestVersion) return;
        const targetVer = updateCheck.latestVersion;
        const prevVer = pluginVersion || updateCheck.currentVersion || '';
        setConfirmingUpdate(false);
        setUpdateError('');
        setUpdatedVersion('');
        setUpdatingTo(targetVer);
        try {
          const resp = await fetch('dsh-exchange/api/update/apply', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = await readJsonSafely(resp);
          if (!mountedRef.current) return;
          if (!resp.ok || !data.ok) {
            setUpdatingTo('');
            setUpdateError(tRef.current('updateApplyFailed', { msg: formatApiError(data, resp.status, tRef.current) }));
            return;
          }
          if (data.status === 'updated') {
            setPluginVersion(targetVer);
            setUpdatedVersion(targetVer);
            setUpdatingTo('');
            setUpdateCheck((prev) => (prev ? { ...prev, currentVersion: targetVer, updateAvailable: false, canOneClickUpdate: false } : prev));
            return;
          }
          let attempts = 0;
          const poll = async () => {
            if (!mountedRef.current) return;
            attempts += 1;
            try {
              const sResp = await fetch('dsh-exchange/api/status', { method: 'GET', cache: 'no-store' });
              const sData = await readJsonSafely(sResp);
              if (sResp.ok && sData.ok && typeof sData.pluginVersion === 'string' && sData.pluginVersion !== prevVer) {
                if (!mountedRef.current) return;
                const liveVer = sData.pluginVersion.trim();
                setPluginVersion(liveVer);
                setReleaseNote(sData.releaseNote || null);
                setUpdatedVersion(liveVer);
                setUpdatingTo('');
                setUpdateCheck((prev) => (prev ? { ...prev, currentVersion: liveVer, updateAvailable: false, canOneClickUpdate: false } : prev));
                if (!activeBootReleaseModalDispose) {
                  setWhatsNewModal({
                    version: liveVer,
                    previousVersion: prevVer,
                    hasAccount: true,
                    releaseNote: sData.releaseNote || null,
                  });
                }
                return;
              }
            } catch {
              // Expected transiently while DSH HMR swaps bundles.
            }
            if (attempts >= 60) {
              if (mountedRef.current) {
                setUpdatingTo('');
                setUpdateError(tRef.current('updateTimeoutHint'));
              }
              return;
            }
            updatePollTimerRef.current = setTimeout(() => { void poll(); }, 1500);
          };
          updatePollTimerRef.current = setTimeout(() => { void poll(); }, 1500);
        } catch (err) {
          if (mountedRef.current) {
            setUpdatingTo('');
            setUpdateError(tRef.current('updateApplyFailed', { msg: err?.message || String(err) }));
          }
        }
      };

      useEffect(() => {
        void loadStatus().then(() => {
          if (mountedRef.current) void handleCheckUpdate({ silent: true });
        });
        void loadHistory({ category: 'all', q: '', offset: 0, append: false, silent: true });
      }, [loadStatus]);

      useEffect(() => {
        return () => {
          cancelHistoryDebounce();
          cancelBackupHistoryDebounce();
          if (updatePollTimerRef.current) {
            clearTimeout(updatePollTimerRef.current);
            updatePollTimerRef.current = null;
          }
        };
      }, [cancelHistoryDebounce, cancelBackupHistoryDebounce]);

      const handleSelectTab = async (nextTab) => {
        cancelHistoryDebounce();
        cancelBackupHistoryDebounce();
        setActiveTab(nextTab);
        setHistoryFeedback(null);
        setConfirmingClearHistory(false);
        setBackupHistoryFeedback(null);
        setConfirmingClearBackupHistory(false);
        if (nextTab === 'history') {
          await loadHistory({
            category: historyCategoryRef.current,
            q: historyQueryRef.current,
            offset: 0,
            append: false,
            silent: false,
          });
        } else if (nextTab === 'backup-history') {
          await loadBackupHistory({
            filter: backupHistoryFilterRef.current,
            q: backupHistoryQueryRef.current,
            offset: 0,
            append: false,
            silent: false,
          });
        }
      };

      const handleSelectBackupHistoryFilter = async (nextFilter) => {
        cancelBackupHistoryDebounce();
        backupHistoryFilterRef.current = nextFilter;
        setBackupHistoryFilter(nextFilter);
        setBackupHistoryFeedback(null);
        await loadBackupHistory({
          filter: nextFilter,
          q: backupHistoryQueryRef.current,
          offset: 0,
          append: false,
          silent: false,
        });
      };

      const handleBackupHistoryQueryChange = (nextQ) => {
        backupHistoryQueryRef.current = nextQ;
        setBackupHistoryQuery(nextQ);
        cancelBackupHistoryDebounce();
        backupHistoryDebounceRef.current = setTimeout(() => {
          backupHistoryDebounceRef.current = null;
          void loadBackupHistory({
            filter: backupHistoryFilterRef.current,
            q: backupHistoryQueryRef.current,
            offset: 0,
            append: false,
            silent: false,
          });
        }, 200);
      };

      const handleClearBackupHistoryConfirmed = async () => {
        if (clearingBackupHistory) return;
        cancelBackupHistoryDebounce();
        backupHistoryReqSeqRef.current += 1;
        setClearingBackupHistory(true);
        setBackupHistoryLoading(false);
        setBackupHistoryFeedback(null);
        try {
          const resp = await fetch('dsh-exchange/api/backup/history/clear', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = await readJsonSafely(resp);
          if (!mountedRef.current) return;
          if (!resp.ok || !data.ok) {
            setBackupHistoryFeedback({ tone: 'err', text: formatApiError(data, resp.status, t) });
            return;
          }
          setBackupHistoryItems([]);
          setBackupHistoryTotal(0);
          setBackupHistoryHasMore(false);
          setBackupHistoryStats(EMPTY_BACKUP_HISTORY_STATS);
          setConfirmingClearBackupHistory(false);
          setBackupHistoryFeedback({ tone: 'ok', text: t('backupHistoryClearedOk') });
        } catch (err) {
          if (mountedRef.current) {
            setBackupHistoryFeedback({ tone: 'err', text: err?.message || String(err) });
          }
        } finally {
          if (mountedRef.current) setClearingBackupHistory(false);
        }
      };

      const handleSelectHistoryCategory = async (nextCat) => {
        cancelHistoryDebounce();
        historyCategoryRef.current = nextCat;
        setHistoryCategory(nextCat);
        setHistoryFeedback(null);
        await loadHistory({
          category: nextCat,
          q: historyQueryRef.current,
          offset: 0,
          append: false,
          silent: false,
        });
      };

      const handleHistoryQueryChange = (nextQ) => {
        historyQueryRef.current = nextQ;
        setHistoryQuery(nextQ);
        cancelHistoryDebounce();
        historyDebounceRef.current = setTimeout(() => {
          historyDebounceRef.current = null;
          void loadHistory({
            category: historyCategoryRef.current,
            q: historyQueryRef.current,
            offset: 0,
            append: false,
            silent: false,
          });
        }, 220);
      };

      const handleClearHistoryConfirmed = async () => {
        if (clearingHistory) return;
        cancelHistoryDebounce();
        // Invalidate any in-flight GET /api/history so older items can never resurrect after clear.
        historyReqSeqRef.current += 1;
        setClearingHistory(true);
        setHistoryLoading(false);
        setHistoryFeedback(null);
        try {
          const resp = await fetch('dsh-exchange/api/history/clear', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = await readJsonSafely(resp);
          if (!mountedRef.current) return;
          if (!resp.ok || !data.ok) {
            setHistoryFeedback({ tone: 'err', text: formatApiError(data, resp.status, t) });
            return;
          }
          setHistoryItems([]);
          setHistoryTotal(0);
          setHistoryHasMore(false);
          setHistoryStats(EMPTY_HISTORY_STATS);
          setConfirmingClearHistory(false);
          setHistoryFeedback({ tone: 'ok', text: t('historyClearedOk') });
        } catch (err) {
          if (mountedRef.current) {
            setHistoryFeedback({ tone: 'err', text: err?.message || String(err) });
          }
        } finally {
          if (mountedRef.current) setClearingHistory(false);
        }
      };

      const isBackupRunning = Boolean(backupStatus && backupStatus.running);

      useEffect(() => {
        if (!isBackupRunning) return undefined;
        let cancelled = false;
        let pollingInFlight = false;
        let timerId = null;
        const pollBackupStatus = async () => {
          if (cancelled || pollingInFlight || !mountedRef.current || typeof fetch !== 'function') return;
          pollingInFlight = true;
          try {
            const resp = await fetch('dsh-exchange/api/backup/status', { method: 'GET', cache: 'no-store' });
            const data = await readJsonSafely(resp);
            if (cancelled || !mountedRef.current) return;
            if (resp.ok && data && data.ok) {
              const snap = extractBackupSnapshot(data);
              setBackupStatus(snap);
              if (!snap.running) {
                void loadBackupHistory({
                  filter: backupHistoryFilterRef.current,
                  q: backupHistoryQueryRef.current,
                  offset: 0,
                  append: false,
                  silent: true,
                });
              }
            }
          } catch {
            // Keep polling on transient read failures.
          } finally {
            pollingInFlight = false;
          }
        };
        if (typeof setInterval === 'function') {
          timerId = setInterval(() => pollBackupStatus(), 2000);
          return () => {
            cancelled = true;
            if (timerId !== null && typeof clearInterval === 'function') {
              clearInterval(timerId);
            }
          };
        }
        const scheduleNext = () => {
          if (cancelled || !mountedRef.current) return;
          timerId = setTimeout(async () => {
            await pollBackupStatus();
            scheduleNext();
          }, 2000);
        };
        scheduleNext();
        return () => {
          cancelled = true;
          if (timerId !== null) clearTimeout(timerId);
        };
      }, [isBackupRunning]);

      const isLocalIndexRunning = Boolean(localIndexStatus && localIndexStatus.running);

      useEffect(() => {
        if (!isLocalIndexRunning) return undefined;
        let cancelled = false;
        let pollingInFlight = false;
        let timerId = null;
        const pollLocalIndexStatus = async () => {
          if (cancelled || pollingInFlight || !mountedRef.current || typeof fetch !== 'function') return;
          pollingInFlight = true;
          try {
            const resp = await fetch('dsh-exchange/api/index/status', { method: 'GET', cache: 'no-store' });
            const data = await readJsonSafely(resp);
            if (cancelled || !mountedRef.current) return;
            if (resp.ok && data && data.ok) {
              setLocalIndexEnabled(Boolean(data.enabled));
              setLocalIndexStatus(data);
            }
          } catch {
            // Keep polling on transient read failures.
          } finally {
            pollingInFlight = false;
          }
        };
        if (typeof setInterval === 'function') {
          timerId = setInterval(() => pollLocalIndexStatus(), 2000);
          return () => {
            cancelled = true;
            if (timerId !== null && typeof clearInterval === 'function') {
              clearInterval(timerId);
            }
          };
        }
        const scheduleNext = () => {
          if (cancelled || !mountedRef.current) return;
          timerId = setTimeout(async () => {
            await pollLocalIndexStatus();
            scheduleNext();
          }, 2000);
        };
        scheduleNext();
        return () => {
          cancelled = true;
          if (timerId !== null) clearTimeout(timerId);
        };
      }, [isLocalIndexRunning]);

      useEffect(() => {
        if (!activeSidebarController) return undefined;
        setShowSidebarEntry(activeSidebarController.getSnapshot());
        return activeSidebarController.subscribe((next) => {
          setShowSidebarEntry(next);
        });
      }, []);

      const isLocalOutlook = accountSource === 'outlook-local';
      const isNewOutlook = accountSource === 'outlook-new';
      const isOutlookMode = isLocalOutlook || isNewOutlook;
      const urlErrorKey = useMemo(() => (isOutlookMode ? null : validateClientServerUrl(serverUrl)), [isOutlookMode, serverUrl]);
      const localEmailErrorKey = useMemo(() => (isOutlookMode ? validateClientLocalEmail(localEmail) : null), [isOutlookMode, localEmail]);
      const backupDirErrorKey = useMemo(() => {
        if (loading || loadFailed) return null;
        return validateClientBackupDir(backupDir, { requireNonEmpty: backupSupported });
      }, [backupDir, backupSupported, loading, loadFailed]);

      const allKnownPaths = useMemo(() => {
        const set = new Set();
        for (const f of knownFolders) set.add(f.path);
        for (const p of selectedFolders) set.add(p);
        return sortFolderPaths(set);
      }, [knownFolders, selectedFolders]);

      const visiblePaths = useMemo(() => {
        const q = folderFilter.trim().toLowerCase();
        if (!q) return allKnownPaths;
        return allKnownPaths.filter((p) => p.toLowerCase().includes(q));
      }, [allKnownPaths, folderFilter]);

      const selectedSet = useMemo(() => new Set(selectedFolders), [selectedFolders]);

      const currentSnapshot = useMemo(
        () =>
          makeFormSnapshot({
            accountSource,
            serverUrl,
            domain,
            username,
            localEmail,
            mode,
            folders: selectedFolders,
            backupDir,
            backupRange,
            backupSchedule,
            backupTime,
            backupDayOfWeek,
          }),
        [accountSource, serverUrl, domain, username, localEmail, mode, selectedFolders, backupDir, backupRange, backupSchedule, backupTime, backupDayOfWeek],
      );

      const currentBackupPreconditionsSnapshot = useMemo(
        () =>
          makeBackupPreconditionsSnapshot({
            accountSource,
            serverUrl,
            domain,
            username,
            localEmail,
            mode,
            folders: selectedFolders,
            backupDir,
            backupRange,
          }),
        [accountSource, serverUrl, domain, username, localEmail, mode, selectedFolders, backupDir, backupRange],
      );

      const hasPendingPasswordInput = !isOutlookMode && passwordInput.length > 0;
      const isDirty = !loading && !loadFailed && (currentSnapshot !== savedSnapshot || hasPendingPasswordInput);
      const controlsDisabled = loading || loadFailed;
      const hasUnsavedBackupPreconditions =
        !loading &&
        !loadFailed &&
        (currentBackupPreconditionsSnapshot !== savedBackupPreconditionsSnapshot || hasPendingPasswordInput);

      const saveDisabled = isOutlookMode
        ? (controlsDisabled || saving || !outlookLocalSupported || !localEmail.trim() || Boolean(localEmailErrorKey) || Boolean(backupDirErrorKey))
        : (controlsDisabled || saving || Boolean(urlErrorKey) || Boolean(backupDirErrorKey));

      const probeDisabled = isOutlookMode
        ? (controlsDisabled || probing || !outlookLocalSupported || !localEmail.trim() || Boolean(localEmailErrorKey))
        : (controlsDisabled || probing || !serverUrl.trim() || Boolean(urlErrorKey));

      const backupBlockedReasonKey = useMemo(() => {
        if (loading || loadFailed) return null;
        if (emergencyLock) return 'backupBlockedLock';
        if (isNewOutlook) return 'backupBlockedNewOutlook';
        if (isLocalOutlook) {
          if (!outlookLocalSupported) return 'backupBlockedUnsupportedPlatform';
          if (!localEmail.trim() || localEmailErrorKey) return 'backupBlockedLocalConfig';
        } else {
          if (!serverUrl.trim() || !passwordSet) return 'backupBlockedConfig';
          if (urlErrorKey) return urlErrorKey;
        }
        if (backupDirErrorKey) return backupDirErrorKey;
        if (hasUnsavedBackupPreconditions) return 'backupBlockedUnsaved';
        return null;
      }, [
        loading,
        loadFailed,
        emergencyLock,
        isNewOutlook,
        isLocalOutlook,
        outlookLocalSupported,
        localEmail,
        localEmailErrorKey,
        serverUrl,
        passwordSet,
        urlErrorKey,
        backupDirErrorKey,
        hasUnsavedBackupPreconditions,
      ]);

      const backupStartDisabled = controlsDisabled || startingBackup || Boolean(backupBlockedReasonKey);

      const policySummaryText = useMemo(() => {
        if (emergencyLock) return t('policySummaryLocked');
        let allowed = 0;
        let blocked = 0;
        for (const p of allKnownPaths) {
          if (computeRowAllowed(p, mode, selectedSet, false)) allowed += 1;
          else blocked += 1;
        }
        return mode === 'whitelist'
          ? t('policySummaryWhitelist', { allowed: String(allowed), blocked: String(blocked) })
          : t('policySummaryBlacklist', { blocked: String(blocked), allowed: String(allowed) });
      }, [emergencyLock, allKnownPaths, mode, selectedSet, t]);

      const rememberedPolicyForCurrent = accountContextKey && Object.hasOwn(savedAccessPolicies, accountContextKey)
        ? savedAccessPolicies[accountContextKey]
        : null;
      const isFreshInitialEwsMode =
        savedSource === 'ews' &&
        accountSource === 'ews' &&
        !savedAccountKey &&
        Object.keys(savedAccessPolicies).length === 0;
      const isIdentitySwitch = Boolean(
        (accountSource !== savedSource || accountContextKey !== savedAccountKey) &&
        !isFreshInitialEwsMode
      );
      const rememberedIsDenyAll = Boolean(
        rememberedPolicyForCurrent &&
        rememberedPolicyForCurrent.mode === 'whitelist' &&
        (!Array.isArray(rememberedPolicyForCurrent.folders) || rememberedPolicyForCurrent.folders.length === 0)
      );
      const currentAccountProbed = Boolean(probedGrant && accountContextKey && probedGrant.accountKey === accountContextKey);
      const requiresProbeBeforeBroadening = Boolean(
        isIdentitySwitch && (!rememberedPolicyForCurrent || rememberedIsDenyAll) && !currentAccountProbed
      );
      const isEmptyWhitelist = mode === 'whitelist' && selectedFolders.length === 0;
      const reauthNoticeKey = useMemo(() => {
        if (loading || loadFailed || emergencyLock) return null;
        if (requiresProbeBeforeBroadening) {
          if (isNewOutlook) return 'reauthNoticeUnprobedNew';
          return isLocalOutlook ? 'reauthNoticeUnprobedLocal' : 'reauthNoticeUnprobedEws';
        }
        if (isEmptyWhitelist) {
          if (currentAccountProbed) return 'reauthNoticeProbedEmpty';
          if (isIdentitySwitch || savedAccountKey) return 'reauthNoticeSavedEmpty';
        }
        return null;
      }, [
        loading,
        loadFailed,
        emergencyLock,
        requiresProbeBeforeBroadening,
        isNewOutlook,
        isLocalOutlook,
        isEmptyWhitelist,
        currentAccountProbed,
        isIdentitySwitch,
        savedAccountKey,
      ]);

      const handleModeChange = (nextMode) => {
        if (controlsDisabled) return;
        if (nextMode === 'blacklist' && requiresProbeBeforeBroadening) return;
        modeRef.current = nextMode;
        setMode(nextMode);
        const key = accountContextKeyRef.current;
        if (key && Object.hasOwn(savedAccessPoliciesRef.current, key)) {
          const rem = savedAccessPoliciesRef.current[key];
          const remIsDenyAll = rem.mode === 'whitelist' && (!Array.isArray(rem.folders) || rem.folders.length === 0);
          if (!remIsDenyAll) {
            policyDraftsRef.current[key] = {
              mode: nextMode,
              whitelist: (modeFoldersRef.current.whitelist || []).slice(),
              blacklist: (modeFoldersRef.current.blacklist || []).slice(),
            };
          }
        }
      };

      const handleToggleSidebarShortcut = async () => {
        if (controlsDisabled || togglingSidebar) return;
        const next = !showSidebarEntry;
        setTogglingSidebar(true);
        setFeedback(null);
        try {
          const resp = await fetch('dsh-exchange/api/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ui: { showSidebarEntry: next } }),
          });
          const data = await readJsonSafely(resp);
          if (!resp.ok || !data.ok) {
            if (mountedRef.current) {
              setFeedback({ scope: 'bottom', tone: 'err', text: formatApiError(data, resp.status, t) });
            }
            return;
          }
          if (activeSidebarController) {
            activeSidebarController.setVisible(next);
          } else {
            writeStoredSidebarVisibility(next);
          }
          if (mountedRef.current) {
            setShowSidebarEntry(next);
            setFeedback({
              scope: 'bottom',
              tone: 'ok',
              text: next ? t('sidebarShortcutShownOk') : t('sidebarShortcutHiddenOk'),
            });
          }
        } catch (err) {
          if (mountedRef.current) {
            setFeedback({ scope: 'bottom', tone: 'err', text: err?.message || String(err) });
          }
        } finally {
          if (mountedRef.current) {
            setTogglingSidebar(false);
          }
        }
      };

      const handleToggleEmergencyLock = async () => {
        if (controlsDisabled || togglingLock) return;
        const nextLock = !emergencyLock;
        setTogglingLock(true);
        setFeedback(null);
        try {
          const resp = await fetch('dsh-exchange/api/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ access: { emergencyLock: nextLock } }),
          });
          const data = await readJsonSafely(resp);
          if (!resp.ok || !data.ok) {
            setFeedback({ scope: 'lock', tone: 'err', text: formatApiError(data, resp.status, t) });
            return;
          }
          setEmergencyLock(nextLock);
          setFeedback({
            scope: 'lock',
            tone: nextLock ? 'warn' : 'ok',
            text: nextLock ? t('emergencyLockedOk') : t('emergencyUnlockedOk'),
          });
        } catch (err) {
          setFeedback({ scope: 'lock', tone: 'err', text: err?.message || String(err) });
        } finally {
          setTogglingLock(false);
        }
      };

      const handleToggleLocalIndex = async () => {
        if (controlsDisabled || togglingLocalIndex || accountSource !== 'ews') return;
        const nextEnabled = !localIndexEnabled;
        setTogglingLocalIndex(true);
        setLocalIndexFeedback(null);
        try {
          const resp = await fetch('dsh-exchange/api/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ localIndex: { enabled: nextEnabled } }),
          });
          const data = await readJsonSafely(resp);
          if (!resp.ok || !data.ok) {
            if (mountedRef.current) {
              setLocalIndexFeedback({
                tone: 'err',
                text: formatApiError(data, resp.status, t, { source: accountSource }),
              });
            }
            return;
          }
          const enabledNow = data.state?.localIndex?.enabled === true;
          if (mountedRef.current) {
            setLocalIndexEnabled(enabledNow);
            setLocalIndexFeedback({
              tone: 'ok',
              text: enabledNow ? t('localIndexToggleOnOk') : t('localIndexToggleOffOk'),
            });
            setLocalIndexStatus((prev) => ({
              ...(prev || {}),
              enabled: enabledNow,
              running: enabledNow ? true : false,
              phase: enabledNow ? 'syncing' : 'idle',
            }));
          }
        } catch (err) {
          if (mountedRef.current) {
            setLocalIndexFeedback({ tone: 'err', text: err?.message || String(err) });
          }
        } finally {
          if (mountedRef.current) setTogglingLocalIndex(false);
        }
      };

      const handleLocalIndexSync = async () => {
        if (controlsDisabled || syncingLocalIndex || accountSource !== 'ews') return;
        setSyncingLocalIndex(true);
        setLocalIndexFeedback(null);
        try {
          const resp = await fetch('dsh-exchange/api/index/sync', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = await readJsonSafely(resp);
          if (!resp.ok || !data.ok) {
            if (mountedRef.current) {
              setLocalIndexFeedback({
                tone: 'err',
                text: formatApiError(data, resp.status, t, { source: accountSource }),
              });
            }
            return;
          }
          if (mountedRef.current) {
            setLocalIndexStatus(data);
            setLocalIndexFeedback({ tone: 'ok', text: t('localIndexSyncStartedOk') });
          }
        } catch (err) {
          if (mountedRef.current) {
            setLocalIndexFeedback({ tone: 'err', text: err?.message || String(err) });
          }
        } finally {
          if (mountedRef.current) setSyncingLocalIndex(false);
        }
      };

      const handleSelectAccountSource = (nextSource) => {
        if (controlsDisabled || nextSource === accountSource) return;
        const normalized = normalizeMailSource(nextSource);
        passwordSyncReqSeqRef.current += 1;
        setBackupFeedback(null);

        let nextLocalEmailVal = localEmail;
        if (isOutlookModeSource(normalized)) {
          setPasswordInput('');
          setShowPassword(false);
          if (!localEmail.trim()) {
            const suggested = suggestInitialLocalEmail({ email: ewsEmail, username });
            if (suggested) {
              nextLocalEmailVal = suggested;
              setLocalEmail(suggested);
            }
          }
        }
        switchToAccountContext({
          accountSource: normalized,
          serverUrl,
          domain,
          username,
          email: ewsEmail,
          localEmail: nextLocalEmailVal,
        });
        setAccountSource(normalized);
        if (normalized === 'ews' && !passwordChecked) {
          void syncEwsPasswordStatus();
        }
      };

      const handleServerUrlChange = (nextVal) => {
        setServerUrl(nextVal);
        if (!isOutlookMode) {
          switchToAccountContext({
            accountSource,
            serverUrl: nextVal,
            domain,
            username,
            email: ewsEmail,
            localEmail,
          });
        }
      };

      const handleUsernameChange = (nextVal) => {
        setUsername(nextVal);
        if (!isOutlookMode) {
          const nextEmail = String(nextVal || '').trim().includes('@')
            ? String(nextVal || '').trim()
            : (String(nextVal || '').trim() === String(savedUsername || '').trim() ? ewsEmail : '');
          switchToAccountContext({
            accountSource,
            serverUrl,
            domain,
            username: nextVal,
            email: nextEmail,
            localEmail,
          });
        }
      };

      const handleDomainChange = (nextVal) => {
        setDomain(nextVal);
        if (!isOutlookMode) {
          switchToAccountContext({
            accountSource,
            serverUrl,
            domain: nextVal,
            username,
            email: ewsEmail,
            localEmail,
          });
        }
      };

      const handleLocalEmailChange = (nextVal) => {
        setLocalEmail(nextVal);
        if (isOutlookMode) {
          switchToAccountContext({
            accountSource,
            serverUrl,
            domain,
            username,
            email: ewsEmail,
            localEmail: nextVal,
          });
        }
      };

      const handleProbe = async () => {
        if (probeDisabled) return;
        const targetSource = accountSource;
        const reqSeq = ++probeReqSeqRef.current;
        const cleanUser = String(username || '').trim();
        const derivedProbeEmail = cleanUser.includes('@')
          ? cleanUser
          : (cleanUser && cleanUser === String(savedUsername || '').trim() ? ewsEmail : '');
        const reqContextKey = buildAccountContextKey({
          accountSource: targetSource,
          serverUrl,
          domain,
          username,
          email: targetSource === 'ews' ? derivedProbeEmail : '',
          localEmail,
        });
        accountContextKeyRef.current = reqContextKey;
        setFeedback(null);
        setProbing(true);

        const bodyPayload = isOutlookModeSource(targetSource)
          ? {
              source: targetSource,
              localEmail: localEmail.trim(),
            }
          : {
              source: 'ews',
              serverUrl,
              email: derivedProbeEmail,
              domain,
              username,
              ...(editingPassword && passwordInput ? { password: passwordInput } : {}),
            };

        try {
          const resp = await fetch('dsh-exchange/api/probe', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(bodyPayload),
          });
          const data = await readJsonSafely(resp);
          if (
            !mountedRef.current ||
            reqSeq !== probeReqSeqRef.current ||
            reqContextKey !== accountContextKeyRef.current
          ) {
            return;
          }
          if (!resp.ok || !data.ok) {
            setFeedback({
              scope: 'top',
              tone: 'err',
              text: formatApiError(data, resp.status, t, { source: targetSource }),
            });
            return;
          }
          const loaded = Array.isArray(data.folders) ? data.folders : [];
          const loadedSet = new Set(loaded.map((f) => f.path));
          setKnownFolders(loaded);
          setProbedPaths(loadedSet);
          setProbedGrant({
            accountKey: reqContextKey,
            token: typeof data.probeToken === 'string' ? data.probeToken : '',
            folders: loadedSet,
          });
          const baseMsg = targetSource === 'outlook-new'
            ? t('probeNewSuccess', { count: String(loaded.length) })
            : targetSource === 'outlook-local'
              ? t('probeLocalSuccess', { count: String(loaded.length) })
              : t('probeSuccess', { count: String(loaded.length) });
          setFeedback({
            scope: 'top',
            tone: 'ok',
            text: isDirty ? `${baseMsg} ${t('probeUnsavedHint')}` : baseMsg,
          });
        } catch (err) {
          if (
            !mountedRef.current ||
            reqSeq !== probeReqSeqRef.current ||
            reqContextKey !== accountContextKeyRef.current
          ) {
            return;
          }
          setFeedback({ scope: 'top', tone: 'err', text: err?.message || String(err) });
        } finally {
          if (mountedRef.current && reqSeq === probeReqSeqRef.current) {
            setProbing(false);
          }
        }
      };

      const handleClearStoredPassword = async () => {
        if (controlsDisabled || saving || isOutlookMode) return;
        setFeedback(null);
        setSaving(true);
        try {
          const resp = await fetch('dsh-exchange/api/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ clearPassword: true }),
          });
          const data = await readJsonSafely(resp);
          if (!resp.ok || !data.ok) {
            setFeedback({ scope: 'top', tone: 'err', text: formatApiError(data, resp.status, t) });
            return;
          }
          const nextSet = Boolean(data.passwordSet);
          const nextSource = data.passwordSource || 'none';
          setPasswordSet(nextSet);
          setPasswordSource(nextSource);
          setPasswordChecked(true);
          setEditingPassword(!nextSet && nextSource !== 'env');
          setPasswordInput('');
          setFeedback({ scope: 'top', tone: 'ok', text: t('passwordClearedOk') });
        } catch (err) {
          setFeedback({ scope: 'top', tone: 'err', text: err?.message || String(err) });
        } finally {
          setSaving(false);
        }
      };

      const handleSave = async (scope = 'bottom') => {
        if (saveDisabled) return;
        const targetSource = accountSource;
        const wasIdentitySwitch = isIdentitySwitch;
        setFeedback(null);
        setBackupFeedback(null);
        setConfirmingReset(false);
        setSaving(true);
        const cleanUser = String(username || '').trim();
        const derivedEmail = cleanUser.includes('@')
          ? cleanUser
          : (cleanUser && cleanUser === String(savedUsername || '').trim() ? ewsEmail : '');
        const reqAccountKey = buildAccountContextKey({
          accountSource: targetSource,
          serverUrl,
          domain,
          username,
          email: targetSource === 'ews' ? derivedEmail : '',
          localEmail: localEmail.trim(),
        });
        try {
          const accountPayload = isOutlookModeSource(targetSource)
            ? {
                source: targetSource,
                localEmail: localEmail.trim(),
              }
            : {
                source: 'ews',
                serverUrl,
                email: derivedEmail,
                domain,
                username,
              };
          const payload = {
            account: accountPayload,
            access: { mode, folders: selectedFolders, emergencyLock },
            ...(reqAccountKey ? { accessPolicyFor: reqAccountKey } : {}),
            ...(probedGrant && reqAccountKey && probedGrant.accountKey === reqAccountKey && probedGrant.token
              ? { probeToken: probedGrant.token }
              : {}),
            backup: {
              ...(backupDir.trim() ? { dir: backupDir.trim() } : {}),
              range: backupRange,
              schedule: backupSchedule,
              time: backupTime,
              dayOfWeek: backupDayOfWeek,
            },
          };
          if (targetSource === 'ews' && passwordSource !== 'env' && editingPassword && passwordInput) {
            payload.password = passwordInput;
          }
          const resp = await fetch('dsh-exchange/api/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const data = await readJsonSafely(resp);
          if (!resp.ok || !data.ok) {
            setFeedback({
              scope,
              tone: 'err',
              text: formatApiError(data, resp.status, t, { source: targetSource }),
            });
            return;
          }

          const savedAccount = data.state?.account;
          const savedSourceRaw = savedAccount?.source;
          const persistedSource =
            savedSourceRaw === 'outlook-local' || savedSourceRaw === 'outlook-new' || savedSourceRaw === 'ews'
              ? savedSourceRaw
              : normalizeMailSource(targetSource);
          const persistedUrl = typeof savedAccount?.serverUrl === 'string' ? savedAccount.serverUrl : serverUrl;
          const persistedDomain = typeof savedAccount?.domain === 'string' ? savedAccount.domain : domain;
          const persistedEwsEmail = typeof savedAccount?.email === 'string' ? savedAccount.email : ewsEmail;
          const persistedUser = typeof savedAccount?.username === 'string'
            ? (savedAccount.username || savedAccount.email || '')
            : username;
          const persistedLocalEmail = typeof savedAccount?.localEmail === 'string'
            ? savedAccount.localEmail
            : localEmail.trim();

          const savedAccess = data.state?.access;
          const persistedMode = savedAccess?.mode === 'whitelist'
            ? 'whitelist'
            : (savedAccess?.mode === 'blacklist' ? 'blacklist' : mode);
          const persistedFolders = Array.isArray(savedAccess?.folders)
            ? savedAccess.folders.map(normalizePath).filter(Boolean)
            : selectedFolders;
          const persistedLock = typeof savedAccess?.emergencyLock === 'boolean'
            ? savedAccess.emergencyLock
            : emergencyLock;

          const persistedKey = buildAccountContextKey({
            accountSource: persistedSource,
            serverUrl: persistedUrl,
            domain: persistedDomain,
            username: persistedUser,
            email: persistedEwsEmail,
            localEmail: persistedLocalEmail,
          });
          const persistedPolicies = normalizeClientAccessPolicies(
            data.state?.accessPolicies ?? savedAccessPoliciesRef.current,
            persistedKey,
            { mode: persistedMode, folders: persistedFolders },
          );

          accountSourceRef.current = persistedSource;
          accountContextKeyRef.current = persistedKey;
          savedSourceRef.current = persistedSource;
          savedAccountKeyRef.current = persistedKey;
          savedAccessPoliciesRef.current = persistedPolicies;
          policyDraftsRef.current = {};
          setAccountSource(persistedSource);
          setSavedSource(persistedSource);
          setSavedAccountKey(persistedKey);
          setSavedAccessPolicies(persistedPolicies);
          setProbedGrant(null);
          setServerUrl(persistedUrl);
          setDomain(persistedDomain);
          setEwsEmail(persistedEwsEmail);
          setUsername(persistedUser);
          setSavedUsername(persistedUser);
          setLocalEmail(persistedLocalEmail);

          modeRef.current = persistedMode;
          setMode(persistedMode);
          const nextPersistedModeFolders = {
            whitelist: persistedMode === 'whitelist' ? persistedFolders : [],
            blacklist: persistedMode === 'blacklist' ? persistedFolders : [],
          };
          modeFoldersRef.current = nextPersistedModeFolders;
          setModeFolders(nextPersistedModeFolders);
          setEmergencyLock(persistedLock);
          if (data.accessReset && !probedPaths) {
            setKnownFolders(
              persistedFolders.map((p) => {
                const segs = p.split('/');
                return { path: p, name: segs[segs.length - 1] || p };
              }),
            );
          }

          const savedBackup = data.state?.backup;
          const persistedBackupDir = typeof savedBackup?.dir === 'string' && savedBackup.dir
            ? savedBackup.dir
            : backupDir.trim();
          const persistedBackupRange = savedBackup?.range || backupRange;
          const persistedBackupSchedule = savedBackup?.schedule || backupSchedule;
          const persistedBackupTime = savedBackup?.time || backupTime;
          const persistedBackupDay = Number.isInteger(Number(savedBackup?.dayOfWeek))
            ? Number(savedBackup.dayOfWeek)
            : backupDayOfWeek;

          if (savedBackup) {
            setBackupDir(persistedBackupDir);
            setBackupRange(persistedBackupRange);
            setBackupSchedule(persistedBackupSchedule);
            setBackupTime(persistedBackupTime);
            setBackupDayOfWeek(persistedBackupDay);
            setBackupSupported(true);
          }
          if (data.state?.localIndex) {
            setLocalIndexEnabled(data.state.localIndex.enabled === true);
          }
          if (data.backupStatus && typeof data.backupStatus === 'object') {
            setBackupStatus(extractBackupSnapshot(data.backupStatus));
          }
          if (data.passwordChecked !== false) {
            const nextSet = Boolean(data.passwordSet);
            const nextSource = data.passwordSource || 'none';
            setPasswordSet(nextSet);
            setPasswordSource(nextSource);
            setPasswordChecked(true);
            setEditingPassword(!nextSet && nextSource !== 'env');
          }
          setPasswordInput('');
          setShowPassword(false);
          setSavedBackupPreconditionsSnapshot(
            makeBackupPreconditionsSnapshot({
              accountSource: persistedSource,
              serverUrl: persistedUrl,
              domain: persistedDomain,
              username: persistedUser,
              localEmail: persistedLocalEmail,
              mode: persistedMode,
              folders: persistedFolders,
              backupDir: persistedBackupDir,
              backupRange: persistedBackupRange,
            }),
          );
          setSavedSnapshot(
            makeFormSnapshot({
              accountSource: persistedSource,
              serverUrl: persistedUrl,
              domain: persistedDomain,
              username: persistedUser,
              localEmail: persistedLocalEmail,
              mode: persistedMode,
              folders: persistedFolders,
              backupDir: persistedBackupDir,
              backupRange: persistedBackupRange,
              backupSchedule: persistedBackupSchedule,
              backupTime: persistedBackupTime,
              backupDayOfWeek: persistedBackupDay,
            }),
          );
          const showReauthSaved = Boolean(
            data.accessReset || (wasIdentitySwitch && persistedMode === 'whitelist' && persistedFolders.length === 0)
          );
          setFeedback({
            scope,
            tone: showReauthSaved ? 'warn' : 'ok',
            text: showReauthSaved ? t('savedSuccessReauthNeeded') : t('savedSuccess'),
          });
        } catch (err) {
          setFeedback({ scope, tone: 'err', text: err?.message || String(err) });
        } finally {
          setSaving(false);
        }
      };

      const handleResetConfirmed = async () => {
        if (controlsDisabled || saving) return;
        setFeedback(null);
        setSaving(true);
        try {
          const resp = await fetch('dsh-exchange/api/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ reset: true }),
          });
          const data = await readJsonSafely(resp);
          if (!resp.ok || !data.ok) {
            setFeedback({ scope: 'bottom', tone: 'err', text: formatApiError(data, resp.status, t, { source: accountSource }) });
            return;
          }
          const savedBackup = data.state?.backup;
          const preservedBackupDir = typeof savedBackup?.dir === 'string' && savedBackup.dir
            ? savedBackup.dir
            : backupDir;
          const preservedBackupRange = savedBackup?.range || backupRange;
          const preservedBackupSchedule = savedBackup?.schedule || backupSchedule;
          const preservedBackupTime = savedBackup?.time || backupTime;
          const preservedBackupDay = Number.isInteger(Number(savedBackup?.dayOfWeek))
            ? Number(savedBackup.dayOfWeek)
            : backupDayOfWeek;
          if (savedBackup) {
            setBackupDir(preservedBackupDir);
            setBackupRange(preservedBackupRange);
            setBackupSchedule(preservedBackupSchedule);
            setBackupTime(preservedBackupTime);
            setBackupDayOfWeek(preservedBackupDay);
          }
          if (data.state?.localIndex) {
            setLocalIndexEnabled(data.state.localIndex.enabled === true);
          }
          if (data.backupStatus && typeof data.backupStatus === 'object') {
            setBackupStatus(extractBackupSnapshot(data.backupStatus));
          }
          const resetAccount = data.state?.account;
          const resetSourceRaw = resetAccount?.source;
          const resetSource =
            resetSourceRaw === 'outlook-local' || resetSourceRaw === 'outlook-new' || resetSourceRaw === 'ews'
              ? resetSourceRaw
              : normalizeMailSource(accountSource);
          const resetUrl = typeof resetAccount?.serverUrl === 'string' ? resetAccount.serverUrl : serverUrl;
          const resetDomain = typeof resetAccount?.domain === 'string' ? resetAccount.domain : domain;
          const resetEwsEmail = typeof resetAccount?.email === 'string' ? resetAccount.email : ewsEmail;
          const resetUser = typeof resetAccount?.username === 'string'
            ? (resetAccount.username || resetAccount.email || '')
            : username;
          const resetLocalEmail = typeof resetAccount?.localEmail === 'string'
            ? resetAccount.localEmail
            : localEmail;
          const resetKey = buildAccountContextKey({
            accountSource: resetSource,
            serverUrl: resetUrl,
            domain: resetDomain,
            username: resetUser,
            email: resetEwsEmail,
            localEmail: resetLocalEmail,
          });
          const resetPolicies = normalizeClientAccessPolicies(
            data.state?.accessPolicies ?? savedAccessPoliciesRef.current,
            resetKey,
            { mode: 'blacklist', folders: [] },
          );
          accountSourceRef.current = resetSource;
          accountContextKeyRef.current = resetKey;
          savedSourceRef.current = resetSource;
          savedAccountKeyRef.current = resetKey;
          savedAccessPoliciesRef.current = resetPolicies;
          policyDraftsRef.current = {};
          setAccountSource(resetSource);
          setSavedSource(resetSource);
          setSavedAccountKey(resetKey);
          setSavedAccessPolicies(resetPolicies);
          setServerUrl(resetUrl);
          setDomain(resetDomain);
          setEwsEmail(resetEwsEmail);
          setUsername(resetUser);
          setSavedUsername(resetUser);
          setLocalEmail(resetLocalEmail);
          setProbedGrant(null);
          modeRef.current = 'blacklist';
          setMode('blacklist');
          modeFoldersRef.current = { whitelist: [], blacklist: [] };
          setModeFolders({ whitelist: [], blacklist: [] });
          setEmergencyLock(false);
          setConfirmingReset(false);
          setSavedBackupPreconditionsSnapshot(
            makeBackupPreconditionsSnapshot({
              accountSource: resetSource,
              serverUrl: resetUrl,
              domain: resetDomain,
              username: resetUser,
              localEmail: resetLocalEmail,
              mode: 'blacklist',
              folders: [],
              backupDir: preservedBackupDir,
              backupRange: preservedBackupRange,
            }),
          );
          setSavedSnapshot(
            makeFormSnapshot({
              accountSource: resetSource,
              serverUrl: resetUrl,
              domain: resetDomain,
              username: resetUser,
              localEmail: resetLocalEmail,
              mode: 'blacklist',
              folders: [],
              backupDir: preservedBackupDir,
              backupRange: preservedBackupRange,
              backupSchedule: preservedBackupSchedule,
              backupTime: preservedBackupTime,
              backupDayOfWeek: preservedBackupDay,
            }),
          );
          setFeedback({ scope: 'bottom', tone: 'ok', text: t('resetSuccess') });
        } catch (err) {
          setFeedback({ scope: 'bottom', tone: 'err', text: err?.message || String(err) });
        } finally {
          setSaving(false);
        }
      };

      const handleBackupStart = async () => {
        if (controlsDisabled || startingBackup || isBackupRunning || backupStartDisabled) return;
        setBackupFeedback(null);
        setStartingBackup(true);
        try {
          const resp = await fetch('dsh-exchange/api/backup/start', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = await readJsonSafely(resp);
          if (!mountedRef.current) return;
          if (!resp.ok || !data.ok) {
            setBackupFeedback({
              tone: 'err',
              text: formatApiError(data, resp.status, t, { source: accountSource }),
            });
            if (resp.status === 409) {
              try {
                const sResp = await fetch('dsh-exchange/api/backup/status', { method: 'GET', cache: 'no-store' });
                const sData = await readJsonSafely(sResp);
                if (mountedRef.current && sResp.ok && sData.ok) {
                  setBackupStatus(extractBackupSnapshot(sData));
                }
              } catch {
                // Keep conflict message visible.
              }
            }
            return;
          }
          setBackupStatus((prev) => ({
            ...(prev || {}),
            ...extractBackupSnapshot(data),
            running: typeof data.running === 'boolean' ? data.running : true,
            trigger: data.trigger || 'manual',
            phase: data.phase || 'scanning',
          }));
        } catch (err) {
          if (mountedRef.current) {
            setBackupFeedback({ tone: 'err', text: err?.message || String(err) });
          }
        } finally {
          if (mountedRef.current) setStartingBackup(false);
        }
      };

      const handleBackupStop = async () => {
        if (controlsDisabled || stoppingBackup || !isBackupRunning) return;
        setBackupFeedback(null);
        setStoppingBackup(true);
        try {
          const resp = await fetch('dsh-exchange/api/backup/stop', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = await readJsonSafely(resp);
          if (!mountedRef.current) return;
          if (!resp.ok || !data.ok) {
            setBackupFeedback({
              tone: 'err',
              text: formatApiError(data, resp.status, t, { source: accountSource }),
            });
            return;
          }
          setBackupStatus((prev) => ({
            ...(prev || {}),
            ...extractBackupSnapshot(data),
            running: typeof data.running === 'boolean' ? data.running : Boolean(data.stopping),
            phase: data.phase || (data.stopping ? 'stopping' : 'idle'),
          }));
        } catch (err) {
          if (mountedRef.current) {
            setBackupFeedback({ tone: 'err', text: err?.message || String(err) });
          }
        } finally {
          if (mountedRef.current) setStoppingBackup(false);
        }
      };

      const handleSelectAllVisible = () => {
        setSelectedFoldersForMode(mode, (prev) => {
          const set = new Set(prev);
          for (const p of visiblePaths) set.add(p);
          return Array.from(set);
        });
      };

      const handleClearAllVisible = () => {
        setSelectedFoldersForMode(mode, (prev) => {
          const vis = new Set(visiblePaths);
          return prev.filter((p) => !vis.has(p));
        });
      };

      const passwordBadgeText = passwordSet
        ? (passwordSource === 'env' ? t('passwordSetEnv') : t('passwordSetCred'))
        : t('passwordUnset');

      return h(
        'div',
        { className: 'dsh-ex-root', 'data-testid': 'dsh-exchange-settings' },
        h('style', null, STYLES),
        !hideHeader
          ? h(
              'div',
              { className: 'dsh-ex-header' },
              h('h2', { className: 'dsh-ex-title' }, t('title')),
              h('p', { className: 'dsh-ex-subtitle' }, t('subtitle')),
            )
          : null,
        loading
          ? h('div', { className: 'dsh-ex-banner', role: 'status' }, t('loadingText'))
          : null,
        loadFailed
          ? h(
              'div',
              { className: 'dsh-ex-banner dsh-ex-banner-err', role: 'alert' },
              h('span', null, loadErrorMsg),
              h(
                'button',
                { type: 'button', className: 'dsh-ex-btn', onClick: () => void loadStatus() },
                t('retryBtn'),
              ),
            )
          : null,
        // Compact Plugin Version & Update Bar (visible across Sidebar, Settings, and Plugins views)
        h(
          'section',
          { className: 'dsh-ex-version-bar', 'data-testid': 'dsh-ex-version-bar' },
          h(
            'div',
            { className: 'dsh-ex-version-row' },
            h(
              'div',
              { className: 'dsh-ex-version-meta' },
              h('span', { style: { fontWeight: 600 } }, t('versionBarLabel')),
              pluginVersion
                ? h('span', { className: 'dsh-ex-version-pill', 'data-testid': 'dsh-ex-current-version' }, `v${pluginVersion}`)
                : null,
              pluginVersion
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn',
                      'data-testid': 'dsh-ex-whats-new-btn',
                      onClick: () =>
                        setWhatsNewModal({
                          version: pluginVersion,
                          previousVersion: '',
                          hasAccount: Boolean(serverUrl || username || localEmail),
                          releaseNote,
                        }),
                    },
                    t('whatsNewBtn'),
                  )
                : null,
              updatedVersion
                ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-allow' }, t('updateCompletedText', { version: updatedVersion }))
                : updatingTo
                  ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-warn' }, t('updateApplyingText', { version: updatingTo }))
                  : updateCheck && updateCheck.updateAvailable
                    ? h(
                        'span',
                        { className: 'dsh-ex-pill dsh-ex-pill-warn' },
                        updateCheck.canOneClickUpdate
                          ? t('updateAvailableText', { version: updateCheck.latestVersion })
                          : t('updateAvailableTarballText', { version: updateCheck.latestVersion }),
                      )
                    : updateCheck
                      ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-allow' }, t('updateUpToDate'))
                      : null,
            ),
            h(
              'div',
              { className: 'dsh-ex-version-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-ex-btn',
                  'data-testid': 'dsh-ex-check-update-btn',
                  disabled: checkingUpdate || Boolean(updatingTo),
                  onClick: () => handleCheckUpdate({ silent: false }),
                },
                checkingUpdate ? t('checkingUpdateBtn') : t('checkUpdateBtn'),
              ),
              updateCheck && updateCheck.updateAvailable && updateCheck.canOneClickUpdate && !updatingTo && !updatedVersion
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn dsh-ex-btn-primary',
                      'data-testid': 'dsh-ex-update-now-btn',
                      onClick: () => setConfirmingUpdate(true),
                    },
                    t('updateNowBtn', { version: updateCheck.latestVersion }),
                  )
                : null,
              updateCheck && updateCheck.updateAvailable && !updateCheck.canOneClickUpdate && updateCheck.targetSpec
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn dsh-ex-btn-primary',
                      'data-testid': 'dsh-ex-copy-git-spec-btn',
                      onClick: () => handleCopyGitSpec(),
                    },
                    t('updateCopyGitSpecBtn'),
                  )
                : null,
              updateCheck && updateCheck.updateAvailable && !updateCheck.canOneClickUpdate && updateCheck.releaseUrl
                ? h(
                    'a',
                    {
                      className: 'dsh-ex-btn dsh-ex-link-btn',
                      'data-testid': 'dsh-ex-download-release-link',
                      href: updateCheck.releaseUrl,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                    },
                    t('updateDownloadReleaseBtn'),
                  )
                : null,
              updatedVersion && typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function'
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn dsh-ex-btn-primary',
                      onClick: () => window.location.reload(),
                    },
                    t('updateReloadPageBtn'),
                  )
                : null,
            ),
          ),
          confirmingUpdate && updateCheck
            ? h(
                'div',
                { className: 'dsh-ex-banner dsh-ex-banner-warn', role: 'status' },
                h('span', null, t('updateConfirmText', { from: pluginVersion || updateCheck.currentVersion, to: updateCheck.latestVersion })),
                h(
                  'div',
                  { className: 'dsh-ex-version-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn dsh-ex-btn-primary',
                      'data-testid': 'dsh-ex-update-confirm-btn',
                      onClick: () => handleApplyUpdateConfirmed(),
                    },
                    t('updateConfirmBtn'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn',
                      onClick: () => setConfirmingUpdate(false),
                    },
                    t('cancelChange'),
                  ),
                ),
              )
            : null,
          updateCheck && updateCheck.updateAvailable && !updateCheck.canOneClickUpdate && updateCheck.targetSpec
            ? h(
                'div',
                { className: 'dsh-ex-hint' },
                copiedGitSpec ? t('updateCopiedGitSpec') : updateCheck.targetSpec,
              )
            : null,
          updateError
            ? h('div', { className: 'dsh-ex-banner dsh-ex-banner-err', role: 'alert' }, updateError)
            : null,
        ),
        whatsNewModal
          ? (() => {
              const noteInfo = pickReleaseNoteLocale(whatsNewModal.releaseNote, t, whatsNewModal.version);
              const subText = whatsNewModal.previousVersion && whatsNewModal.previousVersion !== whatsNewModal.version
                ? `${t('whatsNewFromTo', { from: whatsNewModal.previousVersion, to: whatsNewModal.version })} · ${noteInfo.title}`
                : noteInfo.title;
              return h(
                'div',
                {
                  className: 'dsh-ex-modal-backdrop',
                  'data-testid': 'dsh-ex-whats-new-modal',
                  onClick: (e) => {
                    if (e && e.target === e.currentTarget) {
                      acknowledgeReleaseVersion(whatsNewModal.version);
                      setWhatsNewModal(null);
                    }
                  },
                },
                h(
                  'div',
                  { className: 'dsh-ex-modal', role: 'dialog', 'aria-modal': 'true' },
                  h(
                    'div',
                    { className: 'dsh-ex-modal-header' },
                    h(
                      'h3',
                      { className: 'dsh-ex-modal-title' },
                      whatsNewModal.previousVersion || whatsNewModal.hasAccount
                        ? t('whatsNewUpgradedTitle', { version: whatsNewModal.version })
                        : t('whatsNewVersionTitle', { version: whatsNewModal.version }),
                    ),
                    h('span', { className: 'dsh-ex-version-pill' }, `v${whatsNewModal.version}`),
                  ),
                  h('div', { className: 'dsh-ex-modal-sub' }, subText),
                  h('div', { className: 'dsh-ex-modal-section-label' }, t('whatsNewHighlightsLabel')),
                  h(
                    'ul',
                    { className: 'dsh-ex-modal-list' },
                    ...noteInfo.items.map((item, idx) => h('li', { key: `wn-${idx}` }, String(item))),
                  ),
                  h(
                    'div',
                    { className: 'dsh-ex-modal-footer' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-ex-btn dsh-ex-btn-primary',
                        'data-testid': 'dsh-ex-whats-new-close-btn',
                        onClick: () => {
                          acknowledgeReleaseVersion(whatsNewModal.version);
                          setWhatsNewModal(null);
                        },
                      },
                      t('whatsNewGotItBtn'),
                    ),
                  ),
                ),
              );
            })()
          : null,
        // Prominent top Emergency Lock bar — persists immediately to disk (UX C2)
        h(
          'section',
          { className: `dsh-ex-lock-bar ${emergencyLock ? 'dsh-ex-lock-bar-active' : ''}` },
          h(
            'div',
            { className: 'dsh-ex-lock-info' },
            h(
              'div',
              { className: 'dsh-ex-inline' },
              h('strong', { style: { fontSize: '13px' } }, t('emergencyTitle')),
              h(
                'span',
                { className: `dsh-ex-pill ${emergencyLock ? 'dsh-ex-pill-deny' : 'dsh-ex-pill-allow'}` },
                emergencyLock ? t('emergencyActive') : t('emergencyInactive'),
              ),
            ),
            h(
              'span',
              { className: 'dsh-ex-hint' },
              emergencyLock ? t('emergencyDescLocked') : t('emergencyDescUnlocked'),
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              className: `dsh-ex-btn ${emergencyLock ? '' : 'dsh-ex-btn-danger'}`,
              disabled: controlsDisabled || togglingLock,
              onClick: handleToggleEmergencyLock,
            },
            togglingLock
              ? t('emergencyLockingBtn')
              : emergencyLock
                ? t('emergencyUnlockBtn')
                : t('emergencyLockBtn'),
          ),
        ),
        feedback && feedback.scope === 'lock'
          ? h(
              'div',
              {
                role: feedback.tone === 'err' ? 'alert' : 'status',
                className: `dsh-ex-banner ${feedback.tone === 'ok' ? 'dsh-ex-banner-ok' : feedback.tone === 'warn' ? 'dsh-ex-banner-warn' : 'dsh-ex-banner-err'}`,
              },
              feedback.text,
            )
          : null,
        // Segmented Tabs: Configuration | Agent Activity History
        h(
          'div',
          { className: 'dsh-ex-tabs', role: 'tablist', 'aria-label': t('title') },
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              id: 'dsh-ex-tab-settings',
              'aria-selected': activeTab === 'settings',
              'aria-controls': 'dsh-ex-tabpanel-settings',
              className: `dsh-ex-tab ${activeTab === 'settings' ? 'dsh-ex-tab-active' : ''}`,
              onClick: () => handleSelectTab('settings'),
            },
            t('tabSettings'),
          ),
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              id: 'dsh-ex-tab-history',
              'aria-selected': activeTab === 'history',
              'aria-controls': 'dsh-ex-tabpanel-history',
              className: `dsh-ex-tab ${activeTab === 'history' ? 'dsh-ex-tab-active' : ''}`,
              onClick: () => handleSelectTab('history'),
            },
            h('span', null, t('tabHistory')),
            historyStats.total > 0
              ? h('span', { className: 'dsh-ex-tab-count' }, String(historyStats.total))
              : null,
          ),
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              id: 'dsh-ex-tab-backup-history',
              'aria-selected': activeTab === 'backup-history',
              'aria-controls': 'dsh-ex-tabpanel-backup-history',
              className: `dsh-ex-tab ${activeTab === 'backup-history' ? 'dsh-ex-tab-active' : ''}`,
              onClick: () => handleSelectTab('backup-history'),
            },
            h('span', null, t('tabBackupHistory')),
            backupHistoryStats.totalRuns > 0
              ? h('span', { className: 'dsh-ex-tab-count' }, String(backupHistoryStats.totalRuns))
              : null,
          ),
        ),
        activeTab === 'history'
          ? h(
              'div',
              {
                role: 'tabpanel',
                id: 'dsh-ex-tabpanel-history',
                'aria-labelledby': 'dsh-ex-tab-history',
                style: { display: 'flex', flexDirection: 'column', gap: '14px' },
              },
              h(
                'section',
                { className: 'dsh-ex-card' },
                h(
                  'div',
                  { className: 'dsh-ex-card-header' },
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 } },
                    h('h3', { className: 'dsh-ex-card-title' }, t('historyTitle')),
                    h('span', { className: 'dsh-ex-hint' }, t('historySubtitle')),
                  ),
                  h(
                    'div',
                    { className: 'dsh-ex-inline' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-ex-btn',
                        'data-testid': 'dsh-ex-history-refresh-btn',
                        disabled: historyLoading,
                        onClick: () => {
                          cancelHistoryDebounce();
                          return loadHistory({
                            category: historyCategoryRef.current,
                            q: historyQueryRef.current,
                            offset: 0,
                            append: false,
                            silent: false,
                          });
                        },
                      },
                      historyLoading ? t('historyRefreshingBtn') : t('historyRefreshBtn'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-ex-btn dsh-ex-btn-danger',
                        'data-testid': 'dsh-ex-history-clear-btn',
                        disabled: clearingHistory || confirmingClearHistory || historyStats.total === 0,
                        onClick: () => {
                          setHistoryFeedback(null);
                          setConfirmingClearHistory(true);
                        },
                      },
                      t('historyClearBtn'),
                    ),
                  ),
                ),
                // Summary KPI strip
                h(
                  'div',
                  { className: 'dsh-ex-stat-grid' },
                  h(
                    'div',
                    { className: 'dsh-ex-stat-card' },
                    h('span', { className: 'dsh-ex-stat-val' }, String(historyStats.total)),
                    h('span', { className: 'dsh-ex-stat-label' }, t('historyStatTotal')),
                  ),
                  h(
                    'div',
                    { className: 'dsh-ex-stat-card' },
                    h('span', { className: 'dsh-ex-stat-val' }, String(historyStats.read)),
                    h('span', { className: 'dsh-ex-stat-label' }, t('historyStatRead')),
                  ),
                  h(
                    'div',
                    { className: 'dsh-ex-stat-card' },
                    h('span', { className: 'dsh-ex-stat-val' }, String(historyStats.draft)),
                    h('span', { className: 'dsh-ex-stat-label' }, t('historyStatDraft')),
                  ),
                  h(
                    'div',
                    { className: 'dsh-ex-stat-card' },
                    h(
                      'span',
                      {
                        className: `dsh-ex-stat-val ${historyStats.denied + historyStats.error > 0 ? 'dsh-ex-stat-val-warn' : ''}`,
                      },
                      String(historyStats.denied + historyStats.error),
                    ),
                    h('span', { className: 'dsh-ex-stat-label' }, t('historyStatBlocked')),
                  ),
                ),
                // Category filter chips + search input
                h(
                  'div',
                  { className: 'dsh-ex-chips', role: 'group', 'aria-label': t('historyTitle') },
                  ...[
                    ['all', 'historyFilterAll'],
                    ['read', 'historyFilterRead'],
                    ['draft', 'historyFilterDraft'],
                    ['search', 'historyFilterSearch'],
                    ['analyze', 'historyFilterAnalyze'],
                    ['modify', 'historyFilterModify'],
                    ['blocked', 'historyFilterBlocked'],
                  ].map(([catKey, labelKey]) =>
                    h(
                      'button',
                      {
                        key: catKey,
                        type: 'button',
                        className: `dsh-ex-chip ${historyCategory === catKey ? 'dsh-ex-chip-active' : ''}`,
                        'aria-pressed': historyCategory === catKey,
                        onClick: () => handleSelectHistoryCategory(catKey),
                      },
                      t(labelKey),
                    ),
                  ),
                ),
                h('input', {
                  className: 'dsh-ex-input',
                  type: 'search',
                  value: historyQuery,
                  placeholder: t('historySearchPlaceholder'),
                  onChange: (e) => handleHistoryQueryChange(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter') {
                      cancelHistoryDebounce();
                      void loadHistory({
                        category: historyCategoryRef.current,
                        q: historyQueryRef.current,
                        offset: 0,
                        append: false,
                        silent: false,
                      });
                    }
                  },
                }),
                historyFeedback
                  ? h(
                      'div',
                      {
                        role: historyFeedback.tone === 'err' ? 'alert' : 'status',
                        className: `dsh-ex-banner ${historyFeedback.tone === 'ok' ? 'dsh-ex-banner-ok' : 'dsh-ex-banner-err'}`,
                      },
                      historyFeedback.text,
                    )
                  : null,
                confirmingClearHistory
                  ? h(
                      'div',
                      { className: 'dsh-ex-banner dsh-ex-banner-warn', role: 'alert' },
                      h('span', null, t('historyClearConfirmText')),
                      h(
                        'div',
                        { className: 'dsh-ex-inline' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dsh-ex-btn dsh-ex-btn-danger',
                            'data-testid': 'dsh-ex-history-clear-confirm',
                            disabled: clearingHistory,
                            onClick: handleClearHistoryConfirmed,
                          },
                          clearingHistory ? t('historyClearingBtn') : t('historyClearConfirmBtn'),
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dsh-ex-btn',
                            disabled: clearingHistory,
                            onClick: () => setConfirmingClearHistory(false),
                          },
                          t('cancelChange'),
                        ),
                      ),
                    )
                  : null,
                historyError
                  ? h('div', { className: 'dsh-ex-banner dsh-ex-banner-err', role: 'alert' }, historyError)
                  : null,
                historyLoading && historyItems.length === 0
                  ? h('div', { className: 'dsh-ex-empty-box', role: 'status' }, t('historyLoading'))
                  : historyError && historyItems.length === 0
                    ? null
                    : historyItems.length === 0
                      ? h(
                          'div',
                          { className: 'dsh-ex-empty-box' },
                          historyStats.total > 0 && (historyCategory !== 'all' || historyQuery.trim())
                            ? t('historyFilterEmpty')
                            : t('historyEmpty'),
                        )
                      : h(
                          'div',
                          { className: 'dsh-ex-activity-list', role: 'list' },
                        ...historyItems.map((item) => {
                          const fmt = formatActivityEntry(item, t);
                          const isDenied = item.outcome === 'denied';
                          const isError = item.outcome === 'error';
                          const accentClass = isDenied || isError
                            ? 'dsh-ex-activity-cat-denied'
                            : `dsh-ex-activity-cat-${item.category || 'search'}`;
                          const outcomePillClass = isDenied
                            ? 'dsh-ex-pill-deny'
                            : isError
                              ? 'dsh-ex-pill-warn'
                              : 'dsh-ex-pill-allow';
                          const outcomeText = isDenied
                            ? (item.code ? `${t('historyOutcomeDenied')} · ${item.code}` : t('historyOutcomeDenied'))
                            : isError
                              ? (item.code ? `${t('historyOutcomeError')} · ${item.code}` : t('historyOutcomeError'))
                              : t('historyOutcomeOk');
                          return h(
                            'article',
                            {
                              key: item.id || `${item.ts}-${item.action}`,
                              role: 'listitem',
                              className: `dsh-ex-activity-item ${accentClass}`,
                            },
                            h(
                              'div',
                              { className: 'dsh-ex-activity-top' },
                              h(
                                'div',
                                { className: 'dsh-ex-inline' },
                                h('span', { className: 'dsh-ex-pill dsh-ex-pill-info' }, fmt.actionLabel),
                                h('span', { className: `dsh-ex-pill ${outcomePillClass}` }, outcomeText),
                                item.source === 'audit'
                                  ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-neutral' }, t('historySourceAudit'))
                                  : null,
                              ),
                              h(
                                'span',
                                { className: 'dsh-ex-activity-time' },
                                `${formatLocalTimestamp(item.ts)} · ${item.elapsedMs ?? 0}ms`,
                              ),
                            ),
                            h('div', { className: 'dsh-ex-activity-headline' }, fmt.headline),
                            fmt.details.length > 0
                              ? h(
                                  'div',
                                  { className: 'dsh-ex-activity-details' },
                                  ...fmt.details.map((d, idx) =>
                                    h('span', { key: `${idx}-${d}`, className: 'dsh-ex-activity-tag', title: d }, d),
                                  ),
                                )
                              : null,
                          );
                        }),
                      ),
                historyHasMore
                  ? h(
                      'div',
                      { style: { display: 'flex', justifyContent: 'center' } },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-ex-btn',
                          disabled: historyLoading,
                          onClick: () => {
                            cancelHistoryDebounce();
                            return loadHistory({
                              category: historyCategoryRef.current,
                              q: historyQueryRef.current,
                              offset: historyItems.length,
                              append: true,
                              silent: false,
                            });
                          },
                        },
                        t('historyLoadMoreBtn', { remaining: String(Math.max(0, historyTotal - historyItems.length)) }),
                      ),
                    )
                  : null,
                h('div', { className: 'dsh-ex-limits' }, t('historyPrivacyNote')),
              ),
            )
          : activeTab === 'backup-history'
            ? h(
                'div',
                {
                  role: 'tabpanel',
                  id: 'dsh-ex-tabpanel-backup-history',
                  'aria-labelledby': 'dsh-ex-tab-backup-history',
                  style: { display: 'flex', flexDirection: 'column', gap: '14px' },
                },
                h(
                  'section',
                  { className: 'dsh-ex-card' },
                  h(
                    'div',
                    { className: 'dsh-ex-card-header' },
                    h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 } },
                      h('h3', { className: 'dsh-ex-card-title' }, t('backupHistoryTitle')),
                      h('span', { className: 'dsh-ex-hint' }, t('backupHistorySubtitle')),
                    ),
                    h(
                      'div',
                      { className: 'dsh-ex-inline' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-ex-btn',
                          'data-testid': 'dsh-ex-backup-history-refresh-btn',
                          disabled: backupHistoryLoading,
                          onClick: () => {
                            cancelBackupHistoryDebounce();
                            return loadBackupHistory({
                              filter: backupHistoryFilterRef.current,
                              q: backupHistoryQueryRef.current,
                              offset: 0,
                              append: false,
                              silent: false,
                            });
                          },
                        },
                        backupHistoryLoading ? t('historyRefreshingBtn') : t('historyRefreshBtn'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-ex-btn dsh-ex-btn-danger',
                          'data-testid': 'dsh-ex-backup-history-clear-btn',
                          disabled: clearingBackupHistory || confirmingClearBackupHistory || backupHistoryStats.totalRuns === 0,
                          onClick: () => {
                            setBackupHistoryFeedback(null);
                            setConfirmingClearBackupHistory(true);
                          },
                        },
                        t('historyClearBtn'),
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'dsh-ex-stat-grid' },
                    h(
                      'div',
                      { className: 'dsh-ex-stat-card' },
                      h('span', { className: 'dsh-ex-stat-val' }, String(backupHistoryStats.totalRuns)),
                      h('span', { className: 'dsh-ex-stat-label' }, t('backupHistoryStatRuns')),
                    ),
                    h(
                      'div',
                      { className: 'dsh-ex-stat-card' },
                      h('span', { className: 'dsh-ex-stat-val' }, String(backupHistoryStats.totalSaved)),
                      h('span', { className: 'dsh-ex-stat-label' }, t('backupHistoryStatSaved')),
                    ),
                    h(
                      'div',
                      { className: 'dsh-ex-stat-card' },
                      h('span', { className: 'dsh-ex-stat-val' }, formatBytes(backupHistoryStats.totalBytes)),
                      h('span', { className: 'dsh-ex-stat-label' }, t('backupHistoryStatSize')),
                    ),
                    h(
                      'div',
                      { className: 'dsh-ex-stat-card' },
                      h(
                        'span',
                        {
                          className: `dsh-ex-stat-val ${backupHistoryStats.issueRuns > 0 ? 'dsh-ex-stat-val-warn' : ''}`,
                        },
                        String(backupHistoryStats.issueRuns),
                      ),
                      h('span', { className: 'dsh-ex-stat-label' }, t('backupHistoryStatIssues')),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'dsh-ex-chips', role: 'group', 'aria-label': t('backupHistoryTitle') },
                    ...[
                      ['all', 'backupHistoryFilterAll'],
                      ['manual', 'backupHistoryFilterManual'],
                      ['scheduled', 'backupHistoryFilterScheduled'],
                      ['ok', 'backupHistoryFilterOk'],
                      ['partial', 'backupHistoryFilterPartial'],
                      ['failed', 'backupHistoryFilterFailed'],
                    ].map(([fKey, labelKey]) =>
                      h(
                        'button',
                        {
                          key: fKey,
                          type: 'button',
                          className: `dsh-ex-chip ${backupHistoryFilter === fKey ? 'dsh-ex-chip-active' : ''}`,
                          'aria-pressed': backupHistoryFilter === fKey,
                          onClick: () => handleSelectBackupHistoryFilter(fKey),
                        },
                        t(labelKey),
                      ),
                    ),
                  ),
                  h('input', {
                    className: 'dsh-ex-input',
                    type: 'search',
                    value: backupHistoryQuery,
                    placeholder: t('backupHistorySearchPlaceholder'),
                    onChange: (e) => handleBackupHistoryQueryChange(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === 'Enter') {
                        cancelBackupHistoryDebounce();
                        void loadBackupHistory({
                          filter: backupHistoryFilterRef.current,
                          q: backupHistoryQueryRef.current,
                          offset: 0,
                          append: false,
                          silent: false,
                        });
                      }
                    },
                  }),
                  backupHistoryFeedback
                    ? h(
                        'div',
                        {
                          role: backupHistoryFeedback.tone === 'err' ? 'alert' : 'status',
                          className: `dsh-ex-banner ${backupHistoryFeedback.tone === 'ok' ? 'dsh-ex-banner-ok' : 'dsh-ex-banner-err'}`,
                        },
                        backupHistoryFeedback.text,
                      )
                    : null,
                  confirmingClearBackupHistory
                    ? h(
                        'div',
                        { className: 'dsh-ex-banner dsh-ex-banner-warn', role: 'alert' },
                        h('span', null, t('backupHistoryClearConfirmText')),
                        h(
                          'div',
                          { className: 'dsh-ex-inline' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dsh-ex-btn dsh-ex-btn-danger',
                              'data-testid': 'dsh-ex-backup-history-clear-confirm',
                              disabled: clearingBackupHistory,
                              onClick: handleClearBackupHistoryConfirmed,
                            },
                            clearingBackupHistory ? t('historyClearingBtn') : t('historyClearConfirmBtn'),
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dsh-ex-btn',
                              disabled: clearingBackupHistory,
                              onClick: () => setConfirmingClearBackupHistory(false),
                            },
                            t('cancelChange'),
                          ),
                        ),
                      )
                    : null,
                  backupHistoryError
                    ? h('div', { className: 'dsh-ex-banner dsh-ex-banner-err', role: 'alert' }, backupHistoryError)
                    : null,
                  backupHistoryLoading && backupHistoryItems.length === 0
                    ? h('div', { className: 'dsh-ex-empty-box', role: 'status' }, t('backupHistoryLoading'))
                    : backupHistoryError && backupHistoryItems.length === 0
                      ? null
                      : backupHistoryItems.length === 0
                        ? h(
                            'div',
                            { className: 'dsh-ex-empty-box' },
                            backupHistoryStats.totalRuns > 0 && (backupHistoryFilter !== 'all' || backupHistoryQuery.trim())
                              ? t('backupHistoryFilterEmpty')
                              : t('backupHistoryEmpty'),
                          )
                        : h(
                            'div',
                            { className: 'dsh-ex-activity-list', role: 'list' },
                            ...backupHistoryItems.map((item) => {
                              const isDenied = item.outcome === 'denied';
                              const isError = item.outcome === 'error';
                              const isPartial = item.outcome === 'partial';
                              const isStopped = item.outcome === 'stopped';
                              const accentClass = isDenied || isError
                                ? 'dsh-ex-activity-cat-denied'
                                : isPartial
                                  ? 'dsh-ex-activity-cat-modify'
                                  : 'dsh-ex-activity-cat-read';
                              const outcomePillClass = item.outcome === 'ok'
                                ? 'dsh-ex-pill-allow'
                                : isPartial
                                  ? 'dsh-ex-pill-warn'
                                  : isStopped
                                    ? 'dsh-ex-pill-neutral'
                                    : 'dsh-ex-pill-deny';
                              const outcomeLabel = item.outcome === 'ok'
                                ? t('backupOutcomeOk')
                                : isPartial
                                  ? t('backupOutcomePartial')
                                  : isStopped
                                    ? t('backupOutcomeStopped')
                                    : isDenied
                                      ? t('backupOutcomeDenied')
                                      : t('backupOutcomeError');
                              const outcomeText = item.errorCode && (isDenied || isError)
                                ? `${outcomeLabel} · ${item.errorCode}`
                                : outcomeLabel;
                              const triggerLabel = item.trigger === 'scheduled'
                                ? t('backupTriggerScheduled')
                                : item.trigger === 'manual'
                                  ? t('backupTriggerManual')
                                  : t('backupTriggerUnknown');
                              const rangeLabel = item.range === '90d'
                                ? t('backupRange90d')
                                : item.range === '365d'
                                  ? t('backupRange365d')
                                  : item.range === 'all'
                                    ? t('backupRangeAll')
                                    : '';
                              const headline = item.backupDir
                                ? `${t('backupHistoryHeadlineDir', { dir: item.backupDir })}${rangeLabel ? ` (${rangeLabel})` : ''}`
                                : t('backupHistoryHeadlineFallback');
                              const tags = [
                                t('backupHistorySavedTag', { count: String(item.savedCount ?? 0) }),
                                t('backupHistorySkippedTag', { count: String(item.skippedCount ?? 0) }),
                                t('backupHistoryFailedTag', { count: String(item.failedCount ?? 0) }),
                                formatBytes(item.totalBytes ?? 0),
                              ];
                              if (Number(item.foldersScanned) > 0) {
                                tags.push(t('backupHistoryFoldersTag', { count: String(item.foldersScanned) }));
                              }
                              const itemFailures = Array.isArray(item.failures) ? item.failures : [];
                              return h(
                                'article',
                                {
                                  key: item.id || `${item.ts}-${item.trigger}`,
                                  role: 'listitem',
                                  className: `dsh-ex-activity-item ${accentClass}`,
                                },
                                h(
                                  'div',
                                  { className: 'dsh-ex-activity-top' },
                                  h(
                                    'div',
                                    { className: 'dsh-ex-inline' },
                                    h('span', { className: 'dsh-ex-pill dsh-ex-pill-info' }, triggerLabel),
                                    h('span', { className: `dsh-ex-pill ${outcomePillClass}` }, outcomeText),
                                    item.source === 'audit'
                                      ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-neutral' }, t('historySourceAudit'))
                                      : null,
                                  ),
                                  h(
                                    'span',
                                    { className: 'dsh-ex-activity-time' },
                                    `${formatLocalTimestamp(item.ts)} · ${formatDurationMs(item.elapsedMs ?? 0)}`,
                                  ),
                                ),
                                h('div', { className: 'dsh-ex-activity-headline' }, headline),
                                h(
                                  'div',
                                  { className: 'dsh-ex-activity-details' },
                                  ...tags.map((tag, idx) =>
                                    h('span', { key: `${idx}-${tag}`, className: 'dsh-ex-activity-tag', title: tag }, tag),
                                  ),
                                ),
                                item.errorMessage
                                  ? h(
                                      'div',
                                      { className: 'dsh-ex-error-text' },
                                      item.errorCode ? `[${item.errorCode}] ${item.errorMessage}` : item.errorMessage,
                                    )
                                  : null,
                                itemFailures.length > 0
                                  ? h(
                                      'details',
                                      { className: 'dsh-ex-backup-failures' },
                                      h('summary', null, t('backupHistoryFailuresToggle', { count: String(itemFailures.length) })),
                                      h(
                                        'ul',
                                        { className: 'dsh-ex-backup-failure-list' },
                                        ...itemFailures.map((f, fIdx) =>
                                          h(
                                            'li',
                                            { key: `${fIdx}-${f.emailId || f.folder}`, className: 'dsh-ex-backup-failure-item' },
                                            `${f.folder ? `${f.folder} · ` : ''}[${f.code || 'ERROR'}] ${f.message || ''}`,
                                          ),
                                        ),
                                      ),
                                    )
                                  : null,
                              );
                            }),
                          ),
                  backupHistoryHasMore
                    ? h(
                        'div',
                        { style: { display: 'flex', justifyContent: 'center' } },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dsh-ex-btn',
                            'data-testid': 'dsh-ex-backup-history-load-more-btn',
                            disabled: backupHistoryLoading,
                            onClick: () => {
                              cancelBackupHistoryDebounce();
                              return loadBackupHistory({
                                filter: backupHistoryFilterRef.current,
                                q: backupHistoryQueryRef.current,
                                offset: backupHistoryItems.length,
                                append: true,
                                silent: false,
                              });
                            },
                          },
                          t('historyLoadMoreBtn', {
                            remaining: String(Math.max(0, backupHistoryTotal - backupHistoryItems.length)),
                          }),
                        ),
                      )
                    : null,
                  h('div', { className: 'dsh-ex-limits' }, t('backupHistoryPrivacyNote')),
                ),
              )
            : h(
              'div',
              {
                role: 'tabpanel',
                id: 'dsh-ex-tabpanel-settings',
                'aria-labelledby': 'dsh-ex-tab-settings',
                style: { display: 'flex', flexDirection: 'column', gap: '16px' },
              },
              // Mail Source & Connection Card
              h(
                'section',
                { className: 'dsh-ex-card', 'data-testid': 'dsh-ex-connection-card' },
          h(
            'div',
            { className: 'dsh-ex-card-header' },
            h('h3', { className: 'dsh-ex-card-title' }, t('sectionAccount')),
            h(
              'span',
              { className: `dsh-ex-pill ${isOutlookMode ? 'dsh-ex-pill-info' : 'dsh-ex-pill-neutral'}` },
              isNewOutlook
                ? t('sourceOutlookNewShort')
                : isLocalOutlook ? t('sourceOutlookLocalShort') : t('sourceEwsShort'),
            ),
          ),
          h(
            'div',
            { className: 'dsh-ex-field' },
            h('span', { className: 'dsh-ex-label' }, t('sourceLabel')),
            h(
              'div',
              {
                className: 'dsh-ex-source-switch',
                role: 'radiogroup',
                'aria-label': t('sourceLabel'),
                'data-testid': 'dsh-ex-source-switch',
              },
              h(
                'button',
                {
                  type: 'button',
                  role: 'radio',
                  'aria-checked': !isOutlookMode,
                  'data-testid': 'dsh-ex-source-ews',
                  className: `dsh-ex-source-opt ${!isOutlookMode ? 'dsh-ex-source-opt-active' : ''}`,
                  disabled: controlsDisabled,
                  onClick: () => handleSelectAccountSource('ews'),
                },
                t('sourceEws'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'radio',
                  'aria-checked': isLocalOutlook,
                  'data-testid': 'dsh-ex-source-outlook-local',
                  className: `dsh-ex-source-opt ${isLocalOutlook ? 'dsh-ex-source-opt-active' : ''}`,
                  disabled: controlsDisabled,
                  onClick: () => handleSelectAccountSource('outlook-local'),
                },
                h('span', null, t('sourceOutlookLocal')),
                !outlookLocalSupported
                  ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-warn' }, t('sourceOutlookMacOnlyTag'))
                  : null,
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'radio',
                  'aria-checked': isNewOutlook,
                  'data-testid': 'dsh-ex-source-outlook-new',
                  className: `dsh-ex-source-opt ${isNewOutlook ? 'dsh-ex-source-opt-active' : ''}`,
                  disabled: controlsDisabled,
                  onClick: () => handleSelectAccountSource('outlook-new'),
                },
                h('span', null, t('sourceOutlookNew')),
                !outlookLocalSupported
                  ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-warn' }, t('sourceOutlookMacOnlyTag'))
                  : null,
              ),
            ),
            h('span', { className: 'dsh-ex-hint' }, t('sourceSwitchPreservedHint')),
          ),
          isOutlookMode
            ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
                !outlookLocalSupported
                  ? h(
                      'div',
                      {
                        className: 'dsh-ex-banner dsh-ex-banner-err',
                        role: 'alert',
                        'data-testid': 'dsh-ex-outlook-unsupported',
                      },
                      t(isNewOutlook ? 'outlookNewUnsupportedBanner' : 'outlookUnsupportedBanner', { platform: hostPlatform }),
                    )
                  : null,
                h(
                  'div',
                  { className: 'dsh-ex-field' },
                  h('label', { className: 'dsh-ex-label', htmlFor: 'dsh-ex-local-email' }, t('localEmailLabel')),
                  h('input', {
                    id: 'dsh-ex-local-email',
                    'data-testid': 'dsh-ex-local-email',
                    className: `dsh-ex-input ${localEmailErrorKey ? 'dsh-ex-input-error' : ''}`,
                    type: 'email',
                    value: localEmail,
                    placeholder: t('localEmailPlaceholder'),
                    disabled: controlsDisabled || !outlookLocalSupported,
                    onChange: (e) => handleLocalEmailChange(e.target.value),
                  }),
                  localEmailErrorKey
                    ? h('span', { className: 'dsh-ex-error-text', role: 'alert' }, t(localEmailErrorKey))
                    : h('span', { className: 'dsh-ex-hint' }, t(isNewOutlook ? 'localEmailHintNew' : 'localEmailHint')),
                ),
                isNewOutlook
                  ? h(
                      'div',
                      { className: 'dsh-ex-info-box', 'data-testid': 'dsh-ex-outlook-new-notice' },
                      h('div', { className: 'dsh-ex-info-title' }, t('outlookNewNoticeTitle')),
                      h(
                        'ul',
                        { className: 'dsh-ex-info-list' },
                        h('li', null, t('outlookNewLocalOnly')),
                        h('li', null, t('outlookNewCanDo')),
                        h('li', null, t('outlookNewCannotDo')),
                        h('li', null, t('outlookNewFda')),
                        h('li', null, t('outlookNewCacheLimit')),
                      ),
                    )
                  : h(
                      'div',
                      { className: 'dsh-ex-info-box', 'data-testid': 'dsh-ex-outlook-notice' },
                      h('div', { className: 'dsh-ex-info-title' }, t('outlookNoticeTitle')),
                      h(
                        'ul',
                        { className: 'dsh-ex-info-list' },
                        h('li', null, t('outlookNoticePerm')),
                        h('li', null, t('outlookNoticeSynced')),
                        h('li', null, t('outlookNoticeSelfSync')),
                      ),
                    ),
                h(
                  'div',
                  { className: 'dsh-ex-info-box', 'data-testid': 'dsh-ex-outlook-version-guide' },
                  h('div', { className: 'dsh-ex-info-title' }, t('outlookVersionGuideTitle')),
                  h(
                    'ul',
                    { className: 'dsh-ex-info-list' },
                    h('li', null, t('outlookVersionGuideOld')),
                    h('li', null, t('outlookVersionGuideNew')),
                  ),
                ),
              )
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
                h(
                  'div',
                  { className: 'dsh-ex-field' },
                  h('label', { className: 'dsh-ex-label', htmlFor: 'dsh-ex-server-url' }, t('serverUrl')),
                  h('input', {
                    id: 'dsh-ex-server-url',
                    className: `dsh-ex-input ${urlErrorKey ? 'dsh-ex-input-error' : ''}`,
                    type: 'url',
                    value: serverUrl,
                    placeholder: t('serverUrlPlaceholder'),
                    disabled: controlsDisabled,
                    onChange: (e) => handleServerUrlChange(e.target.value),
                  }),
                  urlErrorKey
                    ? h('span', { className: 'dsh-ex-error-text', role: 'alert' }, t(urlErrorKey))
                    : h('span', { className: 'dsh-ex-hint' }, t('httpsHint')),
                ),
                h(
                  'div',
                  { className: 'dsh-ex-row-2' },
                  h(
                    'div',
                    { className: 'dsh-ex-field' },
                    h('label', { className: 'dsh-ex-label', htmlFor: 'dsh-ex-username' }, t('username')),
                    h('input', {
                      id: 'dsh-ex-username',
                      className: 'dsh-ex-input',
                      type: 'text',
                      value: username,
                      placeholder: t('usernamePlaceholder'),
                      disabled: controlsDisabled,
                      onChange: (e) => handleUsernameChange(e.target.value),
                    }),
                    h('span', { className: 'dsh-ex-hint' }, t('usernameHint')),
                  ),
                  h(
                    'div',
                    { className: 'dsh-ex-field' },
                    h('label', { className: 'dsh-ex-label', htmlFor: 'dsh-ex-domain' }, t('domain')),
                    h('input', {
                      id: 'dsh-ex-domain',
                      className: 'dsh-ex-input',
                      type: 'text',
                      value: domain,
                      placeholder: t('domainPlaceholder'),
                      disabled: controlsDisabled,
                      onChange: (e) => handleDomainChange(e.target.value),
                    }),
                  ),
                ),
                h(
                  'div',
                  { className: 'dsh-ex-field' },
                  h('span', { className: 'dsh-ex-label' }, t('password')),
                  h(
                    'div',
                    { className: 'dsh-ex-inline' },
                    h(
                      'span',
                      { className: `dsh-ex-pill ${passwordSet ? 'dsh-ex-pill-allow' : 'dsh-ex-pill-neutral'}` },
                      passwordBadgeText,
                    ),
                    passwordSource !== 'env' && passwordSet
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'dsh-ex-btn',
                            disabled: controlsDisabled || saving,
                            onClick: () => {
                              setEditingPassword((v) => !v);
                              setPasswordInput('');
                              setShowPassword(false);
                            },
                          },
                          editingPassword ? t('cancelChange') : t('changePassword'),
                        )
                      : null,
                    passwordSource === 'credentials'
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'dsh-ex-btn',
                            disabled: controlsDisabled || saving,
                            onClick: handleClearStoredPassword,
                          },
                          t('clearPasswordBtn'),
                        )
                      : null,
                  ),
                  passwordSource === 'env'
                    ? h('span', { className: 'dsh-ex-hint' }, t('passwordEnvHint'))
                    : editingPassword
                      ? h(
                          'div',
                          { className: 'dsh-ex-inline' },
                          h('input', {
                            id: 'dsh-ex-password',
                            className: 'dsh-ex-input',
                            style: { flex: 1 },
                            type: showPassword ? 'text' : 'password',
                            autoComplete: 'new-password',
                            value: passwordInput,
                            disabled: controlsDisabled,
                            placeholder: t('passwordPlaceholder'),
                            onChange: (e) => setPasswordInput(e.target.value),
                          }),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dsh-ex-btn',
                              disabled: controlsDisabled,
                              onClick: () => setShowPassword((v) => !v),
                            },
                            showPassword ? t('hidePassword') : t('showPassword'),
                          ),
                        )
                      : null,
                ),
              ),
          h(
            'div',
            { className: 'dsh-ex-actions' },
            h(
              'div',
              { className: 'dsh-ex-inline' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-ex-btn dsh-ex-btn-primary',
                  disabled: saveDisabled,
                  onClick: () => handleSave('top'),
                },
                saving ? t('savingBtn') : t('saveBtn'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-ex-btn',
                  'data-testid': 'dsh-ex-probe-btn',
                  disabled: probeDisabled,
                  onClick: handleProbe,
                },
                isNewOutlook
                  ? (probing ? t('probingNewBtn') : t('probeNewBtn'))
                  : isLocalOutlook
                    ? (probing ? t('probingLocalBtn') : t('probeLocalBtn'))
                    : (probing ? t('probingBtn') : t('probeBtn')),
              ),
            ),
            isDirty
              ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-warn' }, t('unsavedBadge'))
              : null,
          ),
          feedback && feedback.scope === 'top'
            ? h(
                'div',
                {
                  role: feedback.tone === 'err' ? 'alert' : 'status',
                  className: `dsh-ex-banner ${feedback.tone === 'ok' ? 'dsh-ex-banner-ok' : feedback.tone === 'warn' ? 'dsh-ex-banner-warn' : 'dsh-ex-banner-err'}`,
                },
                feedback.text,
              )
            : null,
        ),
        // Folder Access Policy Card
        h(
          'section',
          { className: 'dsh-ex-card' },
          h(
            'div',
            { className: 'dsh-ex-card-header' },
            h('h3', { className: 'dsh-ex-card-title' }, t('sectionAccess')),
            h(
              'span',
              { className: `dsh-ex-pill ${emergencyLock ? 'dsh-ex-pill-deny' : 'dsh-ex-pill-neutral'}` },
              policySummaryText,
            ),
          ),
          reauthNoticeKey
            ? h(
                'div',
                {
                  className: 'dsh-ex-banner dsh-ex-banner-warn',
                  role: 'status',
                  'data-testid': 'dsh-ex-reauth-notice',
                },
                t(reauthNoticeKey),
              )
            : null,
          h(
            'div',
            { className: 'dsh-ex-field' },
            h('span', { className: 'dsh-ex-label' }, t('modeLabel')),
            h(
              'div',
              { className: 'dsh-ex-radios' },
              h(
                'label',
                { className: 'dsh-ex-radio-row' },
                h('input', {
                  type: 'radio',
                  name: 'dsh-ex-mode',
                  value: 'whitelist',
                  disabled: controlsDisabled,
                  checked: mode === 'whitelist',
                  onChange: () => handleModeChange('whitelist'),
                }),
                t('modeWhitelist'),
              ),
              h(
                'label',
                { className: 'dsh-ex-radio-row' },
                h('input', {
                  type: 'radio',
                  name: 'dsh-ex-mode',
                  value: 'blacklist',
                  disabled: controlsDisabled || requiresProbeBeforeBroadening,
                  checked: mode === 'blacklist',
                  onChange: () => handleModeChange('blacklist'),
                }),
                t('modeBlacklist'),
              ),
            ),
          ),
          h(
            'div',
            { className: 'dsh-ex-field' },
            h('span', { className: 'dsh-ex-label' }, t('folderTreeLabel')),
            allKnownPaths.length > 0
              ? h(
                  'div',
                  { className: 'dsh-ex-tree-toolbar' },
                  h('input', {
                    className: 'dsh-ex-input',
                    style: { flex: 1, minWidth: '160px' },
                    type: 'search',
                    value: folderFilter,
                    disabled: controlsDisabled,
                    placeholder: t('folderFilterPlaceholder'),
                    onChange: (e) => setFolderFilter(e.target.value),
                  }),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn',
                      disabled: controlsDisabled || visiblePaths.length === 0,
                      onClick: handleSelectAllVisible,
                    },
                    t('selectAllBtn'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn',
                      disabled: controlsDisabled || visiblePaths.length === 0,
                      onClick: handleClearAllVisible,
                    },
                    t('clearAllBtn'),
                  ),
                )
              : null,
            allKnownPaths.length === 0
              ? h('div', { className: 'dsh-ex-hint' }, isNewOutlook ? t('folderEmptyNew') : (isLocalOutlook ? t('folderEmptyLocal') : t('folderEmpty')))
              : visiblePaths.length === 0
                ? h('div', { className: 'dsh-ex-hint' }, t('folderFilterEmpty'))
                : h(
                    'div',
                    { className: 'dsh-ex-tree', role: 'list' },
                    ...visiblePaths.map((path) => {
                      const segs = path.split('/');
                      const depth = Math.max(0, segs.length - 1);
                      const leaf = segs[segs.length - 1] || path;
                      const inheritedAncestor = mode === 'blacklist'
                        ? getAncestorBlockedPath(path, selectedSet)
                        : null;
                      const isInherited = Boolean(inheritedAncestor);
                      const checked = isInherited || selectedSet.has(path);
                      const indeterminate = isFolderIndeterminate(path, mode, selectedSet, allKnownPaths);
                      const allowed = computeRowAllowed(path, mode, selectedSet, emergencyLock);
                      const isStale = Boolean(probedPaths && selectedSet.has(path) && !probedPaths.has(path));

                      return h(
                        'div',
                        {
                          key: path,
                          role: 'listitem',
                          className: 'dsh-ex-folder-row',
                          style: { paddingLeft: `${8 + depth * 18}px` },
                        },
                        h(
                          'label',
                          {
                            className: `dsh-ex-folder-left ${isInherited ? 'dsh-ex-folder-left-disabled' : ''}`,
                            title: path,
                          },
                          h('input', {
                            type: 'checkbox',
                            checked,
                            disabled: controlsDisabled || isInherited,
                            ref: (el) => {
                              if (el) el.indeterminate = indeterminate;
                            },
                            onChange: (e) => {
                              const nextChecked = e.target.checked;
                              setSelectedFoldersForMode(mode, (prev) =>
                                toggleFolderSelection(prev, path, nextChecked, allKnownPaths),
                              );
                            },
                          }),
                          h('span', { className: 'dsh-ex-folder-name' }, leaf),
                          isInherited
                            ? h('span', { className: 'dsh-ex-folder-meta' }, `(${t('badgeInherited')})`)
                            : null,
                          isStale
                            ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-warn' }, t('badgeStale'))
                            : null,
                        ),
                        h(
                          'span',
                          { className: `dsh-ex-pill ${allowed ? 'dsh-ex-pill-allow' : 'dsh-ex-pill-deny'}` },
                          allowed ? t('badgeAllowed') : t('badgeDenied'),
                        ),
                      );
                    }),
                  ),
          ),
        ),
        // Local Index (Preview) Card — EWS incremental sync into local SQLite FTS5
        h(
          'section',
          { className: 'dsh-ex-card', 'data-testid': 'dsh-ex-local-index-card' },
          h(
            'div',
            { className: 'dsh-ex-card-header' },
            h('h3', { className: 'dsh-ex-card-title' }, t('sectionLocalIndex')),
            h(
              'span',
              {
                className: `dsh-ex-pill ${
                  localIndexStatus?.running
                    ? 'dsh-ex-pill-info'
                    : localIndexEnabled && localIndexStatus?.available === false
                      ? 'dsh-ex-pill-warn'
                      : localIndexEnabled
                        ? (localIndexStatus?.initialSyncComplete ? 'dsh-ex-pill-allow' : 'dsh-ex-pill-neutral')
                        : 'dsh-ex-pill-neutral'
                }`,
              },
              localIndexStatus?.running
                ? t('localIndexBadgeSyncing')
                : localIndexEnabled
                  ? (localIndexStatus?.initialSyncComplete ? t('localIndexBadgeReady') : t('localIndexBadgeEnabled'))
                  : t('localIndexBadgeDisabled'),
            ),
          ),
          h('span', { className: 'dsh-ex-hint' }, isOutlookMode ? t('localIndexEwsOnly') : t('localIndexHint')),
          localIndexEnabled && localIndexStatus?.available === false
            ? h('span', { className: 'dsh-ex-hint' }, t('localIndexUnavailable'))
            : null,
          h(
            'div',
            { className: 'dsh-ex-switch-row' },
            h(
              'div',
              { className: 'dsh-ex-switch-info' },
              h('span', { className: 'dsh-ex-label' }, t('localIndexEnabledLabel')),
              h(
                'span',
                { className: 'dsh-ex-hint' },
                localIndexStatus?.running
                  ? t('localIndexStatusRunning')
                  : localIndexStatus?.lastSyncAt
                    ? t('localIndexStatusSummary', {
                        time: localIndexStatus.lastSyncAt,
                        messages: String(localIndexStatus.messageCount ?? 0),
                        folders: String(localIndexStatus.folderCount ?? 0),
                      })
                    : t('localIndexStatusNever'),
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                'aria-pressed': localIndexEnabled,
                'aria-label': t('localIndexEnabledLabel'),
                className: 'dsh-ex-switch',
                'data-testid': 'dsh-ex-local-index-toggle',
                disabled: controlsDisabled || togglingLocalIndex || isOutlookMode || (localIndexStatus?.available === false && !localIndexEnabled),
                onClick: handleToggleLocalIndex,
              },
              h('span', { className: 'dsh-ex-switch-thumb', 'aria-hidden': true }),
            ),
          ),
          localIndexEnabled
            ? h(
                'div',
                { className: 'dsh-ex-inline' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-ex-btn',
                    'data-testid': 'dsh-ex-local-index-sync-btn',
                    disabled: controlsDisabled || syncingLocalIndex || isOutlookMode || localIndexStatus?.running || emergencyLock,
                    onClick: handleLocalIndexSync,
                  },
                  localIndexStatus?.running ? t('localIndexSyncingBtn') : t('localIndexSyncNowBtn'),
                ),
                localIndexStatus?.lastError?.message
                  ? h('span', { className: 'dsh-ex-hint' }, t('localIndexErrorLabel', { msg: localIndexStatus.lastError.message }))
                  : null,
              )
            : null,
          localIndexFeedback
            ? h(
                'div',
                {
                  role: localIndexFeedback.tone === 'err' ? 'alert' : 'status',
                  className: `dsh-ex-banner ${localIndexFeedback.tone === 'ok' ? 'dsh-ex-banner-ok' : 'dsh-ex-banner-err'}`,
                },
                localIndexFeedback.text,
              )
            : null,
        ),
        // Compact Local Backup Card (reuses Folder Access Policy & Emergency Lock above)
        h(
          'section',
          { className: 'dsh-ex-card', 'data-testid': 'dsh-ex-backup-card' },
          h(
            'div',
            { className: 'dsh-ex-card-header' },
            h('h3', { className: 'dsh-ex-card-title' }, t('sectionBackup')),
            h(
              'span',
              {
                className: `dsh-ex-pill ${
                  isBackupRunning
                    ? (backupStatus?.phase === 'stopping' ? 'dsh-ex-pill-warn' : 'dsh-ex-pill-info')
                    : backupSchedule !== 'off'
                      ? 'dsh-ex-pill-allow'
                      : 'dsh-ex-pill-neutral'
                }`,
              },
              isBackupRunning
                ? (backupStatus?.phase === 'stopping' ? t('backupBadgeStopping') : t('backupBadgeRunning'))
                : backupSchedule !== 'off'
                  ? t('backupBadgeScheduled')
                  : t('backupBadgeIdle'),
            ),
          ),
          h('span', { className: 'dsh-ex-hint' }, t('backupPolicyNote')),
          h(
            'div',
            { className: 'dsh-ex-field' },
            h('label', { className: 'dsh-ex-label', htmlFor: 'dsh-ex-backup-dir' }, t('backupDirLabel')),
            h('input', {
              id: 'dsh-ex-backup-dir',
              'data-testid': 'dsh-ex-backup-dir',
              className: `dsh-ex-input ${backupDirErrorKey ? 'dsh-ex-input-error' : ''}`,
              type: 'text',
              value: backupDir,
              placeholder: defaultBackupDirPath || t('backupDirPlaceholder'),
              disabled: controlsDisabled || isBackupRunning,
              onChange: (e) => setBackupDir(e.target.value),
            }),
            backupDirErrorKey
              ? h('span', { className: 'dsh-ex-error-text', role: 'alert' }, t(backupDirErrorKey))
              : h(
                  'span',
                  { className: 'dsh-ex-hint' },
                  t('backupDirHint', { dir: defaultBackupDirPath || '~/Mail-Assistant-Backup' }),
                ),
          ),
          h(
            'div',
            { className: 'dsh-ex-row-2' },
            h(
              'div',
              { className: 'dsh-ex-field' },
              h('label', { className: 'dsh-ex-label', htmlFor: 'dsh-ex-backup-range' }, t('backupRangeLabel')),
              h(
                'select',
                {
                  id: 'dsh-ex-backup-range',
                  'data-testid': 'dsh-ex-backup-range',
                  className: 'dsh-ex-input',
                  value: backupRange,
                  disabled: controlsDisabled || isBackupRunning,
                  onChange: (e) => setBackupRange(e.target.value),
                },
                h('option', { value: 'all' }, t('backupRangeAll')),
                h('option', { value: '90d' }, t('backupRange90d')),
                h('option', { value: '365d' }, t('backupRange365d')),
              ),
            ),
            h(
              'div',
              { className: 'dsh-ex-field' },
              h('label', { className: 'dsh-ex-label', htmlFor: 'dsh-ex-backup-schedule' }, t('backupScheduleLabel')),
              h(
                'select',
                {
                  id: 'dsh-ex-backup-schedule',
                  'data-testid': 'dsh-ex-backup-schedule',
                  className: 'dsh-ex-input',
                  value: backupSchedule,
                  disabled: controlsDisabled || isBackupRunning,
                  onChange: (e) => setBackupSchedule(e.target.value),
                },
                h('option', { value: 'off' }, t('backupScheduleOff')),
                h('option', { value: 'every_6h' }, t('backupScheduleEvery6h')),
                h('option', { value: 'daily' }, t('backupScheduleDaily')),
                h('option', { value: 'weekly' }, t('backupScheduleWeekly')),
              ),
            ),
          ),
          backupSchedule === 'daily' || backupSchedule === 'weekly'
            ? h(
                'div',
                { className: 'dsh-ex-row-2' },
                backupSchedule === 'weekly'
                  ? h(
                      'div',
                      { className: 'dsh-ex-field' },
                      h('label', { className: 'dsh-ex-label', htmlFor: 'dsh-ex-backup-weekday' }, t('backupWeekdayLabel')),
                      h(
                        'select',
                        {
                          id: 'dsh-ex-backup-weekday',
                          'data-testid': 'dsh-ex-backup-weekday',
                          className: 'dsh-ex-input',
                          value: String(backupDayOfWeek),
                          disabled: controlsDisabled || isBackupRunning,
                          onChange: (e) => setBackupDayOfWeek(Number(e.target.value)),
                        },
                        ...[0, 1, 2, 3, 4, 5, 6].map((dow) =>
                          h('option', { key: `dow-${dow}`, value: String(dow) }, t(`backupWeekday${dow}`)),
                        ),
                      ),
                    )
                  : null,
                h(
                  'div',
                  { className: 'dsh-ex-field' },
                  h('label', { className: 'dsh-ex-label', htmlFor: 'dsh-ex-backup-time' }, t('backupTimeLabel')),
                  h('input', {
                    id: 'dsh-ex-backup-time',
                    'data-testid': 'dsh-ex-backup-time',
                    className: 'dsh-ex-input',
                    type: 'time',
                    value: backupTime,
                    disabled: controlsDisabled || isBackupRunning,
                    onChange: (e) => setBackupTime(e.target.value || '02:00'),
                  }),
                ),
              )
            : null,
          backupSchedule !== 'off'
            ? h('span', { className: 'dsh-ex-hint' }, t('backupSchedulerHint'))
            : null,
          h(
            'div',
            { className: 'dsh-ex-backup-status-box', 'data-testid': 'dsh-ex-backup-status' },
            isBackupRunning
              ? h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  h(
                    'div',
                    { className: 'dsh-ex-backup-status-row' },
                    h(
                      'div',
                      { className: 'dsh-ex-inline' },
                      h(
                        'span',
                        { className: `dsh-ex-pill ${backupStatus?.phase === 'stopping' ? 'dsh-ex-pill-warn' : 'dsh-ex-pill-info'}` },
                        backupStatus?.phase === 'stopping'
                          ? t('backupPhaseStopping')
                          : backupStatus?.phase === 'downloading'
                            ? t('backupPhaseDownloading')
                            : t('backupPhaseScanning'),
                      ),
                      h(
                        'span',
                        { className: 'dsh-ex-hint' },
                        backupStatus?.trigger === 'scheduled' ? t('backupTriggerScheduled') : t('backupTriggerManual'),
                      ),
                    ),
                    backupStatus?.currentFolder
                      ? h('span', { className: 'dsh-ex-hint' }, t('backupFolderProgress', { folder: backupStatus.currentFolder }))
                      : null,
                  ),
                  h(
                    'div',
                    { className: 'dsh-ex-backup-meta' },
                    t('backupProgressSummary', {
                      saved: String(backupStatus?.savedCount ?? 0),
                      skipped: String(backupStatus?.skippedCount ?? 0),
                      failed: String(backupStatus?.failedCount ?? 0),
                    }),
                  ),
                )
              : backupStatus && backupStatus.lastRun
                ? (() => {
                    const lr = backupStatus.lastRun;
                    const outcomeClass = lr.lastOutcome === 'ok'
                      ? 'dsh-ex-pill-allow'
                      : lr.lastOutcome === 'partial'
                        ? 'dsh-ex-pill-warn'
                        : lr.lastOutcome === 'stopped'
                          ? 'dsh-ex-pill-neutral'
                          : 'dsh-ex-pill-deny';
                    const outcomeText = lr.lastOutcome === 'ok'
                      ? t('backupOutcomeOk')
                      : lr.lastOutcome === 'partial'
                        ? t('backupOutcomePartial')
                        : lr.lastOutcome === 'stopped'
                          ? t('backupOutcomeStopped')
                          : lr.lastOutcome === 'denied'
                            ? t('backupOutcomeDenied')
                            : t('backupOutcomeError');
                    return h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                      h(
                        'div',
                        { className: 'dsh-ex-backup-status-row' },
                        h(
                          'div',
                          { className: 'dsh-ex-inline' },
                          h('span', { className: 'dsh-ex-label' }, t('backupLastRunLabel')),
                          h('span', { className: `dsh-ex-pill ${outcomeClass}` }, outcomeText),
                        ),
                      ),
                      h(
                        'div',
                        { className: 'dsh-ex-backup-meta' },
                        t('backupLastRunStats', {
                          time: formatLocalTimestamp(lr.lastRunAt) || '-',
                          trigger: lr.lastTrigger === 'scheduled' ? t('backupTriggerScheduled') : t('backupTriggerManual'),
                          saved: String(lr.savedCount ?? 0),
                          skipped: String(lr.skippedCount ?? 0),
                          failed: String(lr.failedCount ?? 0),
                          size: formatBytes(lr.totalBytes ?? 0),
                        }),
                      ),
                      lr.lastErrorMessage
                        ? h(
                            'div',
                            { className: 'dsh-ex-error-text' },
                            lr.lastErrorCode ? `[${lr.lastErrorCode}] ${lr.lastErrorMessage}` : lr.lastErrorMessage,
                          )
                        : null,
                      lr.nextRetryAt
                        ? h(
                            'div',
                            { className: 'dsh-ex-hint' },
                            t('backupRetryAt', { time: formatLocalTimestamp(lr.nextRetryAt) }),
                          )
                        : null,
                    );
                  })()
                : h('div', { className: 'dsh-ex-hint' }, t('backupNeverRun')),
            !isBackupRunning && backupSchedule !== 'off' && backupStatus?.nextScheduledAt
              ? h(
                  'div',
                  { className: 'dsh-ex-hint' },
                  t('backupNextRun', { time: formatLocalTimestamp(backupStatus.nextScheduledAt) }),
                )
              : null,
          ),
          h(
            'div',
            { className: 'dsh-ex-actions' },
            h(
              'div',
              { className: 'dsh-ex-inline' },
              isBackupRunning
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn dsh-ex-btn-danger',
                      'data-testid': 'dsh-ex-backup-stop-btn',
                      disabled: controlsDisabled || stoppingBackup || backupStatus?.phase === 'stopping',
                      onClick: handleBackupStop,
                    },
                    stoppingBackup || backupStatus?.phase === 'stopping' ? t('backupStoppingBtn') : t('backupStopBtn'),
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn',
                      'data-testid': 'dsh-ex-backup-start-btn',
                      disabled: backupStartDisabled,
                      onClick: handleBackupStart,
                    },
                    startingBackup ? t('backupStartingBtn') : t('backupStartBtn'),
                  ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-ex-btn',
                  'data-testid': 'dsh-ex-backup-view-history-btn',
                  disabled: controlsDisabled,
                  onClick: () => handleSelectTab('backup-history'),
                },
                t('backupViewHistoryBtn'),
              ),
              !isBackupRunning && backupBlockedReasonKey
                ? h('span', { className: 'dsh-ex-hint' }, t(backupBlockedReasonKey))
                : null,
            ),
          ),
          backupFeedback
            ? h(
                'div',
                {
                  role: backupFeedback.tone === 'err' ? 'alert' : 'status',
                  className: `dsh-ex-banner ${backupFeedback.tone === 'ok' ? 'dsh-ex-banner-ok' : backupFeedback.tone === 'warn' ? 'dsh-ex-banner-warn' : 'dsh-ex-banner-err'}`,
                },
                backupFeedback.text,
              )
            : null,
        ),
        // Left Sidebar Shortcut visibility toggle (instant sync across Settings, Plugins, and Sidebar Main Page)
        h(
          'section',
          { className: 'dsh-ex-card' },
          h(
            'div',
            { className: 'dsh-ex-switch-row' },
            h(
              'div',
              { className: 'dsh-ex-switch-info' },
              h(
                'div',
                { className: 'dsh-ex-inline' },
                h('h3', { className: 'dsh-ex-card-title' }, t('sectionInterface')),
                h(
                  'span',
                  { className: `dsh-ex-pill ${showSidebarEntry ? 'dsh-ex-pill-allow' : 'dsh-ex-pill-neutral'}` },
                  showSidebarEntry ? t('sidebarShortcutVisible') : t('sidebarShortcutHidden'),
                ),
              ),
              h('span', { className: 'dsh-ex-label' }, t('sidebarShortcutLabel')),
              h('span', { className: 'dsh-ex-hint' }, t('sidebarShortcutHint')),
            ),
            h(
              'button',
              {
                type: 'button',
                role: 'switch',
                'aria-checked': showSidebarEntry,
                'aria-label': t('sidebarShortcutLabel'),
                className: 'dsh-ex-switch',
                disabled: controlsDisabled || togglingSidebar,
                onClick: handleToggleSidebarShortcut,
              },
              h('span', { className: 'dsh-ex-switch-thumb', 'aria-hidden': true }),
            ),
          ),
        ),
        limits
          ? h(
              'div',
              { className: 'dsh-ex-limits' },
              `${t('limitsTitle')}: ${t('limitsSummary', {
                search: String(limits.max_search_results),
                att: String(limits.max_attachment_mb),
                exportMb: String(limits.max_email_export_mb ?? 50),
                body: String(limits.max_body_chars),
                timeout: String(limits.request_timeout_seconds),
                prefix: String(limits.explicit_prefix),
              })}`,
            )
          : null,
        // Bottom action footer (non-overlapping, with inline feedback & 2-step Reset Policy confirmation)
        h(
          'div',
          { className: 'dsh-ex-footer-bar' },
          feedback && feedback.scope !== 'top'
            ? h(
                'div',
                {
                  role: feedback.tone === 'err' ? 'alert' : 'status',
                  className: `dsh-ex-banner ${feedback.tone === 'ok' ? 'dsh-ex-banner-ok' : feedback.tone === 'warn' ? 'dsh-ex-banner-warn' : 'dsh-ex-banner-err'}`,
                },
                feedback.text,
              )
            : null,
          confirmingReset
            ? h(
                'div',
                { className: 'dsh-ex-banner dsh-ex-banner-warn', role: 'alert' },
                h('span', null, t('resetConfirmText')),
                h(
                  'div',
                  { className: 'dsh-ex-inline' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn dsh-ex-btn-danger',
                      disabled: saving,
                      onClick: handleResetConfirmed,
                    },
                    saving ? t('savingBtn') : t('resetConfirmBtn'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn',
                      disabled: saving,
                      onClick: () => setConfirmingReset(false),
                    },
                    t('cancelChange'),
                  ),
                ),
              )
            : null,
          h(
            'div',
            { className: 'dsh-ex-actions' },
            h(
              'div',
              { className: 'dsh-ex-inline' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-ex-btn dsh-ex-btn-primary',
                    disabled: saveDisabled,
                    onClick: () => handleSave('bottom'),
                  },
                  saving ? t('savingBtn') : t('saveBtn'),
                ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-ex-btn',
                  disabled: controlsDisabled || saving || confirmingReset,
                  onClick: () => setConfirmingReset(true),
                },
                t('resetBtn'),
              ),
            ),
            isDirty
              ? h('span', { className: 'dsh-ex-pill dsh-ex-pill-warn' }, t('unsavedBadge'))
              : null,
          ),
        ),
            ),
      );
    }

    function BundleConfigWrapper(props) {
      if (props && props.view === 'summary') {
        return null;
      }
      return h(ExchangeSettingsPanel, { ...props, hideHeader: true });
    }

    return {
      inject: ['slots', 'locale'],
      __toggleFolderSelection: toggleFolderSelection,
      __sortFolderPaths: sortFolderPaths,
      __getAncestorBlockedPath: getAncestorBlockedPath,
      __isFolderIndeterminate: isFolderIndeterminate,
      __validateClientServerUrl: validateClientServerUrl,
      __validateClientLocalEmail: validateClientLocalEmail,
      __suggestInitialLocalEmail: suggestInitialLocalEmail,
      __formatApiError: formatApiError,
      __formatActivityEntry: formatActivityEntry,
      __matchesMailTrigger: matchesMailTrigger,
      __resolveReleaseModalState: resolveReleaseModalState,
      __getSidebarController() {
        return activeSidebarController;
      },
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, DICTIONARIES),
          'dsh-exchange: runtime locale dictionaries',
        );
        const t = ctx.locale.bind(NS);

        function MailAssistantMainPage(props) {
          const translate = (props && props.t) || t;
          return h(
            'div',
            { className: 'dsh-ex-main-page', 'data-testid': 'dsh-exchange-main-page' },
            h('style', null, STYLES),
            h(
              'div',
              { className: 'dsh-ex-main-scroll' },
              h(
                'div',
                { className: 'dsh-ex-main-content' },
                h(
                  'div',
                  { className: 'dsh-ex-main-topbar' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-ex-btn dsh-ex-back-btn',
                      onClick: () => {
                        const layout = getLayoutService(ctx);
                        if (layout && typeof layout.selectPanel === 'function') {
                          layout.selectPanel(null);
                        }
                      },
                    },
                    translate('backToChatBtn'),
                  ),
                ),
                h(ExchangeSettingsPanel, { ...props, t: translate, hideHeader: false }),
              ),
            ),
          );
        }

        const sidebarController = createSidebarVisibilityController(ctx, t, MailAssistantMainPage);
        activeSidebarController = sidebarController;
        ctx.effect(() => {
          if (typeof fetch === 'function') {
            void fetch('dsh-exchange/api/status', { method: 'GET', cache: 'no-store' })
              .then((resp) => (resp && resp.ok ? readJsonSafely(resp) : null))
              .then((data) => {
                if (data && data.ok) {
                  sidebarController.syncFromServer(data, { fromBoot: true });
                  if (typeof data.pluginVersion === 'string' && data.pluginVersion.trim()) {
                    const ver = data.pluginVersion.trim();
                    const modalState = resolveReleaseModalState({
                      pluginVersion: ver,
                      serverLastSeen: data.ui?.lastSeenVersion,
                      storedLastSeen: readStoredLastSeenVersion(),
                    });
                    if (modalState.shouldShow) {
                      showBootReleaseNotesModal({
                        ctx,
                        t,
                        pluginVersion: ver,
                        previousVersion: modalState.previousVersion,
                        hasAccount: Boolean(
                          data.account?.serverUrl ||
                          data.account?.username ||
                          data.account?.email ||
                          data.account?.localEmail
                        ),
                        releaseNote: data.releaseNote || null,
                      });
                    }
                  }
                }
              })
              .catch(() => {});
          }
          return () => {
            if (activeBootReleaseModalDispose) {
              try {
                activeBootReleaseModalDispose();
              } catch {
                // Ignore modal cleanup errors.
              }
            }
            sidebarController.dispose();
            if (activeSidebarController === sidebarController) {
              activeSidebarController = null;
            }
          };
        }, 'dsh-exchange: top-left sidebar shortcut lifecycle');

        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: SECTION_ID,
              order: 30,
              label: () => t('nav'),
              locale: NS,
            },
            ExchangeSettingsPanel,
          ),
        );

        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register(
            {
              name: 'settings.section.icon',
              id: SECTION_ID,
            },
            MailSvgIcon,
          ),
        );

        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            {
              name: 'plugins.bundle.config',
              key: PKG_ID,
              locale: NS,
            },
            BundleConfigWrapper,
          ),
        );

        ctx.inject(['inputTriggers'], (triggerCtx) => {
          let triggerToken = 'mail';
          let syncedPrefix = false;
          const syncPrefixOnce = async () => {
            if (syncedPrefix || typeof fetch !== 'function') return;
            syncedPrefix = true;
            try {
              const resp = await fetch('dsh-exchange/api/status', { method: 'GET' });
              if (!resp.ok) return;
              const data = await readJsonSafely(resp);
              if (data && data.ok && data.limits && data.limits.explicit_prefix) {
                triggerToken = extractTriggerToken(data.limits.explicit_prefix);
              }
            } catch {
              // Keep default 'mail' when offline or unauthenticated.
            }
          };

          const mailSource = {
            trigger: '@',
            name: 'mail',
            order: -10,
            showGroupTitle: false,
            async candidates(_session, req) {
              if (req && req.quoted) return [];
              await syncPrefixOnce();
              const q = String((req && req.query) || '');
              if (!matchesMailTrigger(q, triggerToken)) return [];
              return [
                {
                  name: triggerToken,
                  label: triggerToken,
                  description: t('triggerDescription'),
                  icon: MailSvgIcon,
                  section: t('triggerSection'),
                },
              ];
            },
            lexicon() {
              return [triggerToken];
            },
            onPick() {
              return { text: `@${triggerToken} ` };
            },
          };
          triggerCtx.effect(
            () => triggerCtx.inputTriggers.registerSource(mailSource),
            'dsh-exchange: @mail input trigger',
          );
        });
      },
    };
  },
});
