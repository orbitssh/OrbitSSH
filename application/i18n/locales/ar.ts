import { uiLabels } from './ar/uiLabels';
import { cloudLoginMessages } from './ar/cloudLogin';
import { serverOperationsMessages } from './ar/serverOperations';
import { arOrbitMessages } from './ar/orbit';
import { arMonitorMessages } from './ar/monitor';
import type { Messages } from './types';
import { arCoreMessages } from './ar/core';
import { arVaultMessages } from './ar/vault';
import { arTerminalMessages } from './ar/terminal';
import { arAiMessages } from './ar/ai';
import { arSystemManagerMessages } from './ar/systemManager';
import { arScriptsMessages } from './ar/scripts';

export type { Messages } from './types';

const ar: Messages = {
  ...serverOperationsMessages,
  ...arOrbitMessages,
  ...arMonitorMessages,
  ...arCoreMessages,
  ...arVaultMessages,
  ...arTerminalMessages,
  ...arAiMessages,
  ...arSystemManagerMessages,
  ...arScriptsMessages,
  ...cloudLoginMessages,
  ...uiLabels,
};

export default ar;
