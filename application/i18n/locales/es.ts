import { uiLabels } from './es/uiLabels';
import { cloudLoginMessages } from './es/cloudLogin';
import { serverOperationsMessages } from './es/serverOperations';
import { esOrbitMessages } from './es/orbit';
import { esMonitorMessages } from './es/monitor';
import type { Messages } from './types';
import { esCoreMessages } from './es/core';
import { esVaultMessages } from './es/vault';
import { esTerminalMessages } from './es/terminal';
import { esAiMessages } from './es/ai';
import { esSystemManagerMessages } from './es/systemManager';
import { esScriptsMessages } from './es/scripts';

export type { Messages } from './types';

const es: Messages = {
  ...serverOperationsMessages,
  ...esOrbitMessages,
  ...esMonitorMessages,
  ...esCoreMessages,
  ...esVaultMessages,
  ...esTerminalMessages,
  ...esAiMessages,
  ...esSystemManagerMessages,
  ...esScriptsMessages,
  ...cloudLoginMessages,
  ...uiLabels,
};

export default es;