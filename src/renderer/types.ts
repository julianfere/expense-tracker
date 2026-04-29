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
  | 'saldo_inicial' | 'compra_debito' | 'compra_exterior'
  | 'ingreso_transferencia' | 'egreso_transferencia' | 'ingreso_sueldo'
  | 'debito_automatico' | 'pago_tarjeta' | 'impuesto'
  | 'interes' | 'extraccion' | 'otro';

export interface Movement {
  fecha: string;
  comprobante: string;
  descripcion: string;
  importe: number;
  saldo: number;
  tipo: MovementType;
  customCategory: string | null;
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

export interface CustomCategory {
  id: string;
  name: string;
  color: string;
  patterns: string[];
  budgetLimit?: number | null;
}

export interface RecurringItem {
  descripcion: string;
  mesesCount: number;
  importePromedio: number;
  importeUltimo: number;
  ultimaFecha: string;
  ultimoPeriodo: string;
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface FixedExpense {
  id: string;
  nombre: string;
  importe: number;
  patron: string;   // regex/texto para matchear en movimientos; vacío = sin match
  activo: boolean;
}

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

export interface ElectronAPI {
  openPdfDialog(): Promise<string[] | null>;
  parsePdf(filePath: string): Promise<{ success: boolean; data?: ParsedStatement; error?: string }>;
  saveStatements(data: ParsedStatement[]): Promise<{ success: boolean; error?: string }>;
  loadStatements(): Promise<ParsedStatement[]>;
  loadCategories(): Promise<CustomCategory[]>;
  saveCategories(data: CustomCategory[]): Promise<{ success: boolean }>;
  loadFixedExpenses(): Promise<FixedExpense[]>;
  saveFixedExpenses(data: FixedExpense[]): Promise<{ success: boolean }>;
  windowMinimize(): Promise<void>;
  windowMaximize(): Promise<void>;
  windowClose(): Promise<void>;
  aiGetStatus(): Promise<AiStatus>;
  aiInitialize(): Promise<{ success: boolean; error?: string }>;
  aiSuggestCategories(
    movements: Array<{ descripcion: string; tipo: string }>,
    categories: Array<{ id: string; name: string; patterns: string[] }>
  ): Promise<{ success: boolean; suggestions?: AiSuggestion[]; error?: string }>;
  onAiProgress(callback: (status: string, progress: number) => void): void;
}
