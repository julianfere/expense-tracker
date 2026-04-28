/**
 * app.ts — Renderer process (browser context).
 * Compiled to dist/renderer/app.js and loaded by index.html.
 */

// ---------------------------------------------------------------------------
// Types (mirrored from parser.ts — no imports in renderer)
// ---------------------------------------------------------------------------

interface Period {
  desde: string | null;
  hasta: string | null;
  label: string;
}

interface Saldo {
  initial: number;
  final: number;
}

interface Category {
  nombre: string;
  porcentaje: number;
  monto: number;
}

interface CategoryTotals {
  total: number;
  categories: Category[];
}

type MovementType =
  | 'saldo_inicial' | 'compra_debito' | 'compra_exterior'
  | 'ingreso_transferencia' | 'egreso_transferencia' | 'ingreso_sueldo'
  | 'debito_automatico' | 'pago_tarjeta' | 'impuesto'
  | 'interes' | 'extraccion' | 'otro';

interface Movement {
  fecha: string;
  comprobante: string;
  descripcion: string;
  importe: number;
  saldo: number;
  tipo: MovementType;
  customCategory: string | null;
}

interface DebitPurchase {
  fecha: string;
  comprobante: string;
  establecimiento: string;
  importe: number;
}

interface CreditConsumo {
  fecha: string;
  comprobante: string;
  descripcion: string;
  cuota: string;
  importe_pesos: number | null;
  importe_dolares: number | null;
}

interface CreditCard {
  titular: string;
  tarjetaTerminaEn: string;
  tipo: string;
  montoPagar: number | null;
  vencimiento: string | null;
  consumos: CreditConsumo[];
}

interface ParsedStatement {
  period: Period;
  saldo: Saldo;
  categoryTotals: CategoryTotals;
  movements: Movement[];
  debitPurchases: DebitPurchase[];
  creditCards: CreditCard[];
}

interface CustomCategory {
  id: string;
  name: string;
  color: string;
  patterns: string[];
}

// Electron API exposed via preload
interface ElectronAPI {
  openPdfDialog(): Promise<string[] | null>;
  parsePdf(filePath: string): Promise<{ success: boolean; data?: ParsedStatement; error?: string }>;
  saveStatements(data: ParsedStatement[]): Promise<{ success: boolean; error?: string }>;
  loadStatements(): Promise<ParsedStatement[]>;
  loadCategories(): Promise<CustomCategory[]>;
  saveCategories(data: CustomCategory[]): Promise<{ success: boolean }>;
  windowMinimize(): Promise<void>;
  windowMaximize(): Promise<void>;
  windowClose(): Promise<void>;
}

const api = (): ElectronAPI => (window as unknown as { electronAPI: ElectronAPI }).electronAPI;

declare const Chart: any;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let statements: ParsedStatement[] = [];
let currentIdx = -1;
let activeTab = 'dashboard';
const chartInstances: Record<string, any> = {};
let categories: CustomCategory[] = [];

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', async () => {
  Chart.defaults.color = '#a6adc8';
  Chart.defaults.borderColor = '#45475a';

  [statements, categories] = await Promise.all([
    api().loadStatements(),
    api().loadCategories(),
  ]);

  // Re-apply categories silently in case patterns changed between sessions
  statements = statements.map(s => ({
    ...s,
    movements: applyCategories(s.movements, categories),
  }));

  renderSidebar();
  if (statements.length > 0) selectStatement(0);

  document.getElementById('btnAddPdf')!.addEventListener('click', loadPdf);
  document.getElementById('btnAddPdfMain')!.addEventListener('click', loadPdf);

  document.getElementById('tbMinimize')!.addEventListener('click', () => api().windowMinimize());
  document.getElementById('tbMaximize')!.addEventListener('click', () => api().windowMaximize());
  document.getElementById('tbClose')!.addEventListener('click', () => api().windowClose());

  document.getElementById('tabNav')!.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.tab-btn') as HTMLButtonElement | null;
    if (!btn) return;
    const tab = btn.dataset.tab;
    if (!tab) return;
    // These tabs work even without a loaded statement
    if (tab === 'categorias' || tab === 'comparar' || tab === 'buscar') {
      document.getElementById('emptyState')!.style.display = 'none';
      document.getElementById('contentWrapper')!.style.display = 'flex';
    }
    switchTab(tab);
  });
});

// ---------------------------------------------------------------------------
// Category logic
// ---------------------------------------------------------------------------

function applyCategories(movements: Movement[], cats: CustomCategory[]): Movement[] {
  return movements.map(m => {
    for (const cat of cats) {
      for (const pattern of cat.patterns) {
        try {
          if (new RegExp(pattern, 'i').test(m.descripcion)) {
            return { ...m, customCategory: cat.id };
          }
        } catch { /* invalid regex — skip */ }
      }
    }
    return { ...m, customCategory: null };
  });
}

async function reapplyAndSave(): Promise<void> {
  statements = statements.map(s => ({
    ...s,
    movements: applyCategories(s.movements, categories),
  }));
  await Promise.all([
    api().saveStatements(statements),
    api().saveCategories(categories),
  ]);
}

// ---------------------------------------------------------------------------
// PDF loading
// ---------------------------------------------------------------------------

