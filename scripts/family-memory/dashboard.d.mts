import type { FamilyContext } from './access.mjs';
export type DictionaryDashboard = {
  dictionaries: string[]; dictionary: string | null;
  entries: Array<{ key: string; revision: number; status: string; definition?: string; source?: string;
    author?: string; recordedBy?: string; recordedAt?: string; reason?: string; reviewBy?: string }>;
  proposals: Array<{ id: number; key: string; baseRevision: number; definition: string; author: string; source: string; reason?: string }>;
  access: Array<{ agent: string; name: string; role: string; state: string }>;
};
export function familyMemoryDashboard(scope: FamilyContext, requested?: string | null): DictionaryDashboard;
