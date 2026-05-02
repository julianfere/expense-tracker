import { IBankAdapter } from '../adapter';
import { parsePDF } from './parser';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfParse = require('pdf-parse');

export const SantanderAdapter: IBankAdapter = {
  id: 'santander',
  name: 'Santander Argentina',

  canParse(text: string): boolean {
    return /santander/i.test(text) && /movimientos en pesos/i.test(text);
  },

  async extractText(buffer: Buffer): Promise<string> {
    const data = await pdfParse(buffer);
    return data.text as string;
  },

  async parse(buffer: Buffer) {
    return parsePDF(buffer);
  },
};
