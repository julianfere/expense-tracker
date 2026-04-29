import { parentPort } from 'worker_threads';

const SCORE_THRESHOLD = 0.60;
const MODEL_NAME = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';

type InitMessage = { type: 'init'; cacheDir: string; wasmPath: string };
type SuggestMessage = {
  type: 'suggest';
  movements: Array<{ descripcion: string; tipo: string }>;
  categories: Array<{ id: string; name: string; patterns: string[] }>;
};
type WorkerMessage = InitMessage | SuggestMessage;

let extractor: any = null;

function cosineSim(a: number[], b: number[]): number {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function meanPool(tensor: any): number[] {
  const data: number[] = Array.from(tensor.data as Float32Array);
  const [, seqLen, hiddenSize] = tensor.dims as [number, number, number];
  const result = new Array<number>(hiddenSize).fill(0);
  for (let t = 0; t < seqLen; t++) {
    for (let h = 0; h < hiddenSize; h++) {
      result[h] += data[t * hiddenSize + h];
    }
  }
  for (let h = 0; h < hiddenSize; h++) result[h] /= seqLen;
  return result;
}

async function embed(texts: string[]): Promise<number[][]> {
  const out = await extractor(texts, { pooling: 'mean', normalize: true });
  if (out.dims && out.dims.length === 3) {
    // batch output: [batch, seq, hidden]
    const [batchSize, seqLen, hiddenSize] = out.dims as [number, number, number];
    const flat: number[] = Array.from(out.data as Float32Array);
    return Array.from({ length: batchSize }, (_, b) =>
      Array.from({ length: hiddenSize }, (__, h) => flat[b * seqLen * hiddenSize + h])
    );
  }
  // already pooled [batch, hidden]
  const [batchSize, hiddenSize] = out.dims as [number, number];
  const flat: number[] = Array.from(out.data as Float32Array);
  return Array.from({ length: batchSize }, (_, b) =>
    flat.slice(b * hiddenSize, (b + 1) * hiddenSize)
  );
}

// Extract a clean merchant name from a Santander movement description
function extractMerchant(descripcion: string): string {
  // "Compra con tarjeta de debito MERCHANT - tarj nro. 2058"
  const m1 = descripcion.match(/tarjeta de d[eé]bito\s+(.+?)\s*-\s*tarj(?:eta)?\s+nro/i);
  if (m1) {
    // Clean up Mercado Pago asterisk format: "Merpago*taglio" → "taglio"
    const merchant = m1[1].trim();
    const mpMatch = merchant.match(/^(?:merpago|mercadopago)\*(.+)/i);
    if (mpMatch) return mpMatch[1].trim();
    // "Payu*ar*cinemalaplata" → "cinemalaplata"
    const payuMatch = merchant.match(/^payu\*[a-z]{2}\*(.+)/i);
    if (payuMatch) return payuMatch[1].trim();
    return merchant;
  }
  // "Transferencia no gravada A NOMBRE / varios - var / 2 ..."  → skip, not a merchant
  // "Debito debin Id debin ..." → skip
  return descripcion.slice(0, 60).trim();
}

parentPort!.on('message', async (msg: WorkerMessage) => {
  if (msg.type === 'init') {
    try {
      // Use Function constructor so TypeScript (targeting CJS) doesn't rewrite
      // this to require(), which breaks ESM-only packages like @xenova/transformers.
      const dynamicImport = new Function('specifier', 'return import(specifier)');
      const { env, pipeline } = await dynamicImport('@xenova/transformers');
      env.backends.onnx.wasm.wasmPaths = msg.wasmPath;
      env.backends.onnx.wasm.numThreads = 1;
      env.cacheDir = msg.cacheDir;
      env.allowRemoteModels = true;
      env.allowLocalModels = true;

      extractor = await pipeline('feature-extraction', MODEL_NAME, {
        progress_callback: (info: { status: string; progress?: number }) => {
          if (info.status === 'downloading' || info.status === 'progress') {
            parentPort!.postMessage({
              type: 'progress',
              status: `Descargando modelo (${info.status})...`,
              progress: Math.round(info.progress ?? 0),
            });
          } else if (info.status === 'loaded' || info.status === 'done') {
            parentPort!.postMessage({ type: 'progress', status: 'Modelo listo', progress: 100 });
          } else {
            parentPort!.postMessage({
              type: 'progress',
              status: info.status,
              progress: info.progress ?? 0,
            });
          }
        },
      });

      parentPort!.postMessage({ type: 'ready' });
    } catch (err: unknown) {
      parentPort!.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.type === 'suggest') {
    if (!extractor) {
      parentPort!.postMessage({ type: 'suggestions', results: [] });
      return;
    }

    try {
      const { movements, categories } = msg;
      if (categories.length === 0 || movements.length === 0) {
        parentPort!.postMessage({ type: 'suggestions', results: [] });
        return;
      }

      // Build one seed per category anchor: the category name alone, plus each
      // pattern individually. This avoids a single "soup" embedding that shifts
      // toward whichever patterns happen to cluster together.
      type CatAnchor = { catIdx: number; text: string };
      const anchors: CatAnchor[] = [];
      for (let j = 0; j < categories.length; j++) {
        const c = categories[j];
        // Always include the category name as a seed
        anchors.push({ catIdx: j, text: c.name });
        // Add each pattern as its own seed (skip very short ones like single chars)
        for (const p of c.patterns) {
          if (p.trim().length >= 3) anchors.push({ catIdx: j, text: p.trim() });
        }
      }

      // Extract merchant names from descriptions
      const merchantTexts = movements.map(m => extractMerchant(m.descripcion));

      // Embed anchors and merchants separately to keep batch sizes manageable
      const [anchorEmbeds, movEmbeds] = await Promise.all([
        embed(anchors.map(a => a.text)),
        embed(merchantTexts),
      ]);

      type AiSuggestion = { descripcion: string; categoryId: string; score: number };
      const results: AiSuggestion[] = [];

      for (let i = 0; i < movements.length; i++) {
        let bestScore = SCORE_THRESHOLD;
        let bestCatIdx = -1;
        // Score = max similarity across all anchors for each category
        for (let k = 0; k < anchors.length; k++) {
          const score = cosineSim(movEmbeds[i], anchorEmbeds[k]);
          if (score > bestScore) {
            bestScore = score;
            bestCatIdx = anchors[k].catIdx;
          }
        }
        if (bestCatIdx >= 0) {
          results.push({
            descripcion: movements[i].descripcion,
            categoryId: categories[bestCatIdx].id,
            score: parseFloat(bestScore.toFixed(3)),
          });
        }
      }

      parentPort!.postMessage({ type: 'suggestions', results });
    } catch (err: unknown) {
      parentPort!.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }
});
