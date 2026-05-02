export interface IBankAdapter {
  /** Unique identifier shown to the user (e.g. "santander") */
  readonly id: string;
  /** Human-readable name (e.g. "Santander Argentina") */
  readonly name: string;
  /** Returns true if this adapter recognises the PDF text */
  canParse(text: string): boolean;
  /** Extracts raw text from the buffer (needed for detection before full parse) */
  extractText(buffer: Buffer): Promise<string>;
  /** Full parse — assumes canParse() already returned true */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  parse(buffer: Buffer): Promise<Record<string, any> & { _rawText?: string }>;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const registry: IBankAdapter[] = [];

export function registerAdapter(adapter: IBankAdapter): void {
  registry.push(adapter);
}

export function getAdapters(): IBankAdapter[] {
  return [...registry];
}

export function getAdapterById(id: string): IBankAdapter | undefined {
  return registry.find(a => a.id === id);
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

export interface DetectionResult {
  adapter: IBankAdapter;
  confident: boolean;
}

/**
 * Try to auto-detect the bank from the PDF text.
 * Returns the best match and whether detection was confident,
 * or null if no adapter matched.
 */
export async function detectAdapter(buffer: Buffer): Promise<DetectionResult | null> {
  // Extract text with each adapter until one succeeds (they all use the same
  // underlying lib, but this keeps extraction encapsulated per adapter)
  for (const adapter of registry) {
    let text: string;
    try {
      text = await adapter.extractText(buffer);
    } catch {
      continue;
    }

    if (adapter.canParse(text)) {
      return { adapter, confident: true };
    }
  }

  return null;
}
