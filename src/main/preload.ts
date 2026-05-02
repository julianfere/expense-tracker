import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  openPdfDialog: (): Promise<string[] | null> =>
    ipcRenderer.invoke('open-pdf-dialog'),

  parsePdf: (
    filePath: string,
    bankId?: string,
  ): Promise<{
    success: boolean;
    data?: unknown;
    error?: string;
    bankId?: string;
    needsManualSelection?: boolean;
    availableBanks?: { id: string; name: string }[];
  }> => ipcRenderer.invoke('parse-pdf', filePath, bankId),

  saveStatements: (data: unknown): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('save-statements', data),

  loadStatements: (): Promise<unknown[]> =>
    ipcRenderer.invoke('load-statements'),

  loadCategories: (): Promise<unknown[]> =>
    ipcRenderer.invoke('load-categories'),

  saveCategories: (data: unknown): Promise<{ success: boolean }> =>
    ipcRenderer.invoke('save-categories', data),

  loadFixedExpenses: (): Promise<unknown[]> =>
    ipcRenderer.invoke('load-fixed-expenses'),

  saveFixedExpenses: (data: unknown): Promise<{ success: boolean }> =>
    ipcRenderer.invoke('save-fixed-expenses', data),

  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowMaximize: () => ipcRenderer.invoke('window-maximize'),
  windowClose: () => ipcRenderer.invoke('window-close'),
});
