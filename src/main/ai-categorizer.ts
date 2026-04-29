import { Worker } from 'worker_threads';
import * as path from 'path';
import { app, BrowserWindow } from 'electron';

export interface AiSuggestion {
  descripcion: string;
  categoryId: string;
  score: number;
}

export interface AiStatus {
  ready: boolean;
  loading: boolean;
  error: string | null;
  modelCached: boolean;
}

export class AiCategorizer {
  private worker: Worker | null = null;
  private status: AiStatus = { ready: false, loading: false, error: null, modelCached: false };
  private pendingSuggest: { resolve: (r: AiSuggestion[]) => void; reject: (e: Error) => void } | null = null;
  private pendingInit: { resolve: () => void; reject: (e: Error) => void } | null = null;
  private mainWindow: BrowserWindow | null = null;

  getStatus(): AiStatus {
    return { ...this.status };
  }

  async initialize(win: BrowserWindow): Promise<void> {
    if (this.status.ready) return;
    if (this.status.loading) {
      // Already in progress — wait for it
      return new Promise<void>((resolve, reject) => {
        this.pendingInit = { resolve, reject };
      });
    }

    this.mainWindow = win;
    this.status = { ...this.status, loading: true, error: null };

    const workerPath = path.join(__dirname, 'ai-worker.js');
    const cacheDir = path.join(app.getPath('userData'), 'ai-models');
    const wasmPath = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'onnxruntime-web', 'dist') + path.sep
      : path.join(__dirname, '..', '..', 'node_modules', 'onnxruntime-web', 'dist') + path.sep;

    this.worker = new Worker(workerPath);

    return new Promise<void>((resolve, reject) => {
      this.pendingInit = { resolve, reject };

      this.worker!.on('message', (msg: any) => {
        if (msg.type === 'ready') {
          this.status = { ready: true, loading: false, error: null, modelCached: true };
          const pi = this.pendingInit;
          this.pendingInit = null;
          pi?.resolve();
        } else if (msg.type === 'error') {
          this.status = { ...this.status, loading: false, error: msg.message };
          const pi = this.pendingInit;
          this.pendingInit = null;
          pi?.reject(new Error(msg.message));
          const ps = this.pendingSuggest;
          this.pendingSuggest = null;
          ps?.reject(new Error(msg.message));
        } else if (msg.type === 'progress') {
          this.mainWindow?.webContents.send('ai-progress', {
            status: msg.status,
            progress: msg.progress,
          });
        } else if (msg.type === 'suggestions') {
          const ps = this.pendingSuggest;
          this.pendingSuggest = null;
          ps?.resolve(msg.results);
        }
      });

      this.worker!.on('error', (err) => {
        this.status = { ...this.status, loading: false, error: err.message };
        const pi = this.pendingInit;
        this.pendingInit = null;
        pi?.reject(err);
        const ps = this.pendingSuggest;
        this.pendingSuggest = null;
        ps?.reject(err);
      });

      this.worker!.postMessage({ type: 'init', cacheDir, wasmPath });
    });
  }

  async suggest(
    movements: Array<{ descripcion: string; tipo: string }>,
    categories: Array<{ id: string; name: string; patterns: string[] }>
  ): Promise<AiSuggestion[]> {
    if (!this.worker || !this.status.ready) return [];
    return new Promise<AiSuggestion[]>((resolve, reject) => {
      this.pendingSuggest = { resolve, reject };
      this.worker!.postMessage({ type: 'suggest', movements, categories });
    });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.status = { ready: false, loading: false, error: null, modelCached: false };
  }
}