async function loadPdf(): Promise<void> {
  const filePaths = await api().openPdfDialog();
  if (!filePaths || filePaths.length === 0) return;

  showLoading(true);
  let lastLabel = '';
  let loaded = 0;
  let errors = 0;

  try {
    for (const filePath of filePaths) {
      const result = await api().parsePdf(filePath);
      if (!result.success || !result.data) {
        errors++;
        console.error(`Error en ${filePath}: ${result.error}`);
        continue;
      }

      const stmt = result.data;
      stmt.movements = applyCategories(stmt.movements, categories);

      const exists = statements.findIndex(s => s.period.label === stmt.period.label);
      if (exists >= 0) {
        statements[exists] = stmt;
      } else {
        statements.push(stmt);
      }
      lastLabel = stmt.period.label;
      loaded++;
    }

    if (loaded === 0) {
      showToast(`Error al procesar ${errors > 1 ? 'los PDFs' : 'el PDF'}`, 'error');
      return;
    }

    statements.sort((a, b) => comparePeriods(b.period, a.period));
    await api().saveStatements(statements);
    renderSidebar();

    const newIdx = lastLabel ? statements.findIndex(s => s.period.label === lastLabel) : 0;
    selectStatement(newIdx >= 0 ? newIdx : 0);

    if (errors > 0) {
      showToast(`${loaded} cargado${loaded !== 1 ? 's' : ''}, ${errors} con error`, 'error');
    } else if (loaded === 1) {
      showToast(`${lastLabel} cargado`, 'success');
    } else {
      showToast(`${loaded} resúmenes cargados`, 'success');
    }
  } finally {
    showLoading(false);
  }
}

function comparePeriods(a: Period, b: Period): number {
  const dateA = a.hasta ?? a.desde ?? '';
  const dateB = b.hasta ?? b.desde ?? '';
  return parseDateSortKey(dateA) - parseDateSortKey(dateB);
}

function parseDateSortKey(dateStr: string): number {
  if (!dateStr) return 0;
  const parts = dateStr.split('/');
  if (parts.length < 3) return 0;
  const year = parseInt(parts[2].length === 2 ? '20' + parts[2] : parts[2]);
  const month = parseInt(parts[1]);
  const day = parseInt(parts[0]);
  return year * 10000 + month * 100 + day;
}

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

const MONTH_SHORT: Record<string, string> = {
  'Enero': 'Ene', 'Febrero': 'Feb', 'Marzo': 'Mar', 'Abril': 'Abr',
  'Mayo': 'May', 'Junio': 'Jun', 'Julio': 'Jul', 'Agosto': 'Ago',
  'Septiembre': 'Sep', 'Octubre': 'Oct', 'Noviembre': 'Nov', 'Diciembre': 'Dic',
};

// Track which year groups are collapsed (persists across re-renders)
const collapsedYears = new Set<string>();

function renderSidebar(): void {
  const list = document.getElementById('statementList')!;
  list.innerHTML = '';

  if (statements.length === 0) {
    list.innerHTML = '<li class="statement-empty">Sin resúmenes cargados</li>';
    return;
  }

  // Group by year
  const byYear: Record<string, { stmt: ParsedStatement; idx: number }[]> = {};
  statements.forEach((stmt, idx) => {
    // Extract year from period label e.g. "Marzo 2026" → "2026"
    const parts = stmt.period.label.split(' ');
    const year = parts[parts.length - 1] ?? 'Sin año';
    if (!byYear[year]) byYear[year] = [];
    byYear[year].push({ stmt, idx });
  });

  const years = Object.keys(byYear).sort((a, b) => parseInt(b) - parseInt(a));

  for (const year of years) {
    const items = byYear[year];
    const isCollapsed = collapsedYears.has(year);
    const hasActive = items.some(({ idx }) => idx === currentIdx);

    // Year group header
    const yearLi = document.createElement('li');
    yearLi.className = 'stmt-year-group';
    yearLi.innerHTML = `
      <span class="stmt-year-label">${year}</span>
      <span class="stmt-year-arrow">${isCollapsed ? '›' : '›'}</span>
    `;
    yearLi.dataset.year = year;
    yearLi.classList.toggle('collapsed', isCollapsed);
    yearLi.classList.toggle('has-active', hasActive && isCollapsed);
    yearLi.addEventListener('click', () => {
      if (collapsedYears.has(year)) collapsedYears.delete(year);
      else collapsedYears.add(year);
      renderSidebar();
    });
    list.appendChild(yearLi);

    if (isCollapsed) continue;

    // Month items under this year
    for (const { stmt, idx } of items) {
      const parts = stmt.period.label.split(' ');
      const monthFull = parts[0] ?? '';
      const monthShort = MONTH_SHORT[monthFull] ?? monthFull;

      const li = document.createElement('li');
      li.className = 'statement-item' + (idx === currentIdx ? ' active' : '');
      li.dataset.idx = String(idx);
      li.innerHTML = `
        <span class="stmt-dot"></span>
        <span class="stmt-label">${escHtml(monthShort)}</span>
        <button class="stmt-delete" data-idx="${idx}" title="Eliminar">×</button>
      `;
      li.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).classList.contains('stmt-delete')) return;
        selectStatement(idx);
      });
      li.querySelector('.stmt-delete')!.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteStatement(idx);
      });
      list.appendChild(li);
    }
  }
}

function selectStatement(idx: number): void {
  currentIdx = idx;
  renderSidebar();

  const empty = document.getElementById('emptyState')!;
  const wrapper = document.getElementById('contentWrapper')!;
  empty.style.display = 'none';
  wrapper.style.display = 'flex';

  renderTab(activeTab);
}

async function deleteStatement(idx: number): Promise<void> {
  statements.splice(idx, 1);
  await api().saveStatements(statements);

  if (statements.length === 0) {
    currentIdx = -1;
    renderSidebar();
    // Only show empty state if we're not on categorias tab
    if (activeTab !== 'categorias') {
      document.getElementById('emptyState')!.style.display = 'flex';
      document.getElementById('contentWrapper')!.style.display = 'none';
    }
  } else {
    const newIdx = Math.min(idx, statements.length - 1);
    selectStatement(newIdx);
  }
}

// ---------------------------------------------------------------------------
// Tab navigation
// ---------------------------------------------------------------------------

function switchTab(tab: string): void {
  activeTab = tab;
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.toggle('active', (btn as HTMLButtonElement).dataset.tab === tab);
  });
  renderTab(tab);
}

