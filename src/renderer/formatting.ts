import type { MovementType } from './types.js';

export function formatCurrency(value: number): string {
  if (value === undefined || value === null || isNaN(value)) return '$ 0,00';
  const abs = Math.abs(value);
  const parts = abs.toFixed(2).split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const formatted = parts.join(',');
  return (value < 0 ? '-$ ' : '$ ') + formatted;
}

export function formatCurrencyShort(value: number): string {
  if (Math.abs(value) >= 1_000_000) return '$ ' + (value / 1_000_000).toFixed(1) + 'M';
  if (Math.abs(value) >= 1_000) return '$ ' + (value / 1_000).toFixed(0) + 'K';
  return '$ ' + value.toFixed(0);
}

export function movementTypeLabel(tipo: MovementType): string {
  const labels: Record<MovementType, string> = {
    saldo_inicial: 'Saldo inicial',
    compra_debito: 'Compra débito',
    compra_exterior: 'Compra exterior',
    ingreso_transferencia: 'Transf. recibida',
    egreso_transferencia: 'Transf. enviada',
    ingreso_sueldo: 'Sueldo',
    debito_automatico: 'Débito auto.',
    pago_tarjeta: 'Pago tarjeta',
    impuesto: 'Impuesto',
    interes: 'Interés',
    extraccion: 'Extracción',
    otro: 'Otro',
  };
  return labels[tipo] ?? tipo;
}

export function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function parseDateSortKey(dateStr: string): number {
  if (!dateStr) return 0;
  const parts = dateStr.split('/');
  if (parts.length < 3) return 0;
  const year = parseInt(parts[2].length === 2 ? '20' + parts[2] : parts[2]);
  const month = parseInt(parts[1]);
  const day = parseInt(parts[0]);
  return year * 10000 + month * 100 + day;
}
