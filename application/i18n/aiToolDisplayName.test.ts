import assert from 'node:assert/strict';
import test from 'node:test';
import { formatAiToolDisplayName } from './aiToolDisplayName';
import { enAiMessages } from './locales/en/ai';
import { zhCNAiMessages } from './locales/zh-CN/ai';

const en = (key: string) => enAiMessages[key] ?? key;
const zh = (key: string) => zhCNAiMessages[key] ?? key;

test('labels legacy OpenCode and MCP names without changing the input', () => {
  for (const name of [
    'netcatty-remote-hosts_terminal_execute',
    'netcatty-remote-hosts-terminal_execute',
    'mcp__netcatty-remote-hosts__terminal_execute',
    'mcp__netcatty__terminal_execute',
  ]) {
    assert.equal(formatAiToolDisplayName(name, zh), 'OrbitSSH · 执行终端命令');
    assert.match(name, /netcatty/);
  }
  assert.equal(formatAiToolDisplayName('netcatty-remote-hosts', en), 'OrbitSSH built-in tools');
  assert.equal(formatAiToolDisplayName('netcatty-remote-hosts_sftp_mkdir', zh), 'OrbitSSH · 创建远程目录');
  assert.equal(formatAiToolDisplayName('netcatty-remote-hosts_load_netcatty_tools', zh), 'OrbitSSH · 加载内置工具');
});

test('new built-in operations get a readable fallback without rebranding other providers', () => {
  assert.equal(formatAiToolDisplayName('netcatty-remote-hosts_future_operation', en), 'OrbitSSH · future operation');
  for (const name of [
    'terminal_execute',
    'mcp__another_server__terminal_execute',
    'vendor_netcatty-remote-hosts_terminal_execute',
    'mcp__netcatty-extra__terminal_execute',
    'netcatty-remote-hosts_',
    'netcatty/unknown',
  ]) {
    assert.equal(formatAiToolDisplayName(name, en), name);
  }
});