function renderTab(tab: string): void {
  // Destroy existing charts
  Object.values(chartInstances).forEach(c => c?.destroy());
  Object.keys(chartInstances).forEach(k => delete chartInstances[k]);

  // These tabs work without a loaded statement
  if (tab === 'categorias') { renderCategorias(); return; }
  if (tab === 'comparar') { renderComparar(); return; }
  if (tab === 'buscar') { renderBuscar(); return; }

  if (currentIdx < 0) return;
  const stmt = statements[currentIdx];

  switch (tab) {
    case 'dashboard':    renderDashboard(stmt); break;
    case 'movimientos':  renderMovimientos(stmt); break;
    case 'compras':      renderCompras(stmt); break;
    case 'tarjetas':     renderTarjetas(stmt); break;
    case 'comparar':     renderComparar(); break;
    default:             renderDashboard(stmt);
  }
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function renderDashboard(stmt: ParsedStatement): void {
  const totalEgresos = stmt.movements
    .filter(m => m.importe < 0 && m.tipo !== 'saldo_inicial')
    .reduce((s, m) => s + Math.abs(m.importe), 0);

  const totalIngresos = stmt.movements
    .filter(m => m.importe > 0 && m.tipo !== 'saldo_inicial')
    .reduce((s, m) => s + m.importe, 0);

  const html = `
    <div class="top-bar">
      <h1>Dashboard</h1>
      <span class="period-badge">${escHtml(stmt.period.label)}</span>
    </div>

    <div class="summary-grid">
      <div class="card">
        <div class="card-title">Saldo final</div>
        <div class="card-value">${formatCurrency(stmt.saldo.final)}</div>
        <div class="card-sub">al ${escHtml(stmt.period.hasta ?? '')}</div>
      </div>
      <div class="card">
        <div class="card-title">Total egresos</div>
        <div class="card-value negative">${formatCurrency(totalEgresos)}</div>
        <div class="card-sub">durante el período</div>
      </div>
      <div class="card">
        <div class="card-title">Total ingresos</div>
        <div class="card-value positive">${formatCurrency(totalIngresos)}</div>
        <div class="card-sub">durante el período</div>
      </div>
      <div class="card">
        <div class="card-title">Compras débito</div>
        <div class="card-value">${formatCurrency(stmt.debitPurchases.reduce((s, p) => s + p.importe, 0))}</div>
        <div class="card-sub">${stmt.debitPurchases.length} transacciones</div>
      </div>
    </div>

    <div class="charts-grid">
      <div class="card">
        <div class="card-title" style="margin-bottom:16px">Distribución de gastos</div>
        <div class="chart-wrapper">
          <canvas id="chartDonut"></canvas>
        </div>
      </div>
      <div class="card">
        <div class="card-title" style="margin-bottom:16px">Gasto diario</div>
        <div class="chart-wrapper">
          <canvas id="chartDaily"></canvas>
        </div>
      </div>
    </div>

    ${stmt.creditCards.length > 0 ? `
    <div class="section-header">
      <span class="section-title">Tarjetas de crédito</span>
    </div>
    <div class="cards-grid">
      ${stmt.creditCards.map(card => `
        <div class="credit-card-item">
          <div class="credit-card-header">
            <div class="credit-card-type">${escHtml(card.tipo || 'Tarjeta')}</div>
            <div class="credit-card-holder">${escHtml(card.titular)}</div>
            <div class="credit-card-number">•••• ${escHtml(card.tarjetaTerminaEn)}</div>
          </div>
          <div class="credit-card-body">
            <div class="credit-card-amount">${formatCurrency(card.montoPagar ?? 0)}</div>
            <div class="credit-card-venc">Vence: <strong>${escHtml(card.vencimiento ?? '-')}</strong></div>
          </div>
        </div>
      `).join('')}
    </div>
    ` : ''}
  `;

  document.getElementById('tabContent')!.innerHTML = html;

  if (stmt.categoryTotals.categories.length > 0) {
    const ctx = (document.getElementById('chartDonut') as HTMLCanvasElement).getContext('2d')!;
    chartInstances['donut'] = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: stmt.categoryTotals.categories.map(c => c.nombre),
        datasets: [{
          data: stmt.categoryTotals.categories.map(c => c.monto),
          backgroundColor: ['#cba6f7','#89b4fa','#a6e3a1','#f9e2af','#fab387','#94e2d5'],
          borderWidth: 2,
          borderColor: '#1e1e2e',
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 12 } },
          tooltip: {
            callbacks: {
              label: (ctx: any) => ` ${ctx.label}: ${formatCurrency(ctx.raw)} (${stmt.categoryTotals.categories[ctx.dataIndex]?.porcentaje ?? 0}%)`,
            },
          },
        },
      },
    });
  }

  const dailyData = buildDailySpending(stmt.movements);
  if (dailyData.labels.length > 0) {
    const ctx = (document.getElementById('chartDaily') as HTMLCanvasElement).getContext('2d')!;
    chartInstances['daily'] = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: dailyData.labels,
        datasets: [{
          label: 'Egresos diarios',
          data: dailyData.values,
          backgroundColor: 'rgba(203,166,247,0.7)',
          borderRadius: 4,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { font: { size: 10 }, maxRotation: 45 } },
          y: { ticks: { callback: (v: number) => formatCurrencyShort(v), font: { size: 10 } } },
        },
      },
    });
  }
}

function buildDailySpending(movements: Movement[]): { labels: string[]; values: number[] } {
  const daily: Record<string, number> = {};
  for (const m of movements) {
    if (m.importe >= 0 || m.tipo === 'saldo_inicial') continue;
    daily[m.fecha] = (daily[m.fecha] ?? 0) + Math.abs(m.importe);
  }
  const sorted = Object.entries(daily).sort(([a], [b]) => parseDateSortKey(a) - parseDateSortKey(b));
  return { labels: sorted.map(([k]) => k), values: sorted.map(([, v]) => v) };
}

