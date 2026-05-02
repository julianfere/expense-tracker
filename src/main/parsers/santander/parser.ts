/**
 * parser.ts — Runs in the Electron main process (Node.js context).
 * Parses Santander Argentina bank statement PDFs.
 *
 * Real PDF text format from pdf-parse:
 * - Fecha+comprobante are concatenated: "27/02/266613Debito automatico"
 * - Two amounts are concatenated: "-$ 9.950,00$ 116.203,34"
 * - Saldo on cover page is split across lines: "105.516\n0\n57\n00"
 * - Debit purchases: "02/03/26016233855Merpago*lano$ 6.500,00"
 *   (sometimes date is on its own line before comprobante+rest)
 * - Credit consumos: "18/03/26603773Claude.ai subscr in1tcioybusd 100,00U$S 100,00"
 * - Category totals: "Pagos\n30,45%\nTotal\n$ 367.919,99"
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfParse = require('pdf-parse');

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Period {
  desde: string | null;
  hasta: string | null;
  label: string;
}

export interface Saldo {
  initial: number;
  final: number;
}

export interface Category {
  nombre: string;
  porcentaje: number;
  monto: number;
}

export interface CategoryTotals {
  total: number;
  categories: Category[];
}

export type MovementType =
  | 'saldo_inicial'
  | 'compra_debito'
  | 'compra_exterior'
  | 'ingreso_transferencia'
  | 'egreso_transferencia'
  | 'ingreso_sueldo'
  | 'debito_automatico'
  | 'pago_tarjeta'
  | 'impuesto'
  | 'interes'
  | 'extraccion'
  | 'otro';

export interface Movement {
  fecha: string;
  comprobante: string;
  descripcion: string;
  importe: number;
  saldo: number;
  tipo: MovementType;
}

export interface DebitPurchase {
  fecha: string;
  comprobante: string;
  establecimiento: string;
  importe: number;
}

export interface CreditConsumo {
  fecha: string;
  comprobante: string;
  descripcion: string;
  cuota: string;
  importe_pesos: number | null;
  importe_dolares: number | null;
}

export interface CreditCard {
  titular: string;
  tarjetaTerminaEn: string;
  tipo: string;
  montoPagar: number | null;
  vencimiento: string | null;
  consumos: CreditConsumo[];
}

export interface ParsedStatement {
  period: Period;
  saldo: Saldo;
  categoryTotals: CategoryTotals;
  movements: Movement[];
  debitPurchases: DebitPurchase[];
  creditCards: CreditCard[];
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function parsePDF(buffer: Buffer): Promise<ParsedStatement & { _rawText?: string }> {
  const data = await pdfParse(buffer);
  const text: string = data.text;

  return {
    period: parsePeriod(text),
    saldo: parseSaldo(text),
    categoryTotals: parseCategoryTotals(text),
    movements: parseMovements(text),
    debitPurchases: parseDebitPurchases(text),
    creditCards: parseCreditCards(text),
    _rawText: text,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Parse an Argentine currency string into a float.
 * Handles: "$ 1.208.294,20", "-$ 81.234,00", "1.208.294,20"
 */
export function parseArgentineNumber(str: string | undefined | null): number {
  if (!str) return NaN;
  const s = str
    .replace(/\$/g, '')
    .replace(/\s/g, '')
    .replace(/\./g, '')   // remove thousands dots
    .replace(',', '.');    // decimal comma → dot
  const negative = s.startsWith('-');
  const clean = s.replace('-', '');
  const value = parseFloat(clean);
  return isNaN(value) ? NaN : (negative ? -value : value);
}

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

