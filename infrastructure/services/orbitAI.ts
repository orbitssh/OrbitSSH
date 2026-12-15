import type { OrbitAIRequest, OrbitAIResponse } from '../../domain/orbitAI';
import { netcattyBridge } from './netcattyBridge';

export async function requestOrbitAI(input: OrbitAIRequest): Promise<OrbitAIResponse> {
  try {
    return await netcattyBridge.get()?.orbitAI?.(input) ?? { error: 'unavailable' };
  } catch {
    return { error: 'failed' };
  }
}