// ---------------------------------------------------------------------------
// Movimientos
// ---------------------------------------------------------------------------

function renderMovimientos(stmt: ParsedStatement): void {
  const customOptgroup = categories.length > 0
    ? `<optgroup label="Categorías personalizadas">
        ${categories.map(c => `<option value="custom:${c.id}">${escHtml(c.name)}</option>`).join('')}
      </optgroup>`
    : '';

  const html = `
    <div class="top-bar">
      <h1>Movimientos</h1>
      <span class="period-badge">${escHtml(stmt.period.label)}</span>
    </div>
    <div class="filter-bar">
      <input class="filter-input" id="movSearch" type="text" placeholder="Buscar por descripción..." />
      <select class="filter-select" id="movFilter">
        <option value="">Todos los tipos</option>
        <option value="compra_debito">Compras débito</option>
        <option value="ingreso_transferencia">Transf. recibidas</option>
        <option value="egreso_transferencia">Transf. enviadas</option>
        <option value="ingreso_sueldo">Ingresos sueldo</option>
        <option value="debito_automatico">Débitos automáticos</option>
        <option value="pago_tarjeta">Pagos tarjeta</option>
        <option value="compra_exterior">Compras exterior</option>
        <option value="impuesto">Impuestos</option>
        <option value="otro">Otros</option>
        ${customOptgroup}
      </select>
    </div>
    <div class="table-container" id="movTable"></div>
  `;

  document.getElementById('tabContent')!.innerHTML = html;
  renderMovimientosTable(stmt.movements, '', '');

  document.getElementById('movSearch')!.addEventListener('input', (e) => {
    const search = (e.target as HTMLInputElement).value;
    const filter = (document.getElementById('movFilter') as HTMLSelectElement).value;
    renderMovimientosTable(stmt.movements, search, filter);
  });

  document.getElementById('movFilter')!.addEventListener('change', (e) => {
    const filter = (e.target as HTMLSelectElement).value;
    const search = (document.getElementById('movSearch') as HTMLInputElement).value;
    renderMovimientosTable(stmt.movements, search, filter);
  });
}

