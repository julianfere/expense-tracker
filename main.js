const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const parser = require('./src/parser');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    titleBarStyle: 'default',
    title: 'ExpenseTrack — Santander'
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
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

// IPC: open PDF file dialog
ipcMain.handle('open-pdf-dialog', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Seleccionar resumen PDF',
    filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// IPC: parse PDF
ipcMain.handle('parse-pdf', async (_event, filePath) => {
  try {
    const buffer = fs.readFileSync(filePath);
    const result = await parser.parsePDF(buffer);
    return { success: true, data: result };
  } catch (err) {
    console.error('parse-pdf error:', err);
    return { success: false, error: err.message };
  }
});

// IPC: save statements to userData
ipcMain.handle('save-statements', async (_event, data) => {
  try {
    const filePath = path.join(app.getPath('userData'), 'statements.json');
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// IPC: load statements from userData
ipcMain.handle('load-statements', async () => {
  try {
    const filePath = path.join(app.getPath('userData'), 'statements.json');
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    return [];
  }
});