function dateToLabel(dateStr: string): string {
  const parts = dateStr.split('/');
  if (parts.length < 3) return dateStr;
  const month = parseInt(parts[1], 10);
  const year = parts[2].length === 2 ? '20' + parts[2] : parts[2];
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

/** Match a date at the START of a string: DD/MM/YY (8 chars exactly) */
const DATE_RE = /^(\d{2}\/\d{2}\/\d{2})/;

function extractDate(str: string): string | null {
  const m = str.match(DATE_RE);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// parsePeriod
// ---------------------------------------------------------------------------

function parsePeriod(text: string): Period {
  const desdeMatch = text.match(/Desde[:\s]+(\d{2}\/\d{2}\/\d{2,4})/i);
  const hastaMatch = text.match(/Hasta[:\s]+(\d{2}\/\d{2}\/\d{2,4})/i);

  const desde = desdeMatch ? desdeMatch[1] : null;
  const hasta = hastaMatch ? hastaMatch[1] : null;
  const label = hasta ? dateToLabel(hasta) : desde ? dateToLabel(desde) : '';

  return { desde, hasta, label };
}

// ---------------------------------------------------------------------------
// parseSaldo
// ---------------------------------------------------------------------------

function parseSaldo(text: string): Saldo {
  // Cover page saldo is split: "Saldo total al 26/03/26*\n$\nU$S\n105.516\n0\n57\n00"
  // Pattern: $ sign on its own line, then "integer_part\n0\ndecimals\n00"
  // Actually it's: integer (e.g. "105.516") \n integer2 (e.g. "0") \n cents1 \n cents2
  // The actual value is: 105.516,57 → "105.516" + "57" as the cents
  // Looking at it: "105.516\n0\n57\n00" → first number is pesos integer part, third line is cents

  let final = 0;
  let initial = 0;

  // Find the saldo total line in the movements section: "Saldo total $ X,XX"
  // In the movements section it appears as: " Saldo total $ 105.516,57"
  const saldoTotalMovMatch = text.match(/\bSaldo total\s*\$\s*([\d.,]+)/i);
  if (saldoTotalMovMatch) {
    final = parseArgentineNumber(saldoTotalMovMatch[1]);
  }

  // Fallback: parse the fragmented cover page format
  // "Saldo total al DD/MM/YY*\n$\nU$S\nINTEGER\n0\nCENTS\n00"
  if (isNaN(final) || final === 0) {
    const coverMatch = text.match(/Saldo total al[\s\S]{1,30}\$\nU\$S\n([\d.]+)\n\d+\n(\d+)\n\d+/);
    if (coverMatch) {
      final = parseArgentineNumber(coverMatch[1] + ',' + coverMatch[2]);
    }
  }

  // Saldo inicial: in movements section as "DD/MM/YYSaldo Inicial $ X,XX$ Y,YY$ Z,ZZ"
  const saldoInicialMatch = text.match(/Saldo Inicial\s*\$\s*([\d.,]+)/i);
  if (saldoInicialMatch) {
    initial = parseArgentineNumber(saldoInicialMatch[1]);
  }

  return {
    initial: isNaN(initial) ? 0 : initial,
    final: isNaN(final) ? 0 : final,
  };
}

// ---------------------------------------------------------------------------
// parseCategoryTotals
// ---------------------------------------------------------------------------

function parseCategoryTotals(text: string): CategoryTotals {
  const categories: Category[] = [];

  // Real format (each item spans 4 lines):
  // "Pagos\n30,45%\nTotal\n$ 367.919,99"
  const sectionMatch = text.match(/As[íi]\s+usaste\s+tu\s+dinero([\s\S]*?)(?:\* Salvo error|Tarjeta Santander|$)/i);
  const section = sectionMatch ? sectionMatch[0] : text;

  const totalMatch = section.match(/Total[:\s]*\$\s*([\d.,]+)/i);
  const total = totalMatch ? parseArgentineNumber(totalMatch[1]) : 0;

  // Split into lines and scan for the 4-line pattern
  const lines = section.split('\n').map(l => l.trim());

  const catNames = ['Pagos', 'Compras', 'Transferencias', 'Débitos automáticos', 'Debitos automaticos', 'Impuestos', 'Otros', 'Extracciones', 'Acreditaciones'];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isCatName = catNames.some(c => line.toLowerCase() === c.toLowerCase());
    if (!isCatName) continue;

    // Next lines: "30,45%" then "Total" then "$ 367.919,99"
    let pctLine = '';
    let amtLine = '';
    for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
      if (!pctLine && /^\d+[.,]\d+%$/.test(lines[j])) {
        pctLine = lines[j];
      } else if (pctLine && !amtLine && /^\$\s*[\d.,]+$/.test(lines[j])) {
        amtLine = lines[j];
        break;
      }
    }

    if (pctLine && amtLine) {
      categories.push({
        nombre: line,
        porcentaje: parseFloat(pctLine.replace('%', '').replace(',', '.')),
        monto: parseArgentineNumber(amtLine),
      });
    }
  }

  return { total: isNaN(total) ? 0 : total, categories };
}