function renderMovimientosTable(movements: Movement[], search: string, filter: string): void {
  const lower = search.toLowerCase();
  const filtered = movements.filter(m => {
    if (filter) {
      if (filter.startsWith('custom:')) {
        if (m.customCategory !== filter.slice(7)) return false;
      } else if (m.tipo !== filter) {
        return false;
      }
    }
    if (lower && !m.descripcion.toLowerCase().includes(lower)) return false;
    return true;
  });

  if (filtered.length === 0) {
    document.getElementById('movTable')!.innerHTML = '<div class="no-data">No hay movimientos que coincidan con los filtros.</div>';
    return;
  }

  const rows = filtered.map(m => `
    <tr>
      <td class="mono">${escHtml(m.fecha)}</td>
      <td>${escHtml(m.descripcion)}</td>
      <td>${renderMovementBadge(m)}</td>
      <td class="${m.importe >= 0 ? 'amount-positive' : 'amount-negative'} text-right">${formatCurrency(m.importe)}</td>
      <td class="amount-neutral text-right">${formatCurrency(m.saldo)}</td>
    </tr>
  `).join('');

  document.getElementById('movTable')!.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Fecha</th><th>Descripción</th><th>Tipo</th>
          <th class="text-right">Importe</th><th class="text-right">Saldo</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function renderMovementBadge(m: Movement): string {
  if (m.customCategory) {
    const cat = categories.find(c => c.id === m.customCategory);
    if (cat) {
      return `<span class="badge" style="background:${cat.color}1a;color:${cat.color}">${escHtml(cat.name)}</span>`;
    }
  }
  return `<span class="badge badge-${m.tipo}">${movementTypeLabel(m.tipo)}</span>`;
}

// ---------------------------------------------------------------------------
// Compras débito
// ---------------------------------------------------------------------------

function renderCompras(stmt: ParsedStatement): void {
  const purchases = stmt.debitPurchases;
  const total = purchases.reduce((s, p) => s + p.importe, 0);

  const byEstab: Record<string, { total: number; count: number }> = {};
  for (const p of purchases) {
    const key = p.establecimiento || '(sin nombre)';
    if (!byEstab[key]) byEstab[key] = { total: 0, count: 0 };
    byEstab[key].total += p.importe;
    byEstab[key].count++;
  }
  const topEstab = Object.entries(byEstab).sort(([, a], [, b]) => b.total - a.total);

  const purchaseRows = purchases.map(p => `
    <tr>
      <td class="mono">${escHtml(p.fecha)}</td>
      <td>${escHtml(p.establecimiento)}</td>
      <td class="amount-negative text-right">${formatCurrency(p.importe)}</td>
    </tr>
  `).join('');

  const estabRows = topEstab.map(([name, data]) => `
    <tr>
      <td>${escHtml(name)}</td>
      <td class="text-right">${data.count}</td>
      <td class="amount-negative text-right">${formatCurrency(data.total)}</td>
    </tr>
  `).join('');

  document.getElementById('tabContent')!.innerHTML = `
    <div class="top-bar">
      <h1>Compras débito</h1>
      <span class="period-badge">${escHtml(stmt.period.label)}</span>
    </div>
    <div class="summary-grid" style="margin-bottom:24px">
      <div class="card">
        <div class="card-title">Total compras</div>
        <div class="card-value negative">${formatCurrency(total)}</div>
        <div class="card-sub">${purchases.length} transacciones</div>
      </div>
      <div class="card">
        <div class="card-title">Comercios distintos</div>
        <div class="card-value">${topEstab.length}</div>
      </div>
    </div>
    <div class="charts-grid">
      <div class="card full-width">
        <div class="section-header">
          <span class="section-title">Por establecimiento</span>
          <span class="section-subtitle">ordenado por monto</span>
        </div>
        ${topEstab.length > 0 ? `
        <div class="table-container">
          <table>
            <thead><tr><th>Establecimiento</th><th class="text-right">Cantidad</th><th class="text-right">Total</th></tr></thead>
            <tbody>${estabRows}</tbody>
          </table>
        </div>` : '<div class="no-data">Sin datos</div>'}
      </div>
    </div>
    <div class="section-header mt-16">
      <span class="section-title">Detalle de compras</span>
    </div>
    <div class="table-container">
      ${purchases.length > 0 ? `
      <table>
        <thead><tr><th>Fecha</th><th>Establecimiento</th><th class="text-right">Importe</th></tr></thead>
        <tbody>${purchaseRows}</tbody>
      </table>` : '<div class="no-data">No hay compras con débito en este período.</div>'}
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Tarjetas crédito
// ---------------------------------------------------------------------------

function renderTarjetas(stmt: ParsedStatement): void {
  if (stmt.creditCards.length === 0) {
    document.getElementById('tabContent')!.innerHTML = `
      <div class="top-bar"><h1>Tarjetas crédito</h1></div>
      <div class="no-data">No hay datos de tarjetas de crédito en este resumen.</div>
    `;
    return;
  }

  const cardsHtml = stmt.creditCards.map(card => {
    const consumosHtml = card.consumos.length > 0
      ? card.consumos.map(c => {
          const amount = c.importe_dolares != null
            ? `<span class="consumo-amount usd">U$S ${c.importe_dolares.toFixed(2)}</span>`
            : `<span class="consumo-amount">${formatCurrency(c.importe_pesos ?? 0)}</span>`;
          const cuota = c.cuota ? `<br/><small style="color:var(--text-muted)">${escHtml(c.cuota)}</small>` : '';
          return `
            <div class="consumo-row">
              <div>
                <div class="consumo-desc">${escHtml(c.descripcion)}${cuota}</div>
                <div class="consumo-fecha">${escHtml(c.fecha)}</div>
              </div>
              ${amount}
            </div>
          `;
        }).join('')
      : '<div class="no-data" style="padding:16px 0">Sin consumos este período</div>';

    return `
      <div class="credit-card-item">
        <div class="credit-card-header">
          <div class="credit-card-type">${escHtml(card.tipo || 'Tarjeta de crédito')}</div>
          <div class="credit-card-holder">${escHtml(card.titular)}</div>
          <div class="credit-card-number">•••• ${escHtml(card.tarjetaTerminaEn)}</div>
        </div>
        <div class="credit-card-body">
          <div class="credit-card-amount">${formatCurrency(card.montoPagar ?? 0)}</div>
          <div class="credit-card-venc">Vencimiento: <strong>${escHtml(card.vencimiento ?? '-')}</strong></div>
          <div class="consumos-list">
            <div style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.7px;margin-bottom:8px">Consumos del mes</div>
            ${consumosHtml}
          </div>
        </div>
      </div>
    `;
  }).join('');

  document.getElementById('tabContent')!.innerHTML = `
    <div class="top-bar">
      <h1>Tarjetas crédito</h1>
      <span class="period-badge">${escHtml(stmt.period.label)}</span>
    </div>
    <div class="cards-grid">${cardsHtml}</div>
  `;
}

// ---------------------------------------------------------------------------
// Resumen global
// ---------------------------------------------------------------------------

function renderComparar(): void {
  const content = document.getElementById('tabContent')!;
  const sorted = [...statements].sort((a, b) => comparePeriods(a.period, b.period));

  if (sorted.length === 0) {
    content.innerHTML = `
      <div class="top-bar"><h1>Resumen global</h1></div>
      <div class="compare-placeholder">
        <div class="icon">&#128202;</div>
        <h3>No hay resúmenes cargados</h3>
        <p>Cargá PDFs desde el panel izquierdo para ver el resumen global.</p>
      </div>
    `;
    return;
  }

  const labels = sorted.map(s => s.period.label);
  const saldos = sorted.map(s => s.saldo.final);
  const egresos = sorted.map(s =>
    s.movements.filter(m => m.importe < 0 && m.tipo !== 'saldo_inicial').reduce((sum, m) => sum + Math.abs(m.importe), 0)
  );
  const ingresos = sorted.map(s =>
    s.movements.filter(m => m.importe > 0 && m.tipo !== 'saldo_inicial').reduce((sum, m) => sum + m.importe, 0)
  );
  const compras = sorted.map(s => s.debitPurchases.reduce((sum, p) => sum + p.importe, 0));

  // Summary cards — totals across all months
  const totalEgresos = egresos.reduce((a, b) => a + b, 0);
  const totalIngresos = ingresos.reduce((a, b) => a + b, 0);
  const totalCompras = compras.reduce((a, b) => a + b, 0);
  const avgEgresos = totalEgresos / sorted.length;

  // Per-month table rows
  const monthRows = sorted.map((s, i) => `
    <tr>
      <td class="mono">${escHtml(s.period.label)}</td>
      <td class="amount-neutral text-right">${formatCurrency(s.saldo.initial)}</td>
      <td class="amount-positive text-right">${formatCurrency(ingresos[i])}</td>
      <td class="amount-negative text-right">${formatCurrency(egresos[i])}</td>
      <td class="amount-negative text-right">${formatCurrency(compras[i])}</td>
      <td class="amount-neutral text-right">${formatCurrency(s.saldo.final)}</td>
      <td class="text-right" style="color:${ingresos[i] - egresos[i] >= 0 ? 'var(--positive)' : 'var(--negative)'}">
        ${formatCurrency(ingresos[i] - egresos[i])}
      </td>
    </tr>
  `).join('');

  // Category totals across all months
  const allCats = new Set<string>();
  sorted.forEach(s => s.categoryTotals.categories.forEach(c => allCats.add(c.nombre)));
  const catTotals = [...allCats].map(cat => {
    const total = sorted.reduce((sum, s) => {
      const found = s.categoryTotals.categories.find(c => c.nombre === cat);
      return sum + (found?.monto ?? 0);
    }, 0);
    return { cat, total };
  }).sort((a, b) => b.total - a.total);

  const catRows = catTotals.map(({ cat, total }) => {
    const cells = sorted.map(s => {
      const found = s.categoryTotals.categories.find(c => c.nombre === cat);
      return found
        ? `<td class="amount-neutral text-right">${formatCurrency(found.monto)}</td>`
        : '<td class="text-right" style="color:var(--text-muted)">—</td>';
    }).join('');
    return `<tr><td>${escHtml(cat)}</td>${cells}<td class="amount-negative text-right">${formatCurrency(total)}</td></tr>`;
  }).join('');
  const catHeaderCells = sorted.map(s => `<th class="text-right">${escHtml(s.period.label)}</th>`).join('');

  content.innerHTML = `
    <div class="top-bar">
      <h1>Resumen global</h1>
      <span class="period-badge">${sorted.length} mes${sorted.length !== 1 ? 'es' : ''}</span>
    </div>

    <div class="summary-grid" style="margin-bottom:24px">
      <div class="card">
        <div class="card-title">Total ingresos</div>
        <div class="card-value positive">${formatCurrency(totalIngresos)}</div>
        <div class="card-sub">acumulado</div>
      </div>
      <div class="card">
        <div class="card-title">Total egresos</div>
        <div class="card-value negative">${formatCurrency(totalEgresos)}</div>
        <div class="card-sub">acumulado</div>
      </div>
      <div class="card">
        <div class="card-title">Total compras débito</div>
        <div class="card-value negative">${formatCurrency(totalCompras)}</div>
        <div class="card-sub">acumulado</div>
      </div>
      <div class="card">
        <div class="card-title">Egreso promedio/mes</div>
        <div class="card-value">${formatCurrency(avgEgresos)}</div>
        <div class="card-sub">sobre ${sorted.length} mes${sorted.length !== 1 ? 'es' : ''}</div>
      </div>
    </div>

    ${sorted.length > 1 ? `
    <div class="charts-grid" style="margin-bottom:24px">
      <div class="card">
        <div class="card-title" style="margin-bottom:16px">Egresos e ingresos por mes</div>
        <div class="chart-wrapper"><canvas id="chartCompareBar"></canvas></div>
      </div>
      <div class="card">
        <div class="card-title" style="margin-bottom:16px">Evolución del saldo</div>
        <div class="chart-wrapper"><canvas id="chartCompareLine"></canvas></div>
      </div>
    </div>
    ` : ''}

    <div class="section-header">
      <span class="section-title">Detalle por mes</span>
    </div>
    <div class="table-container" style="margin-bottom:24px">
      <table>
        <thead>
          <tr>
            <th>Período</th>
            <th class="text-right">Saldo inicial</th>
            <th class="text-right">Ingresos</th>
            <th class="text-right">Egresos</th>
            <th class="text-right">Compras débito</th>
            <th class="text-right">Saldo final</th>
            <th class="text-right">Resultado</th>
          </tr>
        </thead>
        <tbody>${monthRows}</tbody>
      </table>
    </div>

    ${catTotals.length > 0 ? `
    <div class="section-header">
      <span class="section-title">Categorías por mes</span>
    </div>
    <div class="table-container">
      <table>
        <thead>
          <tr><th>Categoría</th>${catHeaderCells}<th class="text-right">Total</th></tr>
        </thead>
        <tbody>${catRows}</tbody>
      </table>
    </div>
    ` : ''}
  `;

  if (sorted.length > 1) {
    const barCtx = (document.getElementById('chartCompareBar') as HTMLCanvasElement).getContext('2d')!;
    chartInstances['compareBar'] = new Chart(barCtx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Egresos', data: egresos, backgroundColor: 'rgba(243,139,168,0.75)', borderRadius: 4 },
          { label: 'Ingresos', data: ingresos, backgroundColor: 'rgba(166,227,161,0.75)', borderRadius: 4 },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom' } },
        scales: {
          y: { ticks: { callback: (v: number) => formatCurrencyShort(v), font: { size: 10 } } },
          x: { ticks: { font: { size: 10 } } },
        },
      },
    });

    const lineCtx = (document.getElementById('chartCompareLine') as HTMLCanvasElement).getContext('2d')!;
    chartInstances['compareLine'] = new Chart(lineCtx, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: 'Saldo final', data: saldos,
          borderColor: '#cba6f7', backgroundColor: 'rgba(203,166,247,0.08)',
          tension: 0.3, fill: true,
          pointBackgroundColor: '#cba6f7', pointRadius: 4,
        }],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { ticks: { callback: (v: number) => formatCurrencyShort(v), font: { size: 10 } } },
          x: { ticks: { font: { size: 10 } } },
        },
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Buscar — búsqueda global en todos los meses
// ---------------------------------------------------------------------------

function renderBuscar(): void {
  const content = document.getElementById('tabContent')!;

  content.innerHTML = `
    <div class="top-bar"><h1>Buscar</h1></div>

    <div class="card" style="margin-bottom:20px">
      <div class="buscar-filters">
        <div class="buscar-filter-group" style="flex:2;min-width:200px">
          <label class="buscar-label">Descripción</label>
          <input class="filter-input" id="buscarDesc" type="text" placeholder="Ej: mercadopago, sueldo..." />
        </div>
        <div class="buscar-filter-group">
          <label class="buscar-label">Monto mínimo</label>
          <input class="filter-input" id="buscarMontoMin" type="number" placeholder="0" />
        </div>
        <div class="buscar-filter-group">
          <label class="buscar-label">Monto máximo</label>
          <input class="filter-input" id="buscarMontoMax" type="number" placeholder="Sin límite" />
        </div>
        <div class="buscar-filter-group">
          <label class="buscar-label">Desde</label>
          <input class="filter-input" id="buscarDesde" type="date" />
        </div>
        <div class="buscar-filter-group">
          <label class="buscar-label">Hasta</label>
          <input class="filter-input" id="buscarHasta" type="date" />
        </div>
        <div class="buscar-filter-group">
          <label class="buscar-label">Tipo</label>
          <select class="filter-select" id="buscarTipo" style="width:100%">
            <option value="">Todos</option>
            <option value="compra_debito">Compras débito</option>
            <option value="ingreso_transferencia">Transf. recibidas</option>
            <option value="egreso_transferencia">Transf. enviadas</option>
            <option value="ingreso_sueldo">Sueldo</option>
            <option value="debito_automatico">Débitos automáticos</option>
            <option value="pago_tarjeta">Pagos tarjeta</option>
            <option value="compra_exterior">Compras exterior</option>
            <option value="impuesto">Impuestos</option>
            <option value="otro">Otros</option>
            ${categories.length > 0 ? `<optgroup label="Categorías personalizadas">
              ${categories.map(c => `<option value="custom:${c.id}">${escHtml(c.name)}</option>`).join('')}
            </optgroup>` : ''}
          </select>
        </div>
      </div>
    </div>

    <div id="buscarResultados"></div>
  `;

  const run = () => runBuscar();
  document.getElementById('buscarDesc')!.addEventListener('input', run);
  document.getElementById('buscarMontoMin')!.addEventListener('input', run);
  document.getElementById('buscarMontoMax')!.addEventListener('input', run);
  document.getElementById('buscarDesde')!.addEventListener('input', run);
  document.getElementById('buscarHasta')!.addEventListener('input', run);
  document.getElementById('buscarTipo')!.addEventListener('change', run);

  run();
}

function runBuscar(): void {
  const desc = (document.getElementById('buscarDesc') as HTMLInputElement).value.toLowerCase().trim();
  const montoMin = parseFloat((document.getElementById('buscarMontoMin') as HTMLInputElement).value);
  const montoMax = parseFloat((document.getElementById('buscarMontoMax') as HTMLInputElement).value);
  const desde = (document.getElementById('buscarDesde') as HTMLInputElement).value;
  const hasta = (document.getElementById('buscarHasta') as HTMLInputElement).value;
  const tipo = (document.getElementById('buscarTipo') as HTMLSelectElement).value;

  const noFilters = !desc && isNaN(montoMin) && isNaN(montoMax) && !desde && !hasta && !tipo;

  if (noFilters) {
    document.getElementById('buscarResultados')!.innerHTML = `
      <div class="no-data" style="padding:48px">Usá los filtros de arriba para buscar en todos tus resúmenes.</div>
    `;
    return;
  }

  type ResultRow = { stmt: ParsedStatement; m: Movement };
  const results: ResultRow[] = [];

  for (const stmt of statements) {
    for (const m of stmt.movements) {
      if (m.tipo === 'saldo_inicial') continue;
      if (desc && !m.descripcion.toLowerCase().includes(desc)) continue;
      if (tipo) {
        if (tipo.startsWith('custom:')) {
          if (m.customCategory !== tipo.slice(7)) continue;
        } else if (m.tipo !== tipo) continue;
      }
      const abs = Math.abs(m.importe);
      if (!isNaN(montoMin) && abs < montoMin) continue;
      if (!isNaN(montoMax) && abs > montoMax) continue;
      if (desde || hasta) {
        const parts = m.fecha.split('/');
        if (parts.length === 3) {
          const year = parts[2].length === 2 ? '20' + parts[2] : parts[2];
          const iso = `${year}-${parts[1].padStart(2,'0')}-${parts[0].padStart(2,'0')}`;
          if (desde && iso < desde) continue;
          if (hasta && iso > hasta) continue;
        }
      }
      results.push({ stmt, m });
    }
  }

  // Sort by date descending
  results.sort((a, b) => parseDateSortKey(b.m.fecha) - parseDateSortKey(a.m.fecha));

  const container = document.getElementById('buscarResultados')!;

  if (results.length === 0) {
    container.innerHTML = '<div class="no-data">No se encontraron movimientos con esos filtros.</div>';
    return;
  }

  const totalImporte = results.reduce((s, r) => s + r.m.importe, 0);
  const rows = results.map(({ stmt, m }) => `
    <tr>
      <td class="mono">${escHtml(m.fecha)}</td>
      <td style="color:var(--text-muted);font-size:12px">${escHtml(stmt.period.label)}</td>
      <td>${escHtml(m.descripcion)}</td>
      <td>${renderMovementBadge(m)}</td>
      <td class="${m.importe >= 0 ? 'amount-positive' : 'amount-negative'} text-right">${formatCurrency(m.importe)}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="section-header">
      <span class="section-title">${results.length} resultado${results.length !== 1 ? 's' : ''}</span>
      <span class="section-subtitle">total: <span class="${totalImporte >= 0 ? '' : ''}" style="color:${totalImporte >= 0 ? 'var(--positive)' : 'var(--negative)'};font-weight:600">${formatCurrency(totalImporte)}</span></span>
    </div>
    <div class="table-container">
      <table>
        <thead>
          <tr>
            <th>Fecha</th><th>Período</th><th>Descripción</th><th>Tipo</th>
            <th class="text-right">Importe</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Categorías — pantalla dedicada
// ---------------------------------------------------------------------------

function renderCategorias(): void {
  const content = document.getElementById('tabContent')!;

  const catCards = categories.map(cat => `
    <div class="cat-card">
      <div class="cat-card-header">
        <div class="cat-color-swatch" style="background:${cat.color}"></div>
        <span class="cat-name">${escHtml(cat.name)}</span>
        <span class="cat-meta">${cat.patterns.length} patrón${cat.patterns.length !== 1 ? 'es' : ''}</span>
        <button class="cat-btn danger" data-action="delete-cat" data-catid="${cat.id}">Eliminar</button>
      </div>
      <div class="cat-patterns-area">
        <div class="pattern-list">
          ${cat.patterns.map((p, i) => `
            <span class="pattern-chip">
              ${escHtml(p)}
              <button data-action="remove-pattern" data-catid="${cat.id}" data-idx="${i}" title="Eliminar">×</button>
            </span>
          `).join('')}
          ${cat.patterns.length === 0 ? '<span style="color:var(--text-muted);font-size:12px">Sin patrones todavía — agregá uno abajo</span>' : ''}
        </div>
        <div class="pattern-add-row">
          <input class="pattern-input" data-catid="${cat.id}" type="text" placeholder="regex o texto, ej: netflix|spotify" />
          <button class="pattern-add-btn" data-action="add-pattern" data-catid="${cat.id}">Agregar patrón</button>
        </div>
      </div>
    </div>
  `).join('');

  content.innerHTML = `
    <div class="top-bar"><h1>Categorías</h1></div>

    <div class="card" style="margin-bottom:24px">
      <div class="section-title" style="margin-bottom:12px">Nueva categoría</div>
      <div class="new-cat-row">
        <input class="new-cat-name" id="newCatName" type="text" placeholder="Nombre de la categoría" />
        <input class="new-cat-color" id="newCatColor" type="color" value="#cba6f7" />
        <button class="new-cat-add" id="btnCreateCat">Agregar</button>
      </div>
      <p style="margin-top:10px;font-size:12px;color:var(--text-muted)">
        Los patrones son expresiones regulares (case-insensitive) comparadas contra la descripción de cada movimiento.
      </p>
    </div>

    ${categories.length > 0
      ? `<div class="section-header">
           <span class="section-title">Categorías existentes</span>
           <span class="section-subtitle">${categories.length} en total</span>
         </div>
         <div id="catList">${catCards}</div>`
      : '<div class="no-data">Todavía no creaste ninguna categoría.</div>'
    }
  `;

  content.addEventListener('click', handleCategoriasClick);
  document.getElementById('btnCreateCat')!.addEventListener('click', handleCreateCategory);
  document.getElementById('newCatName')!.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') handleCreateCategory();
  });
}

