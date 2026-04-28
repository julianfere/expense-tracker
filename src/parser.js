/**
 * parser.js — Runs in the Electron main process (Node.js context).
 * Parses Santander Argentina bank statement PDFs.
 */

const pdfParse = require('pdf-parse');

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
async function parsePDF(buffer) {
  const data = await pdfParse(buffer);
  const text = data.text;

  return {
    period: parsePeriod(text),
    saldo: parseSaldo(text),
    categoryTotals: parseCategoryTotals(text),
    movements: parseMovements(text),
    debitPurchases: parseDebitPurchases(text),
    creditCards: parseCreditCards(text),
    rawText: text   // kept for debugging; remove in production if desired
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Parse an Argentine currency string into a float.
 * Handles: "$ 1.208.294,20", "-$ 81.234,00", "1.208.294,20", "1.208.294,20 "
 * Returns NaN if unparseable.
 */
function parseArgentineNumber(str) {
  if (!str) return NaN;
  const s = str
    .replace(/\$/g, '')
    .replace(/\s/g, '')
    .replace(/\./g, '')      // remove thousands dots
    .replace(',', '.');       // decimal comma → dot
  const negative = s.startsWith('-');
  const clean = s.replace('-', '');
  const value = parseFloat(clean);
  return isNaN(value) ? NaN : (negative ? -value : value);
}

/** Format float back to Argentine currency string */
function formatArgentineNumber(value) {
  if (value === undefined || value === null || isNaN(value)) return '$ 0,00';
  const abs = Math.abs(value);
  const parts = abs.toFixed(2).split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const formatted = parts.join(',');
  return (value < 0 ? '-$ ' : '$ ') + formatted;
}

const DATE_RE = /^\d{2}\/\d{2}\/\d{2,4}$/;
const DATE_PREFIX_RE = /^(\d{2}\/\d{2}\/\d{2,4})\s/;

/** True if a trimmed line starts with a DD/MM/YY(YY) date */
function startsWithDate(line) {
  return /^\d{2}\/\d{2}\/\d{2,4}(\s|$)/.test(line.trim());
}

// ---------------------------------------------------------------------------
// parsePeriod
// ---------------------------------------------------------------------------
function parsePeriod(text) {
  const desdeMatch = text.match(/Desde[:\s]+(\d{2}\/\d{2}\/\d{2,4})/i);
  const hastaMatch = text.match(/Hasta[:\s]+(\d{2}\/\d{2}\/\d{2,4})/i);

  const desde = desdeMatch ? desdeMatch[1] : null;
  const hasta = hastaMatch ? hastaMatch[1] : null;

  let label = '';
  if (hasta) {
    const parts = hasta.split('/');
    const month = parseInt(parts[1], 10);
    const year = parts[2].length === 2 ? '20' + parts[2] : parts[2];
    const months = [
      'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
      'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
    ];
    label = `${months[month - 1]} ${year}`;
  } else if (desde) {
    const parts = desde.split('/');
    const month = parseInt(parts[1], 10);
    const year = parts[2].length === 2 ? '20' + parts[2] : parts[2];
    const months = [
      'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
      'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
    ];
    label = `${months[month - 1]} ${year}`;
  }

  return { desde, hasta, label };
}

// ---------------------------------------------------------------------------
// parseSaldo
// ---------------------------------------------------------------------------
function parseSaldo(text) {
  let initial = 0;
  let final = 0;

  // Saldo total al DD/MM/YY $ X
  const saldoTotalMatch = text.match(/Saldo total al[^\$\n]*\$\s*([\d.,]+)/i);
  if (saldoTotalMatch) {
    final = parseArgentineNumber(saldoTotalMatch[1]);
  }

  // Saldo Inicial line: first occurrence of "Saldo Inicial" followed by amounts
  const saldoInicialMatch = text.match(/Saldo Inicial[^\n]*\$\s*([\d.,]+)/i);
  if (saldoInicialMatch) {
    initial = parseArgentineNumber(saldoInicialMatch[1]);
  }

  // Alternative: look for last balance in movements section
  if (isNaN(final) || final === 0) {
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(/\$\s*([\d.,]+)\s*$/);
      if (m) {
        const v = parseArgentineNumber(m[1]);
        if (!isNaN(v) && v > 0) { final = v; break; }
      }
    }
  }

  return { initial, final };
}

// ---------------------------------------------------------------------------
// parseCategoryTotals
// ---------------------------------------------------------------------------
function parseCategoryTotals(text) {
  const categories = [];

  // Find the "Así usaste tu dinero" section
  const sectionMatch = text.match(/As[íi]\s+usaste\s+tu\s+dinero[^\n]*([\s\S]*?)(?:Movimientos en d[oó]lares|Tarjeta de d[eé]bito|$)/i);
  const section = sectionMatch ? sectionMatch[0] : text;

  // Extract total
  const totalMatch = section.match(/Total[:\s]*\$\s*([\d.,]+)/i);
  const total = totalMatch ? parseArgentineNumber(totalMatch[1]) : 0;

  // Category pattern: name on one line, percentage on next, amount on next
  // e.g. "Pagos\n30,45% Total\n$ 367.919,99"
  const categoryNames = ['Pagos', 'Compras', 'Transferencias', 'D[eé]bitos autom[aá]ticos', 'Impuestos', 'Otros', 'Extracciones', 'Acreditaciones'];

  for (const catPattern of categoryNames) {
    const re = new RegExp(
      `(${catPattern})[\\s\\S]*?([\\d.,]+)%[\\s\\S]*?\\$\\s*([\\d.,]+)`,
      'i'
    );
    const m = section.match(re);
    if (m) {
      categories.push({
        nombre: m[1],
        porcentaje: parseFloat(m[2].replace(',', '.')),
        monto: parseArgentineNumber(m[3])
      });
    }
  }

  // Fallback: scan line-by-line for "XX,XX% Total" patterns
  if (categories.length === 0) {
    const lines = section.split('\n').map(l => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length - 1; i++) {
      const pctMatch = lines[i].match(/^([\d.,]+)%/);
      if (pctMatch) {
        const name = i > 0 ? lines[i - 1] : 'Categoría';
        const amtLine = lines[i + 1] || '';
        const amtMatch = amtLine.match(/\$\s*([\d.,]+)/);
        if (amtMatch) {
          categories.push({
            nombre: name,
            porcentaje: parseFloat(pctMatch[1].replace(',', '.')),
            monto: parseArgentineNumber(amtMatch[1])
          });
        }
      }
    }
  }

  return { total, categories };
}

// ---------------------------------------------------------------------------
// parseMovements
// ---------------------------------------------------------------------------
function parseMovements(text) {
  const movements = [];

  // Locate the "Movimientos en pesos" section
  const startIdx = text.search(/Movimientos en pesos/i);
  if (startIdx === -1) return movements;

  // End at "Movimientos en d[oó]lares" or "Saldo total al" or "Así usaste"
  let endIdx = text.search(/Movimientos en d[oó]lares/i);
  if (endIdx === -1 || endIdx <= startIdx) {
    endIdx = text.search(/Saldo total al/i);
  }
  if (endIdx === -1 || endIdx <= startIdx) {
    endIdx = text.search(/As[íi]\s+usaste\s+tu\s+dinero/i);
  }
  if (endIdx === -1 || endIdx <= startIdx) {
    endIdx = text.length;
  }

  const section = text.slice(startIdx, endIdx);
  const lines = section.split('\n').map(l => l.trim()).filter(Boolean);

  // Skip header lines
  const headerEndIdx = lines.findIndex(l => startsWithDate(l) || l.startsWith('Saldo'));
  const dataLines = headerEndIdx >= 0 ? lines.slice(headerEndIdx) : lines;

  // -------------------------------------------------------------------------
  // State machine: accumulate lines per movement
  // -------------------------------------------------------------------------
  let currentMovement = null;
  let lastDate = '';

  function flushMovement() {
    if (!currentMovement) return;
    // Try to extract amounts from the accumulated lines
    const allText = currentMovement.rawLines.join(' ');

    // Extract all $ amounts from the line
    const amountMatches = [...allText.matchAll(/(-?\s*\$\s*[\d.,]+)/g)];
    let importe = NaN;
    let saldo = NaN;

    if (amountMatches.length >= 2) {
      // Last amount is saldo, second-to-last is importe (or the one before that for 3-column rows)
      // Check for 3-amount rows (sueldo col | corriente col | saldo col)
      if (amountMatches.length >= 3) {
        importe = parseArgentineNumber(amountMatches[amountMatches.length - 3][1]);
        // If importe is 0 or NaN, try the second-to-last
        if (isNaN(importe) || importe === 0) {
          importe = parseArgentineNumber(amountMatches[amountMatches.length - 2][1]);
        }
      } else {
        importe = parseArgentineNumber(amountMatches[amountMatches.length - 2][1]);
      }
      saldo = parseArgentineNumber(amountMatches[amountMatches.length - 1][1]);
    } else if (amountMatches.length === 1) {
      saldo = parseArgentineNumber(amountMatches[0][1]);
      importe = 0;
    }

    // Clean description: remove date, comprobante number, and amounts
    let desc = allText
      .replace(/^\d{2}\/\d{2}\/\d{2,4}\s*/, '')
      .replace(/^\d{5,9}\s+/, '')
      .replace(/(-?\s*\$\s*[\d.,]+)/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (currentMovement.comprobante) {
      desc = desc.replace(new RegExp('^' + currentMovement.comprobante + '\\s*'), '');
    }

    movements.push({
      fecha: currentMovement.fecha,
      comprobante: currentMovement.comprobante,
      descripcion: desc,
      importe: isNaN(importe) ? 0 : importe,
      saldo: isNaN(saldo) ? 0 : saldo,
      tipo: classifyMovement(desc)
    });

    currentMovement = null;
  }

  for (const line of dataLines) {
    // Skip pure header lines
    if (/^(Fecha|Comprobante|Movimiento|Cuenta sueldo|Cuenta Corriente|Saldo en cuenta)/i.test(line)) continue;
    if (/^Movimientos en pesos/i.test(line)) continue;

    if (startsWithDate(line)) {
      flushMovement();

      const dateMatch = line.match(/^(\d{2}\/\d{2}\/\d{2,4})\s*(.*)/);
      if (!dateMatch) continue;

      lastDate = dateMatch[1];
      const rest = dateMatch[2].trim();

      // rest might be: "6613 Debito automatico -$ 81.234,00 $ 126.153,34"
      // or: "Saldo Inicial $ 207.387,34 $ 0,00 $ 207.387,34"
      const comprobanteMatch = rest.match(/^(\d{5,9})\s+(.*)/);
      let comprobante = '';
      let restAfterComp = rest;

      if (comprobanteMatch) {
        comprobante = comprobanteMatch[1];
        restAfterComp = comprobanteMatch[2];
      }

      currentMovement = {
        fecha: lastDate,
        comprobante,
        rawLines: [line]
      };
    } else if (currentMovement) {
      // Continuation line
      currentMovement.rawLines.push(line);
    } else if (line.match(/^\d{5,9}\s/)) {
      // Line starting with a comprobante number, no date — use lastDate
      flushMovement();
      const m = line.match(/^(\d{5,9})\s+(.*)/);
      currentMovement = {
        fecha: lastDate,
        comprobante: m ? m[1] : '',
        rawLines: [line]
      };
    } else {
      // Could be a continuation with no date and no comprobante
      if (currentMovement) {
        currentMovement.rawLines.push(line);
      }
    }
  }

  flushMovement();

  return movements.filter(m => m.descripcion || m.importe !== 0);
}

// ---------------------------------------------------------------------------
// classifyMovement
// ---------------------------------------------------------------------------
function classifyMovement(desc) {
  const d = (desc || '').toLowerCase();
  if (/saldo inicial/i.test(d)) return 'saldo_inicial';
  if (/compra con tarjeta de debito|compra con tarj/i.test(d)) return 'compra_debito';
  if (/compra en el exterior/i.test(d)) return 'compra_exterior';
  if (/transferencia recibida|transf recibida|transferencia entrante/i.test(d)) return 'ingreso_transferencia';
  if (/transferencia inmediata|transferencia no gravada|transf enviada|transferencia saliente/i.test(d)) return 'egreso_transferencia';
  if (/pago haberes|interbanking/i.test(d)) return 'ingreso_sueldo';
  if (/debito automatico|débito automático/i.test(d)) return 'debito_automatico';
  if (/pago tarjeta de credito|pago tarj/i.test(d)) return 'pago_tarjeta';
  if (/percep|iva rg|iibb|impuesto/i.test(d)) return 'impuesto';
  if (/pago interes|interes por saldo/i.test(d)) return 'interes';
  if (/extraccion|cajero/i.test(d)) return 'extraccion';
  return 'otro';
}

// ---------------------------------------------------------------------------
// parseDebitPurchases
// ---------------------------------------------------------------------------
function parseDebitPurchases(text) {
  const purchases = [];

  // Find "Tarjeta de débito" section
  const startMatch = text.search(/Tarjeta de d[eé]bito[\s\S]*?Compras/i);
  if (startMatch === -1) return purchases;

  let endIdx = text.search(/Monto total/i);
  if (endIdx === -1 || endIdx <= startMatch) {
    // Try next major section
    const nextSection = text.slice(startMatch + 50).search(/Tarjeta de cr[eé]dito|Visa|American Express|Amex|Mastercard/i);
    endIdx = nextSection >= 0 ? startMatch + 50 + nextSection : startMatch + 3000;
  }

  const section = text.slice(startMatch, endIdx);
  const lines = section.split('\n').map(l => l.trim()).filter(Boolean);

  for (const line of lines) {
    if (!startsWithDate(line)) continue;
    // Format: DD/MM/YY COMPROBANTE ESTABLECIMIENTO $ AMOUNT
    const m = line.match(/^(\d{2}\/\d{2}\/\d{2,4})\s+(\d+)\s+(.*?)\s+\$\s*([\d.,]+)\s*$/);
    if (m) {
      purchases.push({
        fecha: m[1],
        comprobante: m[2],
        establecimiento: m[3].trim(),
        importe: parseArgentineNumber(m[4])
      });
    } else {
      // Try without comprobante
      const m2 = line.match(/^(\d{2}\/\d{2}\/\d{2,4})\s+(.*?)\s+\$\s*([\d.,]+)\s*$/);
      if (m2) {
        purchases.push({
          fecha: m2[1],
          comprobante: '',
          establecimiento: m2[2].trim(),
          importe: parseArgentineNumber(m2[3])
        });
      }
    }
  }

  // Also scan for lines that have establishment + amount that span 2 lines
  // (comprobante on one line, establishment + amount on next)
  for (let i = 0; i < lines.length - 1; i++) {
    if (!startsWithDate(lines[i])) continue;
    const dateM = lines[i].match(/^(\d{2}\/\d{2}\/\d{2,4})\s+(\d+)\s*$/);
    if (dateM) {
      // Next line should have establishment and amount
      const nextLine = lines[i + 1];
      const nextM = nextLine.match(/^(.*?)\s+\$\s*([\d.,]+)\s*$/);
      if (nextM) {
        // Check not already added
        const alreadyAdded = purchases.some(p => p.comprobante === dateM[2]);
        if (!alreadyAdded) {
          purchases.push({
            fecha: dateM[1],
            comprobante: dateM[2],
            establecimiento: nextM[1].trim(),
            importe: parseArgentineNumber(nextM[2])
          });
        }
      }
    }
  }

  return purchases;
}

// ---------------------------------------------------------------------------
// parseCreditCards
// ---------------------------------------------------------------------------
function parseCreditCards(text) {
  const cards = [];

  // Find all "Consumos del mes" sections or card sections
  // Look for card holder + card number patterns
  const cardSectionRe = /Total consumos de ([^\|]+)\|\s*Tarjeta terminada en (\d+)([\s\S]*?)(?=Total consumos de|Monto a pagar|Saldo total|$)/gi;

  let cardMatch;
  while ((cardMatch = cardSectionRe.exec(text)) !== null) {
    const holder = cardMatch[1].trim();
    const cardEnd = cardMatch[2].trim();
    const sectionText = cardMatch[3];

    const consumos = [];
    const lines = sectionText.split('\n').map(l => l.trim()).filter(Boolean);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!startsWithDate(line)) continue;

      // Format: DD/MM/YY COMPROBANTE DESCRIPCION CUOTA $ AMOUNT
      // or: DD/MM/YY COMPROBANTE DESCRIPCION CUOTA $ AMOUNT U$S AMOUNT
      const m = line.match(/^(\d{2}\/\d{2}\/\d{2,4})\s+(\d+)\s+(.*?)\s+(\d+\s+de\s+\d+|\d+\/\d+)?\s*\$\s*([\d.,]+)(?:\s+U\$S\s*([\d.,]+))?/i);
      if (m) {
        consumos.push({
          fecha: m[1],
          comprobante: m[2],
          descripcion: m[3].trim(),
          cuota: m[4] ? m[4].trim() : '',
          importe_pesos: parseArgentineNumber(m[5]),
          importe_dolares: m[6] ? parseArgentineNumber(m[6]) : null
        });
      } else {
        // Try USD only line: DD/MM/YY COMPROBANTE DESCRIPCION CUOTA U$S AMOUNT
        const usdM = line.match(/^(\d{2}\/\d{2}\/\d{2,4})\s+(\d+)\s+(.*?)\s+U\$S\s*([\d.,]+)/i);
        if (usdM) {
          consumos.push({
            fecha: usdM[1],
            comprobante: usdM[2],
            descripcion: usdM[3].trim(),
            cuota: '',
            importe_pesos: null,
            importe_dolares: parseArgentineNumber(usdM[4])
          });
        }
      }
    }

    cards.push({
      titular: holder,
      tarjetaTerminaEn: cardEnd,
      consumos
    });
  }

  // Also parse "Monto a pagar" and "Vencimiento" from broader card sections
  // Find card sections: Visa, Amex, Mastercard
  const cardTypeRe = /(Visa|American Express|Amex|Mastercard)[^\n]*\n([\s\S]*?)(?=Visa|American Express|Amex|Mastercard|Movimientos en|$)/gi;
  const cardBlocks = [];
  let ctMatch;
  while ((ctMatch = cardTypeRe.exec(text)) !== null) {
    cardBlocks.push({ tipo: ctMatch[1], text: ctMatch[2] });
  }

  // For each card in our array, try to find monto a pagar and vencimiento
  for (const card of cards) {
    // Look near the card section
    const searchStart = text.search(
      new RegExp(`Tarjeta terminada en ${card.tarjetaTerminaEn}`, 'i')
    );
    if (searchStart >= 0) {
      const vicinity = text.slice(Math.max(0, searchStart - 200), searchStart + 2000);

      const montoPagarM = vicinity.match(/Monto a pagar[^\$\n]*\$\s*([\d.,]+)/i);
      if (montoPagarM) card.montoPagar = parseArgentineNumber(montoPagarM[1]);

      const vencimientoM = vicinity.match(/Vencimiento[:\s]*(\d{2}\/\d{2}\/\d{2,4})/i);
      if (vencimientoM) card.vencimiento = vencimientoM[1];

      const tipoM = vicinity.match(/(Visa|American Express|Amex|Mastercard)/i);
      if (tipoM) card.tipo = tipoM[1];
    }
  }

  // If no cards found via "Total consumos de", try a simpler approach
  if (cards.length === 0) {
    // Look for consumos sections via "Consumos del mes"
    const consumosSections = text.split(/Consumos del mes/i);
    for (let i = 1; i < consumosSections.length; i++) {
      const sec = consumosSections[i];
      const lines = sec.split('\n').map(l => l.trim()).filter(Boolean);
      const consumos = [];

      for (const line of lines) {
        if (!startsWithDate(line)) continue;
        const m = line.match(/^(\d{2}\/\d{2}\/\d{2,4})\s+(\d+)\s+(.*?)\s+\$\s*([\d.,]+)/i);
        if (m) {
          consumos.push({
            fecha: m[1], comprobante: m[2], descripcion: m[3].trim(),
            cuota: '', importe_pesos: parseArgentineNumber(m[4]), importe_dolares: null
          });
        }
      }

      if (consumos.length > 0) {
        const montoPagarM = sec.match(/Monto a pagar[^\$\n]*\$\s*([\d.,]+)/i);
        const vencimientoM = sec.match(/Vencimiento[:\s]*(\d{2}\/\d{2}\/\d{2,4})/i);
        const tipoM = sec.match(/(Visa|American Express|Amex|Mastercard)/i);
        const titularM = sec.match(/(?:de|DE)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)/);
        cards.push({
          titular: titularM ? titularM[1] : '',
          tarjetaTerminaEn: '',
          tipo: tipoM ? tipoM[1] : 'Tarjeta',
          montoPagar: montoPagarM ? parseArgentineNumber(montoPagarM[1]) : null,
          vencimiento: vencimientoM ? vencimientoM[1] : null,
          consumos
        });
      }
    }
  }

  return cards;
}

module.exports = { parsePDF, parseArgentineNumber, formatArgentineNumber };
