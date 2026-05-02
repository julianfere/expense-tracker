/**
 * app.ts — Renderer process entry point.
 * Imports shared modules and wires everything together.
 */

import type {
  Period, Saldo, Category, CategoryTotals, MovementType, Movement,
  DebitPurchase, CreditConsumo, CreditCard, ParsedStatement,
  CustomCategory, RecurringItem, ToastAction, ElectronAPI, FixedExpense,
} from './types.js';

import {
  formatCurrency, formatCurrencyShort, movementTypeLabel,
  escHtml, parseDateSortKey as _parseDateSortKey,
} from './formatting.js';

// local alias so existing code continues to work without changes
const parseDateSortKey = _parseDateSortKey;

import {
  showLoading, showToast, showConfirmModal, showErrorModal, showBankSelectModal,
} from './ui-helpers.js';

const api = (): ElectronAPI => (window as unknown as { electronAPI: ElectronAPI }).electronAPI;

declare const Chart: any;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const CAT_COLORS = [
  '#00e5ff', // cyan
  '#00e676', // green
  '#ffe033', // yellow
  '#ff8c00', // orange
  '#ff4444', // red
  '#ff4de8', // magenta
  '#b87fff', // lavender
  '#5c9dff', // blue
  '#aaff44', // lime
] as const;

