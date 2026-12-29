export type OrbitAIError = 'login' | 'empty' | 'busy' | 'invalid' | 'failed' | 'cancelled' | 'unavailable' | 'privacy' | 'visionDenied' | 'imageUnsupported' | 'imagePrivacy' | 'unsupportedContext';
export type OrbitQuota = { session: string; model: string; remaining: number; available: boolean; screenshotAvailable?: boolean; screenshotProfile?: string };
export type OrbitAnswer = { content: string; model: string; billed: number; remaining: number };
export type OrbitAIRequest =
  | { kind: 'quota'; token: string }
  | { kind: 'chat'; session: string; id: string; text: string; imagePng?: string; explain: boolean; locale: string }
  | { kind: 'cancel'; session: string; id: string };
export type OrbitAIResponse = OrbitQuota | OrbitAnswer | { error: OrbitAIError };
