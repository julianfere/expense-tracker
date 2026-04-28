/**
 * copy-assets.js — Copies static files from src/renderer to dist/renderer.
 * Runs after tsc to ensure HTML and CSS are available alongside compiled JS.
 */
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'src', 'renderer');
const dst = path.join(__dirname, '..', 'dist', 'renderer');

const files = ['index.html', 'styles.css'];

if (!fs.existsSync(dst)) fs.mkdirSync(dst, { recursive: true });

for (const file of files) {
  const srcFile = path.join(src, file);
  const dstFile = path.join(dst, file);
  if (fs.existsSync(srcFile)) {
    fs.copyFileSync(srcFile, dstFile);
    console.log(`Copied ${file} → dist/renderer/`);
  }
}