let statements: ParsedStatement[] = [];
let currentIdx = -1;
let activeTab = 'dashboard';
const chartInstances: Record<string, any> = {};
let categories: CustomCategory[] = [];
let pendingDeletedCategory: { cat: CustomCategory; idx: number; timer: ReturnType<typeof setTimeout> } | null = null;
let movCurrentPage = 1;
const MOV_PAGE_SIZE = 50;
let buscarCurrentPage = 1;
const BUSCAR_PAGE_SIZE = 50;
let fixedExpenses: FixedExpense[] = [];

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', async () => {
  Chart.defaults.color = '#999999';
  Chart.defaults.borderColor = '#2a2a2a';

  [statements, categories, fixedExpenses] = await Promise.all([
    api().loadStatements(),
    api().loadCategories(),
    api().loadFixedExpenses(),
  ]);

  // Re-apply categories silently in case patterns changed between sessions.
  // Also backfill bankId/bankName for statements saved before the adapter pattern.
  statements = statements.map(s => {
    const legacy = s as Partial<ParsedStatement>;
    return {
      ...s,
      bankId: legacy.bankId ?? 'santander',
      bankName: legacy.bankName ?? 'Santander Argentina',
      movements: applyCategories(s.movements, categories),
    };
  });


  renderSidebar();
  if (statements.length > 0) selectStatement(0);

  document.getElementById('btnAddPdf')!.addEventListener('click', loadPdf);
  document.getElementById('btnAddPdfMain')!.addEventListener('click', loadPdf);

  document.getElementById('tbMinimize')!.addEventListener('click', () => api().windowMinimize());
  document.getElementById('tbMaximize')!.addEventListener('click', () => api().windowMaximize());
  document.getElementById('tbClose')!.addEventListener('click', () => api().windowClose());

  // Theme toggle
  const savedTheme = localStorage.getItem('theme') ?? 'dark';
  if (savedTheme === 'light') document.documentElement.classList.add('light');
  document.getElementById('tbTheme')!.addEventListener('click', () => {
    const isLight = document.documentElement.classList.toggle('light');
    localStorage.setItem('theme', isLight ? 'light' : 'dark');
  });

  // Shortcuts modal
  document.getElementById('tbShortcuts')!.addEventListener('click', showShortcutsModal);

  document.getElementById('tabNav')!.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.tab-btn') as HTMLButtonElement | null;
    if (!btn) return;
    const tab = btn.dataset.tab;
    if (!tab) return;
    // These tabs work even without a loaded statement
    if (tab === 'categorias' || tab === 'comparar' || tab === 'buscar' || tab === 'gastos-fijos') {
      document.getElementById('emptyState')!.style.display = 'none';
      document.getElementById('contentWrapper')!.style.display = 'flex';
    }
    switchTab(tab);
  });

  document.addEventListener('keydown', (e: KeyboardEvent) => {
    const tag = (document.activeElement as HTMLElement)?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === 'Escape') {
      const overlay = document.querySelector('.modal-overlay');
      if (overlay) {
        (overlay.querySelector('#confirmModalClose') as HTMLElement | null)?.dispatchEvent(new MouseEvent('click'));
        (overlay.querySelector('#errModalClose') as HTMLElement | null)?.dispatchEvent(new MouseEvent('click'));
      }
      return;
    }

    if (isTyping) return;

    if (e.ctrlKey && e.key === 'o') {
      e.preventDefault();
      loadPdf();
      return;
    }

    if (e.ctrlKey && e.key === 'f') {
      e.preventDefault();
      switchTab('buscar');
      requestAnimationFrame(() => {
        (document.getElementById('buscarDesc') as HTMLInputElement | null)?.focus();
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Shortcuts modal
// ---------------------------------------------------------------------------

function showShortcutsModal(): void {
  const existing = document.querySelector('.modal-overlay');
  if (existing) return;

  const shortcuts = [
    { section: 'Navegación' },
    { keys: ['Ctrl', 'O'], desc: 'Agregar PDF' },
    { keys: ['Ctrl', 'F'], desc: 'Buscar movimientos' },
    { keys: ['Esc'], desc: 'Cerrar modal / diálogo' },
    { section: 'Ventana' },
    { keys: ['Alt', 'F4'], desc: 'Cerrar aplicación' },
  ];

  const rows = shortcuts.map(s => {
    if ('section' in s) {
      return `<div class="shortcuts-section-title">${s.section}</div>`;
    }
    const keys = s.keys.map((k: string) => `<span class="kbd">${k}</span>`).join('');
    return `
      <div class="shortcut-keys">${keys}</div>
      <div class="shortcut-desc">${s.desc}</div>
    `;
  }).join('');

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal shortcuts-modal">
      <div class="modal-header">
        <h2>Atajos de teclado</h2>
        <button class="modal-close" id="shortcutsClose">×</button>
      </div>
      <div class="modal-body">
        <div class="shortcuts-grid">${rows}</div>
      </div>
    </div>
  `;

  const close = () => overlay.remove();
  overlay.querySelector('#shortcutsClose')!.addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.body.appendChild(overlay);
}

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
      let result = await api().parsePdf(filePath);

      if (result.needsManualSelection) {
        showLoading(false);
        const bankId = await showBankSelectModal(result.availableBanks ?? []);
        showLoading(true);
        if (!bankId) {
          errors++;
          continue;
        }
        result = await api().parsePdf(filePath, bankId);
      }

      if (!result.success || !result.data) {
        errors++;
        console.error(`Error en ${filePath}: ${result.error}`);
        continue;
      }

      const stmt = result.data;
      stmt.movements = applyCategories(stmt.movements, categories);

      // Validación crítica: PDF no reconocido por el parser
      if (!stmt.period.label || stmt.period.label.trim() === '') {
        errors++;
        showLoading(false);
        await showErrorModal('PDF no reconocido', `
          <p style="margin-bottom:12px">No se pudo extraer el período del archivo:</p>
          <code style="font-size:12px;color:var(--text-muted);word-break:break-all">${escHtml(filePath)}</code>
          <ul style="margin-top:14px;padding-left:18px">
            <li>Verificá que sea un resumen de cuenta compatible</li>
            <li>El PDF no debe estar protegido con contraseña</li>
            <li>Si el archivo está corrupto, descargalo nuevamente desde el homebanking</li>
            <li>No se soportan resúmenes de tarjeta de crédito por separado</li>
          </ul>
        `);
        showLoading(true);
        continue;
      }
      // Advertencia: sin movimientos (puede ser válido para un mes sin actividad)
      if (stmt.movements.length === 0) {
        showToast(`${stmt.period.label}: sin movimientos detectados`, 'error');
      }
      // Advertencia: saldos en cero
      if (stmt.saldo.final === 0 && stmt.saldo.initial === 0) {
        showToast(`${stmt.period.label}: saldos en cero, puede haber error de lectura`, 'error');
      }

      const exists = statements.findIndex(
        s => s.bankId === stmt.bankId && s.period.label === stmt.period.label,
      );
      if (exists >= 0) {
        showLoading(false);
        const confirmed = await showConfirmModal(
          'Resumen duplicado',
          `Ya existe el resumen de <strong>${escHtml(stmt.period.label)}</strong> de <strong>${escHtml(stmt.bankName)}</strong>.<br>¿Querés reemplazarlo?`,
          'Reemplazar',
          'Cancelar'
        );
        showLoading(true);
        if (!confirmed) continue;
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

    statements.sort((a, b) => {
      const bankCmp = (a.bankName ?? '').localeCompare(b.bankName ?? '');
      if (bankCmp !== 0) return bankCmp;
      return comparePeriods(b.period, a.period);
    });
    await api().saveStatements(statements);
    renderSidebar();

    const lastStmt = lastLabel ? statements.find(s => s.period.label === lastLabel) : null;
    const newIdx = lastStmt ? statements.indexOf(lastStmt) : 0;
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

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

const MONTH_SHORT: Record<string, string> = {
  'Enero': 'Ene', 'Febrero': 'Feb', 'Marzo': 'Mar', 'Abril': 'Abr',
  'Mayo': 'May', 'Junio': 'Jun', 'Julio': 'Jul', 'Agosto': 'Ago',
  'Septiembre': 'Sep', 'Octubre': 'Oct', 'Noviembre': 'Nov', 'Diciembre': 'Dic',
};

// Keys: "bankId" for collapsed banks, "bankId::year" for collapsed years
const collapsedGroups = new Set<string>();

function renderSidebar(): void {
  const list = document.getElementById('statementList')!;
  list.innerHTML = '';

  if (statements.length === 0) {
    list.innerHTML = '<li class="statement-empty">Sin resúmenes cargados</li>';
    return;
  }

  // Group by bank → year → statements
  const byBank: Record<string, { bankName: string; byYear: Record<string, { stmt: ParsedStatement; idx: number }[]> }> = {};
  statements.forEach((stmt, idx) => {
    const bankId = stmt.bankId ?? 'desconocido';
    const bankName = stmt.bankName ?? bankId;
    const parts = stmt.period.label.split(' ');
    const year = parts[parts.length - 1] ?? 'Sin año';

    if (!byBank[bankId]) byBank[bankId] = { bankName, byYear: {} };
    if (!byBank[bankId].byYear[year]) byBank[bankId].byYear[year] = [];
    byBank[bankId].byYear[year].push({ stmt, idx });
  });

  const multipleBanks = Object.keys(byBank).length > 1;

  for (const [bankId, { bankName, byYear }] of Object.entries(byBank)) {
    const bankCollapsed = collapsedGroups.has(bankId);
    const bankHasActive = Object.values(byYear).flat().some(({ idx }) => idx === currentIdx);

    // Bank header — only render when there are multiple banks
    if (multipleBanks) {
      const bankLi = document.createElement('li');
      bankLi.className = 'stmt-bank-group' + (bankCollapsed ? ' collapsed' : '') + (bankHasActive && bankCollapsed ? ' has-active' : '');
      bankLi.innerHTML = `
        <span class="stmt-bank-label">${escHtml(bankName)}</span>
        <span class="stmt-year-arrow">›</span>
      `;
      bankLi.addEventListener('click', () => {
        if (collapsedGroups.has(bankId)) collapsedGroups.delete(bankId);
        else collapsedGroups.add(bankId);
        renderSidebar();
      });
      list.appendChild(bankLi);
      if (bankCollapsed) continue;
    }

    const years = Object.keys(byYear).sort((a, b) => parseInt(b) - parseInt(a));

    for (const year of years) {
      const items = byYear[year];
      const yearKey = `${bankId}::${year}`;
      const yearCollapsed = collapsedGroups.has(yearKey);
      const yearHasActive = items.some(({ idx }) => idx === currentIdx);

      const yearLi = document.createElement('li');
      yearLi.className = 'stmt-year-group' + (multipleBanks ? ' indented' : '') + (yearCollapsed ? ' collapsed' : '') + (yearHasActive && yearCollapsed ? ' has-active' : '');
      yearLi.innerHTML = `
        <span class="stmt-year-label">${year}</span>
        <span class="stmt-year-arrow">›</span>
      `;
      yearLi.addEventListener('click', () => {
        if (collapsedGroups.has(yearKey)) collapsedGroups.delete(yearKey);
        else collapsedGroups.add(yearKey);
        renderSidebar();
      });
      list.appendChild(yearLi);

      if (yearCollapsed) continue;

      for (const { stmt, idx } of items) {
        const parts = stmt.period.label.split(' ');
        const monthFull = parts[0] ?? '';
        const monthShort = MONTH_SHORT[monthFull] ?? monthFull;

        const li = document.createElement('li');
        li.className = 'statement-item' + (multipleBanks ? ' indented-2' : '') + (idx === currentIdx ? ' active' : '');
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
  if (tab === 'gastos-fijos') { renderGastosFijos(); return; }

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

    <div id="budgetSection"></div>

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

  // Budget section
  const budgetCats = categories.filter(c => c.budgetLimit != null && c.budgetLimit > 0);
  if (budgetCats.length > 0) {
    const catSpending = getCategorySpending(stmt);
    const budgetCards = budgetCats.map(cat => {
      const spent = catSpending.get(cat.id) ?? 0;
      const limit = cat.budgetLimit!;
      const pct = Math.min((spent / limit) * 100, 100).toFixed(1);
      const exceeded = spent > limit;
      return `
        <div class="budget-card${exceeded ? ' budget-exceeded' : ''}">
          <div class="budget-card-header">
            <span class="cat-color-swatch" style="background:${cat.color}"></span>
            <span class="budget-cat-name">${escHtml(cat.name)}</span>
            ${exceeded ? '<span class="budget-warning-badge">⚠ Excedido</span>' : ''}
          </div>
          <div class="budget-bar-track">
            <div class="budget-bar-fill${exceeded ? ' exceeded' : ''}" style="width:${pct}%"></div>
          </div>
          <div class="budget-amounts">
            <span class="${exceeded ? 'amount-negative' : ''}">${formatCurrency(spent)}</span>
            <span style="color:var(--text-muted)">/ ${formatCurrency(limit)}</span>
          </div>
        </div>
      `;
    }).join('');
    document.getElementById('budgetSection')!.innerHTML = `
      <div class="section-header">
        <span class="section-title">Presupuesto mensual</span>
      </div>
      <div class="budget-grid">${budgetCards}</div>
    `;
  }

  if (stmt.categoryTotals.categories.length > 0) {
    const ctx = (document.getElementById('chartDonut') as HTMLCanvasElement).getContext('2d')!;
    chartInstances['donut'] = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: stmt.categoryTotals.categories.map(c => c.nombre),
        datasets: [{
          data: stmt.categoryTotals.categories.map(c => c.monto),
          backgroundColor: ['#00e5ff','#00e676','#ffe033','#ff8c00','#b87fff','#5c9dff','#ff4de8','#aaff44','#ff4444'],
          borderWidth: 2,
          borderColor: '#0f0f0f',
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
          backgroundColor: 'rgba(0,229,255,0.5)',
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

function getCategorySpending(stmt: ParsedStatement): Map<string, number> {
  const result = new Map<string, number>();
  for (const m of stmt.movements) {
    if (m.importe >= 0 || m.tipo === 'saldo_inicial' || !m.customCategory) continue;
    result.set(m.customCategory, (result.get(m.customCategory) ?? 0) + Math.abs(m.importe));
  }
  return result;
}

function normalizeDescription(desc: string): string {
  return desc
    .toLowerCase()
    .replace(/\d+/g, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectRecurring(stmts: ParsedStatement[]): RecurringItem[] {
  const groups = new Map<string, {
    periods: Set<string>;
    occurrences: { desc: string; importe: number; fecha: string; period: string }[];
  }>();

  for (const stmt of stmts) {
    for (const m of stmt.movements) {
      if (m.tipo === 'saldo_inicial' || m.importe >= 0) continue;
      const key = normalizeDescription(m.descripcion);
      if (key.length < 3) continue;
      if (!groups.has(key)) groups.set(key, { periods: new Set(), occurrences: [] });
      const g = groups.get(key)!;
      g.periods.add(stmt.period.label);
      g.occurrences.push({ desc: m.descripcion, importe: Math.abs(m.importe), fecha: m.fecha, period: stmt.period.label });
    }
  }

  const results: RecurringItem[] = [];
  for (const [, g] of groups) {
    if (g.periods.size < 2) continue;
    const importePromedio = g.occurrences.reduce((s, o) => s + o.importe, 0) / g.occurrences.length;
    const descFreq = new Map<string, number>();
    g.occurrences.forEach(o => descFreq.set(o.desc, (descFreq.get(o.desc) ?? 0) + 1));
    const topDesc = [...descFreq.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const latest = [...g.occurrences].sort((a, b) => parseDateSortKey(b.fecha) - parseDateSortKey(a.fecha))[0];
    results.push({ descripcion: topDesc, mesesCount: g.periods.size, importePromedio, importeUltimo: latest.importe, ultimaFecha: latest.fecha, ultimoPeriodo: latest.period });
  }
  return results.sort((a, b) => b.mesesCount - a.mesesCount || b.importePromedio - a.importePromedio);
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
  movCurrentPage = 1;
  renderMovimientosTable(stmt.movements, '', '', 1);

  document.getElementById('movSearch')!.addEventListener('input', (e) => {
    const search = (e.target as HTMLInputElement).value;
    const filter = (document.getElementById('movFilter') as HTMLSelectElement).value;
    movCurrentPage = 1;
    renderMovimientosTable(stmt.movements, search, filter, 1);
  });

  document.getElementById('movFilter')!.addEventListener('change', (e) => {
    const filter = (e.target as HTMLSelectElement).value;
    const search = (document.getElementById('movSearch') as HTMLInputElement).value;
    movCurrentPage = 1;
    renderMovimientosTable(stmt.movements, search, filter, 1);
  });
}

function renderMovimientosTable(movements: Movement[], search: string, filter: string, page: number = movCurrentPage): void {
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

  const total = filtered.length;
  const container = document.getElementById('movTable')!;

  if (total === 0) {
    container.innerHTML = '<div class="no-data">No hay movimientos que coincidan con los filtros.</div>';
    return;
  }

  const totalPages = Math.max(1, Math.ceil(total / MOV_PAGE_SIZE));
  movCurrentPage = Math.max(1, Math.min(page, totalPages));
  const start = (movCurrentPage - 1) * MOV_PAGE_SIZE;
  const pageRows = filtered.slice(start, start + MOV_PAGE_SIZE);

  const rows = pageRows.map(m => `
    <tr>
      <td class="mono">${escHtml(m.fecha)}</td>
      <td>${escHtml(m.descripcion)}</td>
      <td>${renderMovementBadge(m)}</td>
      <td class="${m.importe >= 0 ? 'amount-positive' : 'amount-negative'} text-right">${formatCurrency(m.importe)}</td>
      <td class="amount-neutral text-right">${formatCurrency(m.saldo)}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    ${totalPages > 1 ? `
    <div class="pagination-bar">
      <span class="pagination-info">${total} movimiento${total !== 1 ? 's' : ''}</span>
      <div class="pagination-controls">
        <button class="pagination-btn" id="movPrevBtn" ${movCurrentPage <= 1 ? 'disabled' : ''}>← Anterior</button>
        <span class="pagination-page">Página ${movCurrentPage} de ${totalPages}</span>
        <button class="pagination-btn" id="movNextBtn" ${movCurrentPage >= totalPages ? 'disabled' : ''}>Siguiente →</button>
      </div>
    </div>` : ''}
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

  if (totalPages > 1) {
    document.getElementById('movPrevBtn')?.addEventListener('click', () => {
      const s = (document.getElementById('movSearch') as HTMLInputElement).value;
      const f = (document.getElementById('movFilter') as HTMLSelectElement).value;
      renderMovimientosTable(movements, s, f, movCurrentPage - 1);
    });
    document.getElementById('movNextBtn')?.addEventListener('click', () => {
      const s = (document.getElementById('movSearch') as HTMLInputElement).value;
      const f = (document.getElementById('movFilter') as HTMLSelectElement).value;
      renderMovimientosTable(movements, s, f, movCurrentPage + 1);
    });
  }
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
    <div class="table-container" style="margin-bottom:24px">
      <table>
        <thead>
          <tr><th>Categoría</th>${catHeaderCells}<th class="text-right">Total</th></tr>
        </thead>
        <tbody>${catRows}</tbody>
      </table>
    </div>
    ` : ''}

    ${sorted.length > 1 && categories.length > 0 ? `
    <div class="section-header">
      <span class="section-title">Tendencias por categoría</span>
    </div>
    <div class="card" style="margin-bottom:24px">
      <div class="chart-wrapper" style="height:320px">
        <canvas id="chartCategoryTrends"></canvas>
      </div>
    </div>
    ` : ''}

    <div id="recurrentesSection"></div>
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
          borderColor: '#00e5ff', backgroundColor: 'rgba(0,229,255,0.08)',
          tension: 0.3, fill: true,
          pointBackgroundColor: '#00e5ff', pointRadius: 4,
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

    // Category trends chart
    if (categories.length > 0) {
      const customCatMonthData: { cat: CustomCategory; monthTotals: number[] }[] = [];
      for (const cat of categories) {
        const monthTotals = sorted.map(s =>
          s.movements
            .filter(m => m.customCategory === cat.id && m.importe < 0 && m.tipo !== 'saldo_inicial')
            .reduce((sum, m) => sum + Math.abs(m.importe), 0)
        );
        if (monthTotals.some(v => v > 0)) customCatMonthData.push({ cat, monthTotals });
      }
      if (customCatMonthData.length > 0) {
        const trendCtx = (document.getElementById('chartCategoryTrends') as HTMLCanvasElement).getContext('2d')!;
        chartInstances['categoryTrends'] = new Chart(trendCtx, {
          type: 'bar',
          data: {
            labels,
            datasets: customCatMonthData.map(({ cat, monthTotals }) => ({
              label: cat.name,
              data: monthTotals,
              backgroundColor: (cat.color.length === 7 ? cat.color : CAT_COLORS[0]) + 'bf',
              borderColor: cat.color.length === 7 ? cat.color : CAT_COLORS[0],
              borderWidth: 1,
              borderRadius: 3,
            })),
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 10 } },
              tooltip: { callbacks: { label: (ctx: any) => ` ${ctx.dataset.label}: ${formatCurrency(ctx.raw)}` } },
            },
            scales: {
              x: { ticks: { font: { size: 10 } } },
              y: { ticks: { callback: (v: number) => formatCurrencyShort(v), font: { size: 10 } } },
            },
          },
        });
      }
    }
  }

  // Recurring transactions section
  const recurrentes = detectRecurring(sorted);
  const recSection = document.getElementById('recurrentesSection');
  if (recSection && recurrentes.length > 0) {
    const recRows = recurrentes.map(r => `
      <tr>
        <td>${escHtml(r.descripcion)}</td>
        <td class="text-right">
          <span class="badge" style="background:var(--accent-bg,#1e1e2e);color:var(--accent)">${r.mesesCount} mes${r.mesesCount !== 1 ? 'es' : ''}</span>
        </td>
        <td class="amount-negative text-right">${formatCurrency(r.importePromedio)}</td>
        <td class="mono text-right" style="color:var(--text-muted)">${escHtml(r.ultimaFecha)}</td>
        <td style="color:var(--text-muted);font-size:12px">${escHtml(r.ultimoPeriodo)}</td>
      </tr>
    `).join('');
    recSection.innerHTML = `
      <div class="section-header">
        <span class="section-title">Suscripciones y recurrentes</span>
        <span class="section-subtitle">${recurrentes.length} detectado${recurrentes.length !== 1 ? 's' : ''}</span>
      </div>
      <div class="table-container" style="margin-bottom:24px">
        <table>
          <thead>
            <tr>
              <th>Descripción</th>
              <th class="text-right">Meses</th>
              <th class="text-right">Importe promedio</th>
              <th class="text-right">Última fecha</th>
              <th>Último período</th>
            </tr>
          </thead>
          <tbody>${recRows}</tbody>
        </table>
      </div>
    `;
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

  const run = () => { buscarCurrentPage = 1; runBuscar(1); };
  document.getElementById('buscarDesc')!.addEventListener('input', run);
  document.getElementById('buscarMontoMin')!.addEventListener('input', run);
  document.getElementById('buscarMontoMax')!.addEventListener('input', run);
  document.getElementById('buscarDesde')!.addEventListener('input', run);
  document.getElementById('buscarHasta')!.addEventListener('input', run);
  document.getElementById('buscarTipo')!.addEventListener('change', run);

  run();
}

function runBuscar(page: number = buscarCurrentPage): void {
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

  const total = results.length;
  const totalImporte = results.reduce((s, r) => s + r.m.importe, 0);
  const totalPages = Math.max(1, Math.ceil(total / BUSCAR_PAGE_SIZE));
  buscarCurrentPage = Math.max(1, Math.min(page, totalPages));
  const start = (buscarCurrentPage - 1) * BUSCAR_PAGE_SIZE;
  const pageResults = results.slice(start, start + BUSCAR_PAGE_SIZE);

  const rows = pageResults.map(({ stmt, m }) => `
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
      <span class="section-title">${total} resultado${total !== 1 ? 's' : ''}</span>
      <span class="section-subtitle">total: <span style="color:${totalImporte >= 0 ? 'var(--positive)' : 'var(--negative)'};font-weight:600">${formatCurrency(totalImporte)}</span></span>
    </div>
    ${totalPages > 1 ? `
    <div class="pagination-bar">
      <span class="pagination-info">Mostrando ${start + 1}–${Math.min(start + BUSCAR_PAGE_SIZE, total)} de ${total}</span>
      <div class="pagination-controls">
        <button class="pagination-btn" id="buscarPrevBtn" ${buscarCurrentPage <= 1 ? 'disabled' : ''}>← Anterior</button>
        <span class="pagination-page">Página ${buscarCurrentPage} de ${totalPages}</span>
        <button class="pagination-btn" id="buscarNextBtn" ${buscarCurrentPage >= totalPages ? 'disabled' : ''}>Siguiente →</button>
      </div>
    </div>` : ''}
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

  if (totalPages > 1) {
    document.getElementById('buscarPrevBtn')?.addEventListener('click', () => runBuscar(buscarCurrentPage - 1));
    document.getElementById('buscarNextBtn')?.addEventListener('click', () => runBuscar(buscarCurrentPage + 1));
  }
}

// ---------------------------------------------------------------------------
// Categorías — pantalla dedicada
// ---------------------------------------------------------------------------

// Build candidate patterns to show in the quick-pattern modal
function buildPatternCandidates(descripcion: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (s: string) => { s = s.trim(); if (s.length >= 3 && !seen.has(s)) { seen.add(s); candidates.push(s); } };

  // 1. Merchant extracted from "Compra con tarjeta de debito MERCHANT - tarj nro. XXXX"
  const m1 = descripcion.match(/tarjeta de d[eé]bito\s+(.+?)\s*-\s*tarj(?:eta)?\s+nro/i);
  if (m1) {
    const raw = m1[1].trim();
    add(raw);
    // Mercado Pago: "Merpago*taglio" → "taglio"
    const mp = raw.match(/^(?:merpago|mercadopago)\*(.+)/i);
    if (mp) add(mp[1].trim());
    // Payu: "Payu*ar*nombre" → "nombre"
    const payu = raw.match(/^payu\*[a-z]{2}\*(.+)/i);
    if (payu) add(payu[1].trim());
  }

  // 2. Normalized full description (already stripped of card numbers etc.)
  add(descripcion);

  // 3. First meaningful word(s) — useful for bank-specific prefixes
  const firstWords = descripcion.split(/\s+/).slice(0, 3).join(' ');
  add(firstWords);

  return candidates;
}

function renderUncategorizedPanel(): string {
  if (statements.length === 0) return '';

  const EXPENSE_TYPES = new Set(['compra_debito', 'compra_exterior', 'debito_automatico', 'egreso_transferencia', 'pago_tarjeta', 'impuesto', 'extraccion', 'otro']);

  // Pre-compile all existing patterns to filter out already-covered descriptions
  const compiledPatterns: RegExp[] = [];
  for (const cat of categories) {
    for (const p of cat.patterns) {
      try { compiledPatterns.push(new RegExp(p, 'i')); } catch { /* invalid regex */ }
    }
  }

  const matchesExistingPattern = (desc: string) =>
    compiledPatterns.some(re => re.test(desc));

  // Group uncategorized expense movements by normalized description
  const groups = new Map<string, { descripcion: string; count: number; total: number; ejemplo: string }>();
  for (const stmt of statements) {
    for (const m of stmt.movements) {
      if (m.customCategory || !EXPENSE_TYPES.has(m.tipo) || m.importe >= 0) continue;
      // Skip if already covered by an existing pattern (will be categorized on next reapply)
      if (matchesExistingPattern(m.descripcion)) continue;
      // Normalize: lowercase, strip card number suffixes
      const key = m.descripcion
        .toLowerCase()
        .replace(/\s*-\s*tarj(?:eta)?\s+nro\.?\s*\d+/gi, '')
        .replace(/\s+var\s*\/\s*\d+\s+\d+$/i, '')
        .replace(/\s+\d{6,}/g, '')
        .trim();
      if (key.length < 4) continue;
      const existing = groups.get(key);
      if (existing) {
        existing.count++;
        existing.total += Math.abs(m.importe);
      } else {
        groups.set(key, { descripcion: key, count: 1, total: Math.abs(m.importe), ejemplo: m.descripcion });
      }
    }
  }

  if (groups.size === 0) return '';

  // Sort by count desc, then total desc — top 15
  const sorted = [...groups.values()]
    .sort((a, b) => b.count - a.count || b.total - a.total)
    .slice(0, 15);

  const rows = sorted.map(g => `
    <tr>
      <td style="font-size:12px" title="${escHtml(g.ejemplo)}">${escHtml(g.descripcion)}</td>
      <td class="text-right"><span class="badge" style="background:var(--neutral-bg);color:var(--neutral)">${g.count}×</span></td>
      <td class="amount-negative text-right">${formatCurrency(g.total)}</td>
      <td class="text-right" style="white-space:nowrap">
        <button class="pattern-add-btn" data-action="quick-pattern" data-desc="${escHtml(g.descripcion)}" data-ejemplo="${escHtml(g.ejemplo)}" style="font-size:11px;padding:3px 9px">+ Patrón</button>
      </td>
    </tr>
  `).join('');

  return `
    <div class="section-header">
      <span class="section-title">Sin categorizar</span>
      <span class="section-subtitle">${groups.size} descripcion${groups.size !== 1 ? 'es' : ''} únicas</span>
    </div>
    <div class="table-container" style="margin-bottom:24px">
      <table>
        <thead>
          <tr>
            <th>Descripción</th>
            <th class="text-right">Veces</th>
            <th class="text-right">Total gastado</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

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
        <div class="budget-limit-row">
          <label class="buscar-label">Presupuesto mensual</label>
          <div style="display:flex;gap:8px;align-items:center;margin-top:6px">
            <input class="filter-input budget-limit-input" data-catid="${cat.id}" type="number" min="0" placeholder="Sin límite" value="${cat.budgetLimit ?? ''}" style="max-width:180px" />
            <button class="pattern-add-btn" data-action="save-budget" data-catid="${cat.id}">Guardar</button>
          </div>
        </div>
      </div>
    </div>
  `).join('');

  content.innerHTML = `
    <div class="top-bar"><h1>Categorías</h1></div>

    ${renderUncategorizedPanel()}

    <div class="card" style="margin-bottom:24px">
      <div class="section-title" style="margin-bottom:12px">Nueva categoría</div>
      <div class="new-cat-row">
        <input class="new-cat-name" id="newCatName" type="text" placeholder="Nombre de la categoría" />
        <div class="cat-color-picker" id="catColorPicker">
          ${CAT_COLORS.map(c => `<button class="cat-color-swatch-btn${c === CAT_COLORS[0] ? ' selected' : ''}" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('')}
        </div>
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
  document.getElementById('catColorPicker')!.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.cat-color-swatch-btn') as HTMLElement | null;
    if (!btn) return;
    document.querySelectorAll('#catColorPicker .cat-color-swatch-btn').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
  });
}

