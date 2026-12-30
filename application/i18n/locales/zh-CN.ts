import { uiLabels } from './zh-CN/uiLabels';
import { cloudLoginMessages } from './zh-CN/cloudLogin';
import { serverOperationsMessages } from './zh-CN/serverOperations';
import { zhCNMonitorMessages } from './zh-CN/monitor';
import type { Messages } from './types';
import { zhCNCoreMessages } from './zh-CN/core';
import { zhCNVaultMessages } from './zh-CN/vault';
import { zhCNTerminalMessages } from './zh-CN/terminal';
import { zhCNAiMessages } from './zh-CN/ai';
import { zhCnSystemManagerMessages } from './zh-CN/systemManager';
import { zhCNScriptsMessages } from './zh-CN/scripts';

export type { Messages } from './types';

const zhCN: Messages = {
  ...serverOperationsMessages,
  ...zhCNMonitorMessages,
  ...zhCNCoreMessages,
  ...zhCNVaultMessages,
  ...zhCNTerminalMessages,
  ...zhCNAiMessages,
  ...zhCnSystemManagerMessages,
  ...zhCNScriptsMessages,
  ...cloudLoginMessages,
  ...uiLabels,
};

export default zhCN;
