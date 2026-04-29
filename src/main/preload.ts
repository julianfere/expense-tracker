import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  openPdfDialog: (): Promise<string[] | null> =>
    ipcRenderer.invoke('open-pdf-dialog'),

  parsePdf: (filePath: string): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('parse-pdf', filePath),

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

  aiGetStatus: (): Promise<unknown> =>
    ipcRenderer.invoke('ai-get-status'),

  aiInitialize: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('ai-initialize'),

  aiSuggestCategories: (
    movements: Array<{ descripcion: string; tipo: string }>,
    categories: Array<{ id: string; name: string; patterns: string[] }>
  ): Promise<{ success: boolean; suggestions?: unknown[]; error?: string }> =>
    ipcRenderer.invoke('ai-suggest-categories', movements, categories),

  onAiProgress: (callback: (status: string, progress: number) => void): void => {
    ipcRenderer.on('ai-progress', (_event, data: { status: string; progress: number }) => {
      callback(data.status, data.progress);
    });
  },
});
