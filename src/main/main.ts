import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { parsePDF } from './parser';
import { AiCategorizer } from './ai-categorizer';

const aiCategorizer = new AiCategorizer();

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    title: 'ExpenseTrack — Santander',
    icon: path.join(__dirname, '../../assets/icon.ico'),
    show: false,
    frame: false,
    backgroundColor: '#1e1e2e',
  });

  mainWindow.loadFile(path.join(__dirname, '../../dist/renderer/index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------------------------------------------------------------------------
// IPC handlers
// ---------------------------------------------------------------------------

ipcMain.handle('window-minimize', () => { mainWindow?.minimize(); });
ipcMain.handle('window-maximize', () => {
  if (mainWindow?.isMaximized()) mainWindow.unmaximize();
  else mainWindow?.maximize();
});
ipcMain.handle('window-close', () => { mainWindow?.close(); });

ipcMain.handle('open-pdf-dialog', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Seleccionar resúmenes PDF',
    filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths;
});

ipcMain.handle('parse-pdf', async (_event, filePath: string) => {
  try {
    const buffer = fs.readFileSync(filePath);
    const result = await parsePDF(buffer);
    // Write debug dump to userData for inspection
    const debugPath = path.join(app.getPath('userData'), 'debug_parse.json');
    fs.writeFileSync(debugPath, JSON.stringify(result, null, 2), 'utf8');
    console.log('Debug dump written to:', debugPath);
    return { success: true, data: result };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('parse-pdf error:', message);
    return { success: false, error: message };
  }
});

ipcMain.handle('save-statements', async (_event, data: unknown) => {
  try {
    const filePath = path.join(app.getPath('userData'), 'statements.json');
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return { success: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message };
  }
});

ipcMain.handle('load-statements', async () => {
  try {
    const filePath = path.join(app.getPath('userData'), 'statements.json');
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
});

ipcMain.handle('load-categories', async () => {
  try {
    const filePath = path.join(app.getPath('userData'), 'categories.json');
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
});

ipcMain.handle('save-categories', async (_event, data: unknown) => {
  try {
    const filePath = path.join(app.getPath('userData'), 'categories.json');
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return { success: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message };
  }
});

ipcMain.handle('load-fixed-expenses', async () => {
  try {
    const filePath = path.join(app.getPath('userData'), 'fixed-expenses.json');
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
});

ipcMain.handle('save-fixed-expenses', async (_event, data: unknown) => {
  try {
    const filePath = path.join(app.getPath('userData'), 'fixed-expenses.json');
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return { success: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message };
  }
});

ipcMain.handle('ai-get-status', () => {
  return aiCategorizer.getStatus();
});

ipcMain.handle('ai-initialize', async () => {
  try {
    if (!mainWindow) return { success: false, error: 'No hay ventana activa' };
    await aiCategorizer.initialize(mainWindow);
    return { success: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message };
  }
});

ipcMain.handle('ai-suggest-categories', async (
  _event,
  movements: Array<{ descripcion: string; tipo: string }>,
  categories: Array<{ id: string; name: string; patterns: string[] }>
) => {
  try {
    const EXPENSE_TYPES = new Set(['compra_debito', 'compra_exterior', 'debito_automatico', 'egreso_transferencia', 'pago_tarjeta', 'impuesto', 'extraccion', 'otro']);
    const filtered = movements.filter(m => EXPENSE_TYPES.has(m.tipo));
    const suggestions = await aiCategorizer.suggest(filtered, categories);
    return { success: true, suggestions };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message };
  }
});