function handleQuickPattern(desc: string, ejemplo: string): void {
  if (categories.length === 0) {
    showToast('Creá al menos una categoría primero', 'error');
    return;
  }
  if (document.querySelector('.modal-overlay')) return;

  const candidates = buildPatternCandidates(ejemplo);
  const catOptions = categories.map(c =>
    `<option value="${escHtml(c.id)}">${escHtml(c.name)}</option>`
  ).join('');

  const candidateChips = candidates.map((p, i) => `
    <button class="pattern-chip qp-chip${i === 0 ? ' qp-chip-selected' : ''}"
      data-pattern="${escHtml(p)}" style="cursor:pointer;user-select:none">
      ${escHtml(p)}
    </button>
  `).join('');

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal" style="width:460px">
      <div class="modal-header">
        <h2>Agregar patrón</h2>
        <button class="modal-close" id="qpClose">×</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:16px">
        <div>
          <label class="buscar-label" style="display:block;margin-bottom:8px">Elegí un patrón base</label>
          <div style="display:flex;flex-wrap:wrap;gap:6px">${candidateChips}</div>
        </div>
        <div>
          <label class="buscar-label" style="display:block;margin-bottom:6px">Patrón a guardar</label>
          <input class="filter-input" id="qpPattern" type="text" value="${escHtml(candidates[0] ?? desc)}" style="width:100%" />
          <p style="font-size:11px;color:var(--text-muted);margin-top:5px">Editalo si querés. Se usa como regex (case-insensitive).</p>
        </div>
        <div>
          <label class="buscar-label" style="display:block;margin-bottom:6px">Categoría</label>
          <select class="filter-select" id="qpCategory" style="width:100%">${catOptions}</select>
        </div>
      </div>
      <div class="modal-footer">
        <button class="cat-btn" id="qpCancel">Cancelar</button>
        <button class="pattern-add-btn" id="qpConfirm" style="padding:7px 16px">Agregar patrón</button>
      </div>
    </div>
  `;

  const patternInput = () => overlay.querySelector('#qpPattern') as HTMLInputElement;

  // Chip selection — click a chip to fill the input
  overlay.querySelectorAll('.qp-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      overlay.querySelectorAll('.qp-chip').forEach(c => c.classList.remove('qp-chip-selected'));
      chip.classList.add('qp-chip-selected');
      patternInput().value = (chip as HTMLElement).dataset.pattern ?? '';
      patternInput().focus();
    });
  });

  const close = () => overlay.remove();
  overlay.querySelector('#qpClose')!.addEventListener('click', close);
  overlay.querySelector('#qpCancel')!.addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

  overlay.querySelector('#qpConfirm')!.addEventListener('click', async () => {
    const pattern = patternInput().value.trim();
    const catId = (overlay.querySelector('#qpCategory') as HTMLSelectElement).value;
    if (!pattern) { showToast('Ingresá un patrón', 'error'); return; }
    const cat = categories.find(c => c.id === catId);
    if (!cat) return;
    if (!cat.patterns.includes(pattern)) {
      cat.patterns.push(pattern);
      await reapplyAndSave();
      showToast(`Patrón "${pattern}" agregado a "${cat.name}"`, 'success');
    } else {
      showToast('Ese patrón ya existe en la categoría', 'error');
    }
    close();
    renderCategorias();
  });

  document.body.appendChild(overlay);
  requestAnimationFrame(() => { patternInput().select(); });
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
  } else if (action === 'save-budget') {
    saveBudget(catId);
  } else if (action === 'quick-pattern') {
    handleQuickPattern(btn.dataset.desc!, btn.dataset.ejemplo ?? btn.dataset.desc!);
  }
}

async function handleCreateCategory(): Promise<void> {
  const nameInput = document.getElementById('newCatName') as HTMLInputElement;
  const name = nameInput.value.trim();
  if (!name) {
    showToast('Ingresá un nombre para la categoría', 'error');
    nameInput.focus();
    return;
  }
  const selectedSwatch = document.querySelector('#catColorPicker .cat-color-swatch-btn.selected') as HTMLElement | null;
  const color = selectedSwatch?.dataset.color ?? CAT_COLORS[0];
  categories.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name,
    color,
    patterns: [],
    budgetLimit: null,
  });
  await reapplyAndSave();
  showToast(`Categoría "${name}" creada`, 'success');
  renderCategorias();
}

async function deleteCategory(id: string): Promise<void> {
  // Flush any previous pending deletion before starting a new one
  if (pendingDeletedCategory) {
    clearTimeout(pendingDeletedCategory.timer);
    pendingDeletedCategory = null;
    await reapplyAndSave();
  }

  const originalIdx = categories.findIndex(c => c.id === id);
  const catToDelete = categories[originalIdx];
  if (!catToDelete) return;

  categories = categories.filter(c => c.id !== id);
  renderCategorias();
  if (activeTab === 'movimientos' && currentIdx >= 0) renderMovimientos(statements[currentIdx]);

  const timer = setTimeout(async () => {
    pendingDeletedCategory = null;
    await reapplyAndSave();
  }, 5000);

  pendingDeletedCategory = { cat: catToDelete, idx: originalIdx, timer };

  showToast('Categoría eliminada', 'success', {
    label: 'Deshacer',
    onClick: () => {
      if (!pendingDeletedCategory || pendingDeletedCategory.cat.id !== id) return;
      clearTimeout(pendingDeletedCategory.timer);
      pendingDeletedCategory = null;
      categories.splice(originalIdx, 0, catToDelete);
      renderCategorias();
      if (activeTab === 'movimientos' && currentIdx >= 0) renderMovimientos(statements[currentIdx]);
      showToast('Categoría restaurada', 'success');
    },
  });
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

async function saveBudget(catId: string): Promise<void> {
  const input = document.querySelector(`.budget-limit-input[data-catid="${catId}"]`) as HTMLInputElement;
  if (!input) return;
  const cat = categories.find(c => c.id === catId);
  if (!cat) return;
  const val = parseFloat(input.value);
  cat.budgetLimit = (!input.value.trim() || isNaN(val) || val <= 0) ? null : val;
  await reapplyAndSave();
  showToast('Presupuesto guardado', 'success');
  if (activeTab === 'dashboard' && currentIdx >= 0) renderDashboard(statements[currentIdx]);
}

// ---------------------------------------------------------------------------
// Gastos fijos
// ---------------------------------------------------------------------------

function renderGastosFijos(): void {
  const content = document.getElementById('tabContent')!;

  // Auto-update importe for active expenses that have a patron, using the most
  // recent statement where the pattern matched at least one movement.
  let autoUpdated = false;
  const sortedStmts = [...statements].sort((a, b) => comparePeriods(b.period, a.period));
  for (const fe of fixedExpenses) {
    if (!fe.activo || !fe.patron.trim()) continue;
    let re: RegExp;
    try { re = new RegExp(fe.patron, 'i'); } catch { continue; }
    for (const stmt of sortedStmts) {
      let total = 0;
      for (const m of stmt.movements) {
        if (m.importe < 0 && m.tipo !== 'saldo_inicial' && re.test(m.descripcion))
          total += Math.abs(m.importe);
      }
      if (total > 0) {
        if (fe.importe !== total) { fe.importe = total; autoUpdated = true; }
        break;
      }
    }
  }
  if (autoUpdated) api().saveFixedExpenses(fixedExpenses);

  const stmt = currentIdx >= 0 ? statements[currentIdx] : null;

  const totalFijos = fixedExpenses.filter(f => f.activo).reduce((s, f) => s + f.importe, 0);

  // Match each fixed expense against current statement's movements
  const matchData = fixedExpenses.map(fe => {
    if (!stmt || !fe.patron.trim()) return { fe, matched: null as number | null };
    let total = 0;
    let found = false;
    try {
      const re = new RegExp(fe.patron, 'i');
      for (const m of stmt.movements) {
        if (m.importe < 0 && m.tipo !== 'saldo_inicial' && re.test(m.descripcion)) {
          total += Math.abs(m.importe);
          found = true;
        }
      }
    } catch { /* invalid regex */ }
    return { fe, matched: found ? total : null };
  });

  const rows = matchData.map(({ fe, matched }) => {
    const diffHtml = matched !== null
      ? (() => {
          const diff = matched - fe.importe;
          const cls = diff > 0 ? 'amount-negative' : 'amount-positive';
          const sign = diff > 0 ? '+' : '';
          return `<td class="${cls} text-right">${sign}${formatCurrency(diff)}</td>
                  <td class="amount-neutral text-right">${formatCurrency(matched)}</td>`;
        })()
      : `<td style="color:var(--text-muted)" class="text-right">—</td>
         <td style="color:var(--text-muted)" class="text-right">—</td>`;

    const activeBadge = fe.activo
      ? ''
      : '<span class="badge" style="background:rgba(255,68,68,.15);color:#ff4444;margin-left:6px">inactivo</span>';

    return `
      <tr data-feid="${fe.id}" class="${fe.activo ? '' : 'fe-inactive'}">
        <td>${escHtml(fe.nombre)}${activeBadge}</td>
        <td class="mono" style="color:var(--text-muted);font-size:12px">${escHtml(fe.patron) || '<em style="color:var(--text-muted)">sin patrón</em>'}</td>
        <td class="amount-neutral text-right">${formatCurrency(fe.importe)}</td>
        ${diffHtml}
        <td class="text-right">
          <button class="cat-btn" data-action="fe-toggle" data-feid="${fe.id}" title="${fe.activo ? 'Desactivar' : 'Activar'}">${fe.activo ? 'Pausar' : 'Activar'}</button>
          <button class="cat-btn danger" data-action="fe-delete" data-feid="${fe.id}" title="Eliminar">Eliminar</button>
        </td>
      </tr>
    `;
  }).join('');

  const matchColHeaders = stmt
    ? '<th class="text-right">Diferencia</th><th class="text-right">Real en el mes</th>'
    : '<th class="text-right" colspan="2" style="color:var(--text-muted)">Cargá un PDF para ver el real</th>';

  const detectedCount = matchData.filter(d => d.matched !== null).length;
  const totalReal = matchData.reduce((s, d) => s + (d.matched ?? 0), 0);

  // Build suggestions from recurring — only those not already in fixedExpenses
  const suggestions = buildFixedSuggestions();

  const suggestionsHtml = suggestions.length === 0 ? '' : `
    <div class="section-header" style="margin-top:24px">
      <span class="section-title">Sugerencias basadas en tus resúmenes</span>
      <span class="section-subtitle">${suggestions.length} recurrente${suggestions.length !== 1 ? 's' : ''} detectado${suggestions.length !== 1 ? 's' : ''}</span>
    </div>
    <div class="card" style="margin-bottom:24px">
      <table style="width:100%">
        <thead>
          <tr>
            <th>Descripción</th>
            <th class="text-right">Meses detectado</th>
            <th class="text-right">Importe promedio</th>
            <th class="text-right"></th>
          </tr>
        </thead>
        <tbody>
          ${suggestions.map(r => `
            <tr>
              <td>${escHtml(r.descripcion)}</td>
              <td class="text-right"><span class="badge" style="background:var(--accent-bg,#1e1e2e);color:var(--accent)">${r.mesesCount} mes${r.mesesCount !== 1 ? 'es' : ''}</span></td>
              <td class="amount-negative text-right">${formatCurrency(r.importeUltimo)}</td>
              <td class="text-right">
                <button class="pattern-add-btn" data-action="fe-import" data-desc="${escHtml(r.descripcion)}" data-importe="${r.importeUltimo.toFixed(2)}">Importar</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;

  content.innerHTML = `
    <div class="top-bar">
      <h1>Gastos fijos</h1>
      ${stmt ? `<span class="period-badge">${escHtml(stmt.period.label)}</span>` : ''}
    </div>

    <div class="summary-grid" style="margin-bottom:24px">
      <div class="card">
        <div class="card-title">Total fijos estimados</div>
        <div class="card-value negative">${formatCurrency(totalFijos)}</div>
        <div class="card-sub">${fixedExpenses.filter(f => f.activo).length} activo${fixedExpenses.filter(f => f.activo).length !== 1 ? 's' : ''}</div>
      </div>
      ${stmt ? `
      <div class="card">
        <div class="card-title">Detectado en ${escHtml(stmt.period.label)}</div>
        <div class="card-value">${formatCurrency(totalReal)}</div>
        <div class="card-sub">${detectedCount} de ${fixedExpenses.length} matcheado${detectedCount !== 1 ? 's' : ''}</div>
      </div>` : ''}
    </div>

    <div class="card" style="margin-bottom:24px">
      <div class="section-title" style="margin-bottom:12px">Agregar gasto fijo</div>
      <div class="new-cat-row" style="flex-wrap:wrap;gap:10px">
        <input class="new-cat-name" id="feNombre" type="text" placeholder="Nombre (ej: Alquiler, Netflix...)" style="flex:2;min-width:160px" />
        <input class="filter-input" id="feImporte" type="number" min="0" placeholder="Importe estimado" style="max-width:180px" />
        <input class="filter-input" id="fePatron" type="text" placeholder="Patrón de búsqueda (opcional)" style="flex:2;min-width:160px" />
        <button class="new-cat-add" id="btnAddFe">Agregar</button>
      </div>
      <p style="margin-top:8px;font-size:12px;color:var(--text-muted)">
        El patrón es un texto o regex que se compara contra los movimientos del resumen activo para calcular el gasto real.
      </p>
    </div>

    ${fixedExpenses.length > 0 ? `
    <div class="section-header">
      <span class="section-title">Gastos registrados</span>
      <span class="section-subtitle">${fixedExpenses.length} en total</span>
    </div>
    <div class="table-container" style="margin-bottom:24px">
      <table>
        <thead>
          <tr>
            <th>Nombre</th>
            <th>Patrón</th>
            <th class="text-right">Estimado</th>
            ${matchColHeaders}
            <th></th>
          </tr>
        </thead>
        <tbody id="feTableBody">${rows}</tbody>
      </table>
    </div>` : '<div class="no-data" style="margin-bottom:24px">Todavía no registraste ningún gasto fijo.</div>'}

    ${suggestionsHtml}
  `;

  document.getElementById('btnAddFe')!.addEventListener('click', handleAddFixedExpense);
  document.getElementById('feNombre')!.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') handleAddFixedExpense();
  });

  content.addEventListener('click', handleGastosFijosClick);
}

function buildFixedSuggestions(): RecurringItem[] {
  const sorted = [...statements].sort((a, b) => comparePeriods(a.period, b.period));
  if (sorted.length < 2) return [];
  const recurring = detectRecurring(sorted);
  const existingPatterns = new Set(fixedExpenses.map(f => f.patron.toLowerCase().trim()).filter(Boolean));
  const existingNames = new Set(fixedExpenses.map(f => normalizeDescription(f.nombre)));
  return recurring.filter(r => {
    const norm = normalizeDescription(r.descripcion);
    return !existingNames.has(norm) && !existingPatterns.has(r.descripcion.toLowerCase().trim());
  }).slice(0, 10);
}

async function handleAddFixedExpense(): Promise<void> {
  const nombreInput = document.getElementById('feNombre') as HTMLInputElement;
  const importeInput = document.getElementById('feImporte') as HTMLInputElement;
  const patronInput = document.getElementById('fePatron') as HTMLInputElement;

  const nombre = nombreInput.value.trim();
  const importe = parseFloat(importeInput.value);
  const patron = patronInput.value.trim();

  if (!nombre) { showToast('Ingresá un nombre', 'error'); nombreInput.focus(); return; }
  if (isNaN(importe) || importe <= 0) { showToast('Ingresá un importe válido', 'error'); importeInput.focus(); return; }

  fixedExpenses.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    nombre,
    importe,
    patron,
    activo: true,
  });
  await api().saveFixedExpenses(fixedExpenses);
  showToast(`"${nombre}" agregado`, 'success');
  renderGastosFijos();
}

function handleGastosFijosClick(e: Event): void {
  const btn = (e.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
  if (!btn) return;
  const action = btn.dataset.action!;

  if (action === 'fe-delete') {
    deleteFixedExpense(btn.dataset.feid!);
  } else if (action === 'fe-toggle') {
    toggleFixedExpense(btn.dataset.feid!);
  } else if (action === 'fe-import') {
    importFixedSuggestion(btn.dataset.desc!, parseFloat(btn.dataset.importe!));
  }
}

async function deleteFixedExpense(id: string): Promise<void> {
  const fe = fixedExpenses.find(f => f.id === id);
  if (!fe) return;
  fixedExpenses = fixedExpenses.filter(f => f.id !== id);
  await api().saveFixedExpenses(fixedExpenses);
  showToast(`"${fe.nombre}" eliminado`, 'success');
  renderGastosFijos();
}

async function toggleFixedExpense(id: string): Promise<void> {
  const fe = fixedExpenses.find(f => f.id === id);
  if (!fe) return;
  fe.activo = !fe.activo;
  await api().saveFixedExpenses(fixedExpenses);
  renderGastosFijos();
}

async function importFixedSuggestion(desc: string, importe: number): Promise<void> {
  fixedExpenses.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    nombre: desc,
    importe,
    patron: desc,
    activo: true,
  });
  await api().saveFixedExpenses(fixedExpenses);
  showToast(`"${desc}" importado`, 'success');
  renderGastosFijos();
}

// parseDateSortKey is imported from formatting.ts but also used locally
// (re-exported for sidebar and pdf-loader internal use)