// ---------------------------------------------------------------------------
// parseMovements
// ---------------------------------------------------------------------------

export function parseMovements(text: string): Movement[] {
  const movements: Movement[] = [];

  // Locate the "Movimientos en pesos" section
  const startIdx = text.search(/Movimientos en pesos/i);
  if (startIdx === -1) return movements;

  // End at "Así usaste tu dinero" or "Movimientos en dólares"
  let endIdx = text.search(/As[íi]\s+usaste\s+tu\s+dinero/i);
  if (endIdx === -1 || endIdx <= startIdx) {
    endIdx = text.search(/Movimientos en d[oó]lares/i);
  }
  if (endIdx === -1 || endIdx <= startIdx) endIdx = text.length;

  const section = text.slice(startIdx, endIdx);
  const lines = section.split('\n').map(l => l.trim()).filter(Boolean);

  // Real format per entry (spans 3 lines):
  // Line 1: "DD/MM/YYCOMPROBANTEDescripcion tipo"  (or "DD/MM/YYSaldo Inicial $ X$ Y$ Z")
  // Line 2: "Detalle segunda linea"
  // Line 3: "-$ importe$ saldo"   (two amounts concatenated)
  //
  // The date is always 8 chars: DD/MM/YY
  // Comprobante is digits immediately after the date (variable length)
  // Amounts line: matches "-?$ X,XX$ Y,YY" at the end of a line

  // Amount pattern: one or two amounts followed by optional trailing junk
  // (pdf-parse sometimes appends "SuperCuenta", "Infinity Gold", "Saldo total...", etc.)
  // "-$ 81.234,00$ 126.153,34" or "$ 848.300,00$ 914.792,50"
  const AMOUNTS_RE = /(-?\$\s*[\d.,]+)(\$\s*[\d.,]+)(?:\s.*)?$/;
  const SINGLE_AMOUNT_RE = /(-?\$\s*[\d.,]+)(?:\s.*)?$/;
  // Three amounts (Saldo Inicial: sueldo + corriente + saldo)
  const THREE_AMOUNTS_RE = /(\$\s*[\d.,]+)(\$\s*[\d.,]+)(\$\s*[\d.,]+)(?:\s.*)?$/;

  // Entry starts with a date (8 chars)
  const ENTRY_START_RE = /^(\d{2}\/\d{2}\/\d{2})(\d*)(.*)/;
  const PAGE_NUM_RE = /^\d+\s*-\s*\d+$/;
  const HEADER_RE = /^(Fecha|Comprobante|Movimiento|Cuenta sueldo|Cuenta Corriente|Saldo en cuenta|Movimientos en pesos)/i;

  interface Acc {
    fecha: string;
    comprobante: string;
    lines: string[];
  }

  let current: Acc | null = null;

  function flush(): void {
    if (!current || current.lines.length === 0) return;

    const allText = current.lines.join(' ');

    // Extract amounts from the last "line" that has amounts
    let importe = 0;
    let saldo = 0;
    let descText = allText;

    // Try 3-amount pattern first (Saldo Inicial)
    const threeM = allText.match(THREE_AMOUNTS_RE);
    if (threeM && allText.includes('Saldo Inicial')) {
      importe = parseArgentineNumber(threeM[1]);
      saldo = parseArgentineNumber(threeM[3]);
      descText = allText.replace(THREE_AMOUNTS_RE, '').trim();
    } else {
      // Try two amounts pattern
      const twoM = allText.match(AMOUNTS_RE);
      if (twoM) {
        importe = parseArgentineNumber(twoM[1]);
        saldo = parseArgentineNumber(twoM[2]);
        descText = allText.replace(AMOUNTS_RE, '').trim();
      } else {
        // Single amount
        const oneM = allText.match(SINGLE_AMOUNT_RE);
        if (oneM) {
          saldo = parseArgentineNumber(oneM[1]);
          descText = allText.replace(SINGLE_AMOUNT_RE, '').trim();
        }
      }
    }

    // Remove date and comprobante from description
    descText = descText
      .replace(/^\d{2}\/\d{2}\/\d{2}\s*/, '')
      .replace(new RegExp('^' + current.comprobante + '\\s*'), '')
      .replace(/\s+/g, ' ')
      .trim();

    if (descText || importe !== 0 || saldo !== 0) {
      movements.push({
        fecha: current.fecha,
        comprobante: current.comprobante,
        descripcion: descText,
        importe: isNaN(importe) ? 0 : importe,
        saldo: isNaN(saldo) ? 0 : saldo,
        tipo: classifyMovement(descText),
      });
    }

    current = null;
  }

  for (const line of lines) {
    if (HEADER_RE.test(line)) continue;
    if (PAGE_NUM_RE.test(line)) continue;

    const entryMatch = line.match(ENTRY_START_RE);
    if (entryMatch) {
      flush();
      const fecha = entryMatch[1];
      const comp = entryMatch[2] || '';
      const rest = entryMatch[3] || '';
      current = { fecha, comprobante: comp, lines: [comp + rest] };
    } else if (current) {
      current.lines.push(line);
    }
  }

  flush();

  return movements.filter(m =>
    m.tipo !== 'saldo_inicial' || true // keep all including saldo_inicial
  ).filter(m => m.descripcion || m.importe !== 0);
}

