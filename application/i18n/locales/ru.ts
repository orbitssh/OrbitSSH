import { uiLabels } from './ru/uiLabels';
import { cloudLoginMessages } from './ru/cloudLogin';
import { serverOperationsMessages } from './ru/serverOperations';
import { ruOrbitMessages } from './ru/orbit';
import { ruMonitorMessages } from './ru/monitor';
import type { Messages } from './types';
import { ruCoreMessages } from './ru/core';
import { ruVaultMessages } from './ru/vault';
import { ruTerminalMessages } from './ru/terminal';
import { ruAiMessages } from './ru/ai';
import { ruSystemManagerMessages } from './ru/systemManager';
import { ruScriptsMessages } from './ru/scripts';

export type { Messages } from './types';

const ru: Messages = {
  ...serverOperationsMessages,
  ...ruOrbitMessages,
  ...ruMonitorMessages,
  ...ruCoreMessages,
  ...ruVaultMessages,
  ...ruTerminalMessages,
  ...ruAiMessages,
  ...ruSystemManagerMessages,
  ...ruScriptsMessages,
  ...cloudLoginMessages,
  ...uiLabels,
};

export default ru;
