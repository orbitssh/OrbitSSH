/** Render legacy built-in MCP names without changing any tool or permission IDs. */
type Translate = (
  key: string,
  values?: Record<string, string | number | boolean | null | undefined>,
) => string;

const BUILT_IN_TOOL = /^(?:(?:mcp__netcatty(?:-remote-hosts)?__)|(?:netcatty-remote-hosts[_-]))([a-z][a-z0-9_-]*)$/i;

const operations = new Map<string, string>([
  ['terminal_execute', 'terminalExecute'],
  ['terminal_start', 'terminalStart'],
  ['terminal_poll', 'terminalPoll'],
  ['terminal_stop', 'terminalStop'],
  ['terminal_read_context', 'terminalRead'],
  ['load_netcatty_tools', 'loadTools'],
  ['get_environment', 'getEnvironment'],
  ['host_open', 'openHost'],
  ['sftp_mkdir', 'makeDirectory'],
  ['sftp_list', 'listFiles'],
  ['sftp_upload', 'uploadFile'],
  ['sftp_download', 'downloadFile'],
  ['portforward_rules_list', 'listForwardRules'],
  ['portforward_rules_create', 'createForwardRule'],
]);

export function formatAiToolDisplayName(name: string, t: Translate): string {
  if (/^netcatty-remote-hosts$/i.test(name)) return t('ai.toolDisplay.builtIn');
  const tool = BUILT_IN_TOOL.exec(name)?.[1]?.toLowerCase();
  if (!tool) return name;

  const operation = operations.get(tool);
  if (operation) return `OrbitSSH · ${t(`ai.toolDisplay.${operation}`)}`;

  // Keep new operations distinguishable, without copying the vendor prefix back
  // into the label. Arbitrary third-party names never enter this branch.
  const readable = tool.split(/[_-]+/).filter((part) => part && part !== 'netcatty').join(' ');
  return readable ? `OrbitSSH · ${readable}` : t('ai.toolDisplay.builtIn');
}