function handleCategoriasClick(e: Event): void {
  const btn = (e.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
  if (!btn) return;
  const action = btn.dataset.action!;
  const catId = btn.dataset.catid!;

  if (action === 'delete-cat') {
    deleteCategory(catId);
  } else if (action === 'add-pattern') {
    const input = document.querySelector(`.pattern-input[data-catid="${catId}"]`) as HTMLInputElement;
    addPattern(catId, input);
  } else if (action === 'remove-pattern') {
    removePattern(catId, parseInt(btn.dataset.idx!));
  }
}

async function handleCreateCategory(): Promise<void> {
  const nameInput = document.getElementById('newCatName') as HTMLInputElement;
  const colorInput = document.getElementById('newCatColor') as HTMLInputElement;
  const name = nameInput.value.trim();
  if (!name) {
    showToast('Ingresá un nombre para la categoría', 'error');
    nameInput.focus();
    return;
  }
  categories.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name,
    color: colorInput.value,
    patterns: [],
  });
  await reapplyAndSave();
  showToast(`Categoría "${name}" creada`, 'success');
  renderCategorias();
}

async function deleteCategory(id: string): Promise<void> {
  categories = categories.filter(c => c.id !== id);
  await reapplyAndSave();
  showToast('Categoría eliminada', 'success');
  renderCategorias();
  if (activeTab === 'movimientos' && currentIdx >= 0) renderMovimientos(statements[currentIdx]);
}

