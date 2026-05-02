import { registerAdapter } from './adapter';
import { SantanderAdapter } from './santander';

registerAdapter(SantanderAdapter);

export { detectAdapter, getAdapters, getAdapterById } from './adapter';
export type { IBankAdapter, DetectionResult } from './adapter';