// ---------------------------------------------------------------------------
// classifyMovement
// ---------------------------------------------------------------------------

function classifyMovement(desc: string): MovementType {
  const d = desc.toLowerCase();
  if (/saldo inicial/i.test(d)) return 'saldo_inicial';
  if (/compra con tarjeta de debito|compra con tarj/i.test(d)) return 'compra_debito';
  if (/compra en el exterior/i.test(d)) return 'compra_exterior';
  if (/transferencia recibida|transf recibida|cvu mismo titular/i.test(d)) return 'ingreso_transferencia';
  if (/transferencia inmediata|transferencia no gravada|transf enviada/i.test(d)) return 'egreso_transferencia';
  if (/pago haberes|interbanking/i.test(d)) return 'ingreso_sueldo';
  if (/debito automatico|debito debin/i.test(d)) return 'debito_automatico';
  if (/pago tarjeta de credito|pago tarj/i.test(d)) return 'pago_tarjeta';
  if (/percep|iva rg|iibb|impuesto/i.test(d)) return 'impuesto';
  if (/pago interes|interes por saldo/i.test(d)) return 'interes';
  if (/extraccion|cajero/i.test(d)) return 'extraccion';
  return 'otro';
}

// ---------------------------------------------------------------------------
// parseDebitPurchases
// ---------------------------------------------------------------------------