async function addPattern(catId: string, input: HTMLInputElement): Promise<void> {
  const pattern = input.value.trim();
  if (!pattern) {
    showToast('Ingresá un patrón', 'error');
    input.focus();
    return;
  }
  const cat = categories.find(c => c.id === catId);
  if (!cat) return;
  cat.patterns.push(pattern);
  await reapplyAndSave();
  renderCategorias();
}

async function removePattern(catId: string, idx: number): Promise<void> {
  const cat = categories.find(c => c.id === catId);
  if (!cat) return;
  cat.patterns.splice(idx, 1);
  await reapplyAndSave();
  renderCategorias();
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function formatCurrency(value: number): string {
  if (value === undefined || value === null || isNaN(value)) return '$ 0,00';
  const abs = Math.abs(value);
  const parts = abs.toFixed(2).split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const formatted = parts.join(',');
  return (value < 0 ? '-$ ' : '$ ') + formatted;
}

function formatCurrencyShort(value: number): string {
  if (Math.abs(value) >= 1_000_000) return '$ ' + (value / 1_000_000).toFixed(1) + 'M';
  if (Math.abs(value) >= 1_000) return '$ ' + (value / 1_000).toFixed(0) + 'K';
  return '$ ' + value.toFixed(0);
}

function movementTypeLabel(tipo: MovementType): string {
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

function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

function showLoading(show: boolean): void {
  document.getElementById('loadingOverlay')!.style.display = show ? 'flex' : 'none';
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function showToast(message: string, type: 'success' | 'error' = 'success'): void {
  const toast = document.getElementById('toast')!;
  toast.textContent = message;
  toast.className = `toast ${type} show`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove('show');
  }, 3000);
}
