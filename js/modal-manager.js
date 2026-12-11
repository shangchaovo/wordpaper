/* modal-manager.js — Unified modal & dialog manager for WordPaper.
 * Manages all 13 modals (8 custom .modal-overlay + 5 native <dialog.account-dialog>):
 *   - Stack management with --z-modal layering
 *   - Consistent Escape close & backdrop click close
 *   - Tab / Shift+Tab focus trap
 *   - Trigger focus restoration on close
 *   - Background scroll lock (html.modal-open)
 * Classic IIFE exposing window.ModalManager (and module.exports in Node tests). */
(function (root) {
  'use strict';

  const FOCUSABLE_SELECTOR = [
    'a[href]',
    'area[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'summary',
    'iframe',
    '[tabindex]:not([tabindex="-1"])',
    '[contenteditable="true"]',
  ].join(',');

  const stack = [];
  const registry = new WeakMap();
  const focusReturn = new WeakMap();
  const observed = new WeakSet();
  const wired = new WeakSet();
  let observer = null;
  let globalBound = false;

  function resolveEl(elOrId) {
    if (!elOrId) return null;
    if (typeof elOrId === 'string') {
      const id = elOrId.startsWith('#') ? elOrId.slice(1) : elOrId;
      return typeof document !== 'undefined' ? document.getElementById(id) : null;
    }
    return elOrId;
  }

  function isDialog(el) {
    return Boolean(el && String(el.tagName || '').toUpperCase() === 'DIALOG');
  }

  function isElementOpen(el) {
    if (!el) return false;
    if (isDialog(el)) return Boolean(el.open);
    return !el.hidden && !el.classList.contains('modal-closing');
  }

  function isElementVisible(el) {
    if (!el || el.hidden) return false;
    if (typeof el.closest === 'function' && el.closest('[hidden]')) return false;
    if (typeof getComputedStyle === 'function') {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    }
    return true;
  }

  function getFocusable(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return [];
    const scope = (!isDialog(container) && container.querySelector('.modal-card')) || container;
    return Array.from(scope.querySelectorAll(FOCUSABLE_SELECTOR)).filter(el => {
      if (!isElementVisible(el)) return false;
      if (el.disabled) return false;
      return true;
    });
  }

  function syncScrollLockAndLayers() {
    if (typeof document === 'undefined' || !document.documentElement) return;
    // Prune any disconnected or closed entries
    for (let i = stack.length - 1; i >= 0; i--) {
      const el = stack[i];
      if (!el || (el.isConnected === false) || (!isDialog(el) && el.hidden) || (isDialog(el) && !el.open)) {
        stack.splice(i, 1);
      }
    }
    document.documentElement.classList.toggle('modal-open', stack.length > 0);
    let overlayDepth = 0;
    for (const el of stack) {
      if (!isDialog(el)) {
        el.style.zIndex = `calc(var(--z-modal, 150) + ${overlayDepth})`;
        overlayDepth += 1;
      }
    }
  }

  function rememberTrigger(el, explicitTrigger) {
    if (!el) return;
    if (focusReturn.has(el) && !explicitTrigger) return;
    const candidate = explicitTrigger || (typeof document !== 'undefined' ? document.activeElement : null);
    if (candidate && candidate !== document.body && candidate !== document.documentElement && (!el.contains || !el.contains(candidate))) {
      focusReturn.set(el, candidate);
    }
  }

  function restoreTrigger(el) {
    if (!el) return;
    const prev = focusReturn.get(el);
    focusReturn.delete(el);
    if (prev && prev.isConnected !== false && typeof prev.focus === 'function') {
      try { prev.focus({ preventScroll: true }); } catch {}
    }
  }

  function pushToStack(el) {
    if (!el) return;
    const idx = stack.indexOf(el);
    if (idx !== -1) stack.splice(idx, 1);
    stack.push(el);
    syncScrollLockAndLayers();
  }

  function removeFromStack(el) {
    if (!el) return;
    const idx = stack.indexOf(el);
    if (idx !== -1) stack.splice(idx, 1);
    if (!isDialog(el) && el.style) el.style.zIndex = '';
    syncScrollLockAndLayers();
  }

  function focusInitial(el, explicitTarget) {
    if (!el || typeof document === 'undefined') return;
    if (explicitTarget && typeof explicitTarget.focus === 'function') {
      try { explicitTarget.focus({ preventScroll: true }); } catch {}
      return;
    }
    if (el.contains && el.contains(document.activeElement) && document.activeElement !== el) return;
    const focusables = getFocusable(el);
    if (focusables.length) {
      try { focusables[0].focus({ preventScroll: true }); } catch {}
      return;
    }
    const card = (!isDialog(el) && el.querySelector && el.querySelector('.modal-card')) || el;
    if (card && typeof card.focus === 'function') {
      if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
      try { card.focus({ preventScroll: true }); } catch {}
    }
  }

  function getConfig(el) {
    return registry.get(el) || {};
  }

  function wireElement(el) {
    if (!el || wired.has(el)) return;
    wired.add(el);

    if (isDialog(el)) {
      el.addEventListener('close', () => {
        removeFromStack(el);
        restoreTrigger(el);
      });
      el.addEventListener('click', (e) => {
        const cfg = getConfig(el);
        if (cfg.closeOnBackdrop === false) return;
        if (e.target !== el) return;
        // Ignore synthetic keyboard clicks (0,0) and clicks inside the dialog box
        if (e.clientX === 0 && e.clientY === 0) return;
        const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!rect || (rect.width === 0 && rect.height === 0)) return;
        const inside = e.clientX >= rect.left && e.clientX <= rect.right
          && e.clientY >= rect.top && e.clientY <= rect.bottom;
        if (!inside) requestClose(el);
      });
    } else {
      el.addEventListener('click', (e) => {
        const cfg = getConfig(el);
        if (cfg.closeOnBackdrop === false) return;
        if (e.target === el) requestClose(el);
      });
    }

    if (observer && !observed.has(el)) {
      observed.add(el);
      observer.observe(el, { attributes: true, attributeFilter: [isDialog(el) ? 'open' : 'hidden'] });
    }
  }

  function requestClose(el) {
    if (!el) return;
    const cfg = getConfig(el);
    if (typeof cfg.onClose === 'function') {
      cfg.onClose(el);
      return;
    }
    close(el);
  }

  function register(elOrId, options) {
    const el = resolveEl(elOrId);
    if (!el) return null;
    const prev = registry.get(el) || {};
    registry.set(el, Object.assign({}, prev, options || {}));
    wireElement(el);
    return el;
  }

  function open(elOrId, options) {
    const el = resolveEl(elOrId);
    if (!el) return null;
    wireElement(el);
    const opts = options || {};
    rememberTrigger(el, opts.trigger);
    if (isDialog(el)) {
      if (!el.open && typeof el.showModal === 'function') el.showModal();
      else if (!el.open) el.setAttribute('open', '');
    } else {
      el.classList.remove('modal-closing');
      el.hidden = false;
    }
    pushToStack(el);
    if (opts.autoFocus !== false) {
      focusInitial(el, opts.initialFocus);
    }
    return el;
  }

  function close(elOrId, options) {
    const el = resolveEl(elOrId);
    if (!el) return false;
    const opts = options || {};
    if (isDialog(el)) {
      if (!el.open) { removeFromStack(el); return false; }
      if (typeof el.close === 'function') el.close();
      else el.removeAttribute('open');
      removeFromStack(el);
      restoreTrigger(el);
      return true;
    }
    if (el.hidden || el.classList.contains('modal-closing')) return false;
    const card = el.querySelector ? el.querySelector('.modal-card') : null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.classList.remove('modal-closing');
      el.hidden = true;
      removeFromStack(el);
      restoreTrigger(el);
    };
    const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = opts.immediate || reduced || !card || typeof el.getAnimations !== 'function' ? 0 : 200;
    if (!duration) { finish(); return true; }
    el.classList.add('modal-closing');
    const timer = setTimeout(finish, duration + 40);
    card.addEventListener('animationend', () => { clearTimeout(timer); finish(); }, { once: true });
    return true;
  }

  function top() {
    syncScrollLockAndLayers();
    return stack.length ? stack[stack.length - 1] : null;
  }

  function isOpen(elOrId) {
    const el = resolveEl(elOrId);
    return Boolean(el && isElementOpen(el));
  }

  function handleGlobalKeydown(e) {
    const activeModal = top();
    if (!activeModal) return;

    if (e.key === 'Escape') {
      if (e.defaultPrevented) return;
      const cfg = getConfig(activeModal);
      if (cfg.closeOnEscape === false) return;
      // Native <dialog> handles Escape natively via 'cancel' -> 'close'; only intercept custom overlays
      // or when a custom onClose hook is registered.
      if (!isDialog(activeModal) || typeof cfg.onClose === 'function') {
        e.preventDefault();
        requestClose(activeModal);
      }
      return;
    }

    if (e.key === 'Tab') {
      const cfg = getConfig(activeModal);
      if (cfg.trapFocus === false) return;
      const focusables = getFocusable(activeModal);
      if (!focusables.length) {
        e.preventDefault();
        focusInitial(activeModal);
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement;
      const inside = activeModal.contains && activeModal.contains(current);
      if (e.shiftKey) {
        if (!inside || current === first || current === activeModal) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (!inside || current === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
  }

  function init() {
    if (typeof document === 'undefined') return;
    if (!observer && typeof MutationObserver === 'function') {
      observer = new MutationObserver((records) => {
        for (const rec of records) {
          const el = rec.target;
          if (!el) continue;
          if (isElementOpen(el)) {
            rememberTrigger(el);
            pushToStack(el);
          } else if (stack.includes(el)) {
            removeFromStack(el);
            restoreTrigger(el);
          }
        }
      });
    }
    if (!globalBound) {
      globalBound = true;
      document.addEventListener('keydown', handleGlobalKeydown);
    }
    document.querySelectorAll('.modal-overlay, dialog.account-dialog').forEach(el => {
      wireElement(el);
      if (isElementOpen(el)) pushToStack(el);
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
      init();
    }
  }

  const api = {
    register,
    open,
    close,
    top,
    isOpen,
    stack: () => stack.slice(),
    getFocusable,
    init,
    _resetForTest() {
      stack.length = 0;
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.classList.remove('modal-open');
      }
    },
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ModalManager = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