export function parseDebitPurchases(text: string): DebitPurchase[] {
  const purchases: DebitPurchase[] = [];

  // Real format: "02/03/26016233855Merpago*lano$ 6.500,00"
  // Sometimes date is on its own line: "02/03/26\n021887184Shell 131 y 60$ 9.950,00"

  const startIdx = text.search(/Tarjeta de débito[\s\S]{0,100}Compras\n/i);
  if (startIdx === -1) return purchases;

  let endIdx = text.search(/Monto total/i);
  if (endIdx === -1 || endIdx <= startIdx) endIdx = startIdx + 5000;

  const section = text.slice(startIdx, endIdx);
  const lines = section.split('\n').map(l => l.trim()).filter(Boolean);

  // Pattern: DD/MM/YY + comprobante (digits) + establishment + $ amount
  // All on one line, or date alone then rest on next line
  const FULL_LINE_RE = /^(\d{2}\/\d{2}\/\d{2})(\d{6,9})(.*?)\$\s*([\d.,]+)\s*$/;
  const COMP_ONLY_RE = /^(\d{2}\/\d{2}\/\d{2})(\d{6,9})\s*$/;
  const REST_RE = /^(.*?)\$\s*([\d.,]+)\s*$/;
  const DATE_ONLY_RE = /^(\d{2}\/\d{2}\/\d{2})\s*$/;

  let pendingDate = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Skip headers and page numbers
    if (/^(Fecha|Comprobante|Establecimiento|Importe|Compras)/i.test(line)) continue;
    if (/^\d+\s*-\s*\d+$/.test(line)) continue;

    // Full line: date + comprobante + establishment + amount
    const fullM = line.match(FULL_LINE_RE);
    if (fullM) {
      purchases.push({
        fecha: fullM[1],
        comprobante: fullM[2],
        establecimiento: fullM[3].trim(),
        importe: parseArgentineNumber(fullM[4]),
      });
      pendingDate = fullM[1];
      continue;
    }

    // Date + comprobante only (establishment on next line)
    const compOnlyM = line.match(COMP_ONLY_RE);
    if (compOnlyM) {
      pendingDate = compOnlyM[1];
      const nextLine = lines[i + 1] || '';
      const restM = nextLine.match(REST_RE);
      if (restM) {
        purchases.push({
          fecha: compOnlyM[1],
          comprobante: compOnlyM[2],
          establecimiento: restM[1].trim(),
          importe: parseArgentineNumber(restM[2]),
        });
        i++;
      }
      continue;
    }

    // Date only on its own line (next line has comprobante + rest)
    const dateOnlyM = line.match(DATE_ONLY_RE);
    if (dateOnlyM) {
      pendingDate = dateOnlyM[1];
      const nextLine = lines[i + 1] || '';
      const nextFullM = nextLine.match(/^(\d{6,9})(.*?)\$\s*([\d.,]+)\s*$/);
      if (nextFullM) {
        purchases.push({
          fecha: pendingDate,
          comprobante: nextFullM[1],
          establecimiento: nextFullM[2].trim(),
          importe: parseArgentineNumber(nextFullM[3]),
        });
        i++;
      }
      continue;
    }
  }

  return purchases;
}

// ---------------------------------------------------------------------------
// parseCreditCards
// ---------------------------------------------------------------------------

