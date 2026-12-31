// Optional singular forms for English UI counts. Only the message template is
// selected here; interpolation still happens exactly once in I18nProvider.
// Never rewrite text supplied by a user, including a host name containing digits.
const singular: Readonly<Record<string, readonly [string, string]>> = {
  'serverBilling.days': ['n', '{n} day'],
  'serverBilling.daysLeft': ['n', 'In {n} day'],
  'serverBilling.overdue': ['n', '{n} day overdue'],
  'serverBilling.deleteHint': ['n', 'Deleting these hosts affects {n} active bill. Past renewal records are kept either way.'],
  'settings.appLock.workspace.hideHours': ['hours', '{hours} hour'],
  'settings.remoteDesktopRecordings.retentionDaysOption': ['days', '{days} day'],
  'settings.remoteDesktopRecordings.storageUsageSummary': ['count', '{count} file · {size}'],
  'settings.system.crashLogs.entries': ['count', '{count} entry'],
  'settings.plugins.market.results': ['count', '{count} plugin'],
  'sftp.itemsCount': ['count', '{count} item'],
  'sftp.transfers.filesCount': ['count', '{count} file'],
  'vault.groups.hostsCount': ['count', '{count} host'],
  'vault.hosts.header.entries': ['count', '{count} entry'],
  'vault.hosts.dragSelectionCount': ['count', '{count} host'],
  'vault.hosts.export.toast.success': ['count', 'Exported {count} host to CSV'],
  'ai.chat.artifact.hostsAdded': ['count', 'Added {count} host'],
  'vault.groups.selectedCount': ['count', '{count} group selected'],
  'keychain.count.items': ['count', '{count} item'],
  'proxyProfiles.count.items': ['count', '{count} item'],
  'orbitTeams.membersCount': ['count', '{count} member'],
  'logs.recording.clipsCount': ['count', '{count} clip'],
  'notes.toolbar.fontsAvailable': ['count', '{count} font available'],
  'history.meta.count': ['count', '{count} command'],
  'snippets.history.subtitle': ['count', '{count} command'],
  'snippets.import.modal.multipleFiles': ['count', '{count} file selected'],
  'scripts.editor.lineCount': ['count', '{count} line'],
  'scripts.running.operationsCount': ['count', '{count} operation'],
  'ai.chat.managerMessagesCount': ['n', '{n} message'],
  'ai.chat.artifact.notesSummary': ['count', '{count} note in Vault'],
  'ai.chat.artifact.hostsSummary': ['count', '{count} host in Vault'],
  'ai.chat.artifact.snippetsSummary': ['count', '{count} snippet in Vault'],
  'ai.chat.artifact.scriptsSummary': ['count', '{count} script in Vault'],
  'ai.chat.artifact.rdActionCount': ['count', '{count} action'],
  'systemManager.overview.cores': ['count', '{{count}} core'],
  'systemManager.k8s.restarts': ['count', '{{count}} restart'],
};

export function selectEnglishCountForm(
  key: string,
  fallback: string,
  values?: Record<string, unknown>,
): string {
  if (!values || !Object.hasOwn(singular, key)) return fallback;
  const [countKey, message] = singular[key];
  const count = values[countKey];
  return count === 1 || count === '1' ? message : fallback;
}
