// The saved preference is independent of a particular connection's decoder retries.
export type RdpGraphicsPreference = 'clarity' | 'accelerated';
export type RdpAvcMode = 'standard' | 'auto' | '420' | 'off';

export interface RdpGraphicsAttempt {
  preference: RdpGraphicsPreference;
  mode: RdpAvcMode;
}

export function beginRdpGraphics(preference: RdpGraphicsPreference): RdpGraphicsAttempt {
  return { preference, mode: preference === 'accelerated' ? 'auto' : 'standard' };
}

export function retryRdpGraphics(current: RdpGraphicsAttempt): RdpGraphicsAttempt | null {
  if (current.preference !== 'accelerated') return null;
  if (current.mode === 'auto') return { ...current, mode: '420' };
  if (current.mode === '420') return { ...current, mode: 'off' };
  return null;
}