export function parseCreditCards(text: string): CreditCard[] {
  const cards: CreditCard[] = [];

  // Real format for consumos:
  // "18/03/26603773Claude.ai subscr in1tcioybusd 100,00U$S 100,00"
  // "07/11/25150066891561/df entertainm 05 de 06$ 63.250,00"
  //
  // Card info: "Tarjeta Santander\nVisa crédito\n..." or "American Express crédito"
  // Vencimiento: "26/03/2608/04/26" → cierre + vencimiento concatenated
  // Monto a pagar: fragmented "$U$S\n43.473100\n9000"

  // Find all "Total consumos de NAME | Tarjeta terminada en XXXX" blocks
  const CARD_BLOCK_RE = /Total consumos de ([^\|]+)\|\s*Tarjeta terminada en (\d+)([\s\S]*?)(?=Total consumos de|Impuestos\nFechaDescripción|$)/gi;

  let cardMatch: RegExpExecArray | null;
  while ((cardMatch = CARD_BLOCK_RE.exec(text)) !== null) {
    const holder = cardMatch[1].trim();
    const cardEnd = cardMatch[2].trim();
    const sectionText = cardMatch[3];

    const consumos: CreditConsumo[] = [];
    const lines = sectionText.split('\n').map(l => l.trim()).filter(Boolean);

    // Real format: "18/03/26603773Claude.ai subscr in1tcioybusd 100,00U$S 100,00"
    // Date (8) + comprobante (6) + description + amount
    const CONSUMO_RE = /^(\d{2}\/\d{2}\/\d{2})(\d{6})(.*?)(?:(\d+\s+de\s+\d+)\s*)?(?:(-?\$\s*[\d.,]+)|(U\$S\s*[\d.,]+))\s*(?:(U\$S\s*[\d.,]+))?$/;

    for (const line of lines) {
      if (/^(Fecha|Comprobante|Descripci[oó]n|Cuota|Pesos|D[oó]lares)/i.test(line)) continue;
      if (!/^\d{2}\/\d{2}\/\d{2}/.test(line)) continue;

      const m = line.match(CONSUMO_RE);
      if (m) {
        const descRaw = m[3] || '';
        const cuota = m[4] || '';

        // Clean cuota from description
        let desc = descRaw.replace(cuota, '').trim();

        // Also handle amount-in-description like "in1tcioybusd 100,00" — the 100,00 is the USD value embedded
        // Remove trailing number that looks like a dollar amount
        desc = desc.replace(/\s+[\d.,]+$/, '').trim();

        const pesoStr = m[5] || null;
        const usdStr1 = m[6] || null;
        const usdStr2 = m[7] || null;
        const usdStr = usdStr2 || usdStr1;

        consumos.push({
          fecha: m[1],
          comprobante: m[2],
          descripcion: desc,
          cuota: cuota.trim(),
          importe_pesos: pesoStr ? parseArgentineNumber(pesoStr) : null,
          importe_dolares: usdStr ? parseArgentineNumber(usdStr.replace(/U\$S\s*/i, '')) : null,
        });
      }
    }

    // Find card type (Visa / American Express) near this card section
    const searchStart = text.lastIndexOf('Tarjeta Santander', cardMatch.index);
    const vicinity = searchStart >= 0 ? text.slice(searchStart, searchStart + 200) : '';
    const tipoM = vicinity.match(/(Visa|American Express|Mastercard)/i);
    const tipo = tipoM ? tipoM[1] : 'Tarjeta';

    // Find monto a pagar and vencimiento
    // Look backwards from this card section for "Tarjeta terminada en XXXX"
    const cardInfoStart = text.search(new RegExp(`Tarjeta terminada en ${cardEnd}`, 'i'));
    let montoPagar: number | null = null;
    let vencimiento: string | null = null;

    if (cardInfoStart >= 0) {
      // Search in the ~2000 chars before "Consumos del mes" for this card
      const searchArea = text.slice(Math.max(0, cardInfoStart - 2000), cardInfoStart + 500);

      // Vencimiento: "26/03/2608/04/26" pattern → take the second date
      const vencM = searchArea.match(/CierreVencimiento\n(\d{2}\/\d{2}\/\d{2})(\d{2}\/\d{2}\/\d{2})/);
      if (vencM) {
        vencimiento = vencM[2];
      } else {
        const vencM2 = searchArea.match(/Vencimiento[:\s]*(\d{2}\/\d{2}\/\d{2,4})/i);
        if (vencM2) vencimiento = vencM2[1];
      }

      // Best source: "debitaremos de tu cuenta la suma de $ 43473,90"
      const debitM = searchArea.match(/debitaremos[\s\S]{0,60}\$\s*([\d.,]+)/i);
      if (debitM) {
        montoPagar = parseArgentineNumber(debitM[1]);
      } else {
        // Fallback: "Total a pagar$ 43.473,90U$S 100,00" — stop before U$S
        const montoM = searchArea.match(/Total a pagar\$\s*([\d.,]+)(?:U\$S|$)/i);
        if (montoM) {
          montoPagar = parseArgentineNumber(montoM[1]);
        }
      }
    }

    cards.push({ titular: holder, tarjetaTerminaEn: cardEnd, tipo, montoPagar, vencimiento, consumos });
  }

  return cards;
}
