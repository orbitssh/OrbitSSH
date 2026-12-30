import { uiLabels } from './zh-TW/uiLabels';
import { cloudLoginMessages } from './zh-TW/cloudLogin';
import { serverOperationsMessages } from './zh-TW/serverOperations';
import { zhTWOrbitMessages } from './zh-TW/orbit';
import { zhTWMonitorMessages } from './zh-TW/monitor';
import type { Messages } from './types';
import { zhTWCoreMessages } from './zh-TW/core';
import { zhTWVaultMessages } from './zh-TW/vault';
import { zhTWTerminalMessages } from './zh-TW/terminal';
import { zhTWAiMessages } from './zh-TW/ai';
import { zhTwSystemManagerMessages } from './zh-TW/systemManager';
import { zhTWScriptsMessages } from './zh-TW/scripts';

export type { Messages } from './types';

const zhTW: Messages = {
  ...serverOperationsMessages,
  ...zhTWOrbitMessages,
  ...zhTWMonitorMessages,
  ...zhTWCoreMessages,
  ...zhTWVaultMessages,
  ...zhTWTerminalMessages,
  ...zhTWAiMessages,
  ...zhTwSystemManagerMessages,
  ...zhTWScriptsMessages,
  ...cloudLoginMessages,
  ...uiLabels,
};

export default zhTW;
