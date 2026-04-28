import type { ParsedStatement, CustomCategory, ElectronAPI } from './types.js';

export const api = (): ElectronAPI => (window as unknown as { electronAPI: ElectronAPI }).electronAPI;

export const state = {
  statements: [] as ParsedStatement[],
  currentIdx: -1,
  activeTab: 'dashboard',
  categories: [] as CustomCategory[],
  pendingDeletedCategory: null as { cat: CustomCategory; idx: number; timer: ReturnType<typeof setTimeout> } | null,
  movCurrentPage: 1,
  buscarCurrentPage: 1,
};

export const MOV_PAGE_SIZE = 50;
export const BUSCAR_PAGE_SIZE = 50;
export const chartInstances: Record<string, any> = {};
