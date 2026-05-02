import { escHtml } from './formatting.js';
import type { ToastAction } from './types.js';

export function showLoading(show: boolean): void {
  document.getElementById('loadingOverlay')!.style.display = show ? 'flex' : 'none';
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export function showToast(message: string, type: 'success' | 'error' = 'success', action?: ToastAction): void {
  const toast = document.getElementById('toast')!;
  if (toastTimer) clearTimeout(toastTimer);

  if (action) {
    toast.innerHTML = `<span class="toast-msg">${escHtml(message)}</span><button class="toast-action-btn">${escHtml(action.label)}</button>`;
    toast.className = `toast ${type} show has-action`;
    toast.querySelector('.toast-action-btn')!.addEventListener('click', () => {
      toast.classList.remove('show');
      if (toastTimer) clearTimeout(toastTimer);
      action.onClick();
    });
  } else {
    toast.textContent = message;
    toast.className = `toast ${type} show`;
  }

  toastTimer = setTimeout(() => {
    toast.classList.remove('show');
  }, 5000);
}

export function showConfirmModal(title: string, message: string, confirmLabel: string, cancelLabel: string): Promise<boolean> {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal">
        <div class="modal-header">
          <h2>${escHtml(title)}</h2>
          <button class="modal-close" id="confirmModalClose">×</button>
        </div>
        <div class="modal-body">
          <p style="margin:0;line-height:1.6">${message}</p>
        </div>
        <div class="modal-footer">
          <button class="cat-btn" id="confirmModalCancel">${escHtml(cancelLabel)}</button>
          <button class="new-cat-add" id="confirmModalOk">${escHtml(confirmLabel)}</button>
        </div>
      </div>
    `;

    const close = (result: boolean) => {
      overlay.remove();
      resolve(result);
    };

    overlay.querySelector('#confirmModalOk')!.addEventListener('click', () => close(true));
    overlay.querySelector('#confirmModalCancel')!.addEventListener('click', () => close(false));
    overlay.querySelector('#confirmModalClose')!.addEventListener('click', () => close(false));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });

    document.body.appendChild(overlay);
  });
}

export function showBankSelectModal(
  banks: { id: string; name: string }[],
): Promise<string | null> {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal">
        <div class="modal-header">
          <h2>Seleccionar banco</h2>
          <button class="modal-close" id="bankModalClose">×</button>
        </div>
        <div class="modal-body">
          <p style="margin:0 0 14px;line-height:1.6">
            No se pudo detectar el banco automáticamente.<br>
            Seleccioná el formato del resumen:
          </p>
          <div class="bank-list" style="display:flex;flex-direction:column;gap:8px">
            ${banks.map(b => `
              <button class="cat-btn bank-option" data-bank-id="${escHtml(b.id)}"
                style="text-align:left;padding:10px 14px;font-size:14px">
                ${escHtml(b.name)}
              </button>
            `).join('')}
          </div>
        </div>
        <div class="modal-footer">
          <button class="cat-btn" id="bankModalCancel">Cancelar</button>
        </div>
      </div>
    `;

    const close = (result: string | null) => { overlay.remove(); resolve(result); };

    overlay.querySelectorAll('.bank-option').forEach(btn => {
      btn.addEventListener('click', () => close((btn as HTMLElement).dataset.bankId ?? null));
    });
    overlay.querySelector('#bankModalCancel')!.addEventListener('click', () => close(null));
    overlay.querySelector('#bankModalClose')!.addEventListener('click', () => close(null));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });

    document.body.appendChild(overlay);
  });
}

export function showErrorModal(title: string, bodyHtml: string): Promise<void> {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal">
        <div class="modal-header">
          <h2>${escHtml(title)}</h2>
          <button class="modal-close" id="errModalClose">×</button>
        </div>
        <div class="modal-body" style="line-height:1.7">${bodyHtml}</div>
        <div class="modal-footer">
          <button class="new-cat-add" id="errModalOk">Entendido</button>
        </div>
      </div>
    `;

    const close = () => { overlay.remove(); resolve(); };
    overlay.querySelector('#errModalOk')!.addEventListener('click', close);
    overlay.querySelector('#errModalClose')!.addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    document.body.appendChild(overlay);
  });
}
