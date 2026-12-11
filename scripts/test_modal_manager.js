'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function makeFakeDom() {
  const listeners = { document: new Map() };
  const htmlClasses = new Set();
  const elementsById = new Map();
  const overlays = [];
  const dialogs = [];

  const documentObj = {
    readyState: 'complete',
    activeElement: null,
    documentElement: {
      classList: {
        add(c) { htmlClasses.add(c); },
        remove(c) { htmlClasses.delete(c); },
        toggle(c, force) {
          const on = force === undefined ? !htmlClasses.has(c) : !!force;
          if (on) htmlClasses.add(c); else htmlClasses.delete(c);
          return on;
        },
        contains(c) { return htmlClasses.has(c); },
      },
    },
    getElementById(id) { return elementsById.get(id) || null; },
    querySelector(sel) {
      if (sel && sel.startsWith('#')) return elementsById.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.modal-overlay') return overlays.slice();
      if (sel === 'dialog.account-dialog') return dialogs.slice();
      return [];
    },
    addEventListener(type, fn) {
      if (!listeners.document.has(type)) listeners.document.set(type, []);
      listeners.document.get(type).push(fn);
    },
    dispatchKeydown(key, opts = {}) {
      let prevented = !!opts.defaultPrevented;
      const evt = {
        key,
        shiftKey: !!opts.shiftKey,
        get defaultPrevented() { return prevented; },
        preventDefault() { prevented = true; },
        stopPropagation() {},
      };
      for (const fn of listeners.document.get('keydown') || []) fn(evt);
      return evt;
    },
  };

  function makeElement(tag, id, opts = {}) {
    const elListeners = new Map();
    const classes = new Set(opts.classes || []);
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id: id || '',
      hidden: !!opts.hidden,
      open: !!opts.open,
      disabled: !!opts.disabled,
      isConnected: true,
      style: {},
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, []);
        elListeners.get(type).push(fn);
      },
      dispatch(type, evt) {
        for (const fn of elListeners.get(type) || []) fn(evt);
      },
      focus() { documentObj.activeElement = el; },
      contains(node) {
        if (node === el) return true;
        return children.some(ch => ch === node || (ch.contains && ch.contains(node)));
      },
      querySelector(sel) {
        if (sel === '.modal-card') return children.find(c => c.classList.contains('modal-card')) || null;
        return null;
      },
      querySelectorAll() {
        return children.filter(c => c._focusable && !c.hidden && !c.disabled);
      },
      getBoundingClientRect() {
        return opts.rect || { left: 100, right: 500, top: 80, bottom: 420, width: 400, height: 340 };
      },
      showModal() { el.open = true; },
      close() {
        el.open = false;
        el.dispatch('close', { target: el });
      },
      append(child) { children.push(child); return child; },
      _focusable: !!opts.focusable,
    };
    if (id) elementsById.set(id, el);
    if (classes.has('modal-overlay')) overlays.push(el);
    if (tag.toUpperCase() === 'DIALOG' && classes.has('account-dialog')) dialogs.push(el);
    return el;
  }

  const sandbox = {
    window: null,
    document: documentObj,
    HTMLElement: Object,
    MutationObserver: class { observe() {} disconnect() {} },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    matchMedia: () => ({ matches: true }),
    setTimeout,
    clearTimeout,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(ROOT, 'js', 'modal-manager.js'), 'utf8');
  vm.runInContext(src, sandbox, { filename: 'js/modal-manager.js' });
  return { sandbox, documentObj, makeElement, htmlClasses, MM: sandbox.ModalManager };
}

function run() {
  const { documentObj, makeElement, htmlClasses, MM } = makeFakeDom();
  assert.ok(MM, 'window.ModalManager should be exported');

  const triggerA = makeElement('button', 'trigger-a', { focusable: true });
  const triggerB = makeElement('button', 'trigger-b', { focusable: true });

  const modalA = makeElement('div', 'modal-a', { classes: ['modal-overlay'], hidden: true });
  const aFirst = modalA.append(makeElement('button', 'a-first', { focusable: true }));
  const aLast = modalA.append(makeElement('button', 'a-last', { focusable: true }));

  const dialogB = makeElement('dialog', 'dialog-b', { classes: ['account-dialog'], open: false });
  const bFirst = dialogB.append(makeElement('input', 'b-first', { focusable: true }));
  const bLast = dialogB.append(makeElement('button', 'b-last', { focusable: true }));

  MM.init();

  // 1. Open overlay A: focus moves inside, html.modal-open set, z-index layered
  triggerA.focus();
  MM.open(modalA);
  assert.equal(modalA.hidden, false);
  assert.equal(MM.top(), modalA);
  assert.equal(MM.isOpen(modalA), true);
  assert.equal(documentObj.activeElement, aFirst);
  assert.equal(htmlClasses.has('modal-open'), true);
  assert.match(String(modalA.style.zIndex), /--z-modal/);

  // 2. Tab / Shift+Tab focus trap wraps within modalA
  aLast.focus();
  const tabFwd = documentObj.dispatchKeydown('Tab');
  assert.equal(tabFwd.defaultPrevented, true);
  assert.equal(documentObj.activeElement, aFirst, 'Tab from last wraps to first');

  aFirst.focus();
  const tabBack = documentObj.dispatchKeydown('Tab', { shiftKey: true });
  assert.equal(tabBack.defaultPrevented, true);
  assert.equal(documentObj.activeElement, aLast, 'Shift+Tab from first wraps to last');

  // 3. Nested stack: open dialogB on top of modalA
  triggerB.focus();
  MM.open(dialogB);
  assert.equal(dialogB.open, true);
  assert.equal(MM.top(), dialogB);
  assert.equal(MM.stack().length, 2);
  assert.equal(documentObj.activeElement, bFirst);

  // 4. defaultPrevented Escape (e.g. shortcut recording) must NOT close top modal
  documentObj.dispatchKeydown('Escape', { defaultPrevented: true });
  assert.equal(dialogB.open, true, 'defaultPrevented Escape should not close modal');

  // 5a. Native <dialog> close event (fired by browser on Escape/cancel) pops stack & restores triggerB
  dialogB.close();
  assert.equal(dialogB.open, false);
  assert.equal(MM.top(), modalA);
  assert.equal(modalA.hidden, false, 'underlying modalA stays open');
  assert.equal(documentObj.activeElement, triggerB, 'focus restores to dialogB trigger');
  assert.equal(htmlClasses.has('modal-open'), true, 'scroll lock stays active while modalA is open');

  // 5b. Stacked overlay modalC on top of modalA: Escape closes ONLY modalC
  const modalC = makeElement('div', 'modal-c', { classes: ['modal-overlay'], hidden: true });
  modalC.append(makeElement('button', 'c-first', { focusable: true }));
  aLast.focus();
  MM.open(modalC);
  assert.equal(MM.top(), modalC);
  assert.equal(MM.stack().length, 2);
  const escOverlay = documentObj.dispatchKeydown('Escape');
  assert.equal(escOverlay.defaultPrevented, true);
  assert.equal(modalC.hidden, true);
  assert.equal(MM.top(), modalA);
  assert.equal(modalA.hidden, false, 'Escape closes only topmost overlay');
  assert.equal(documentObj.activeElement, aLast, 'focus restores to modalC opener');

  // 6. Backdrop click on modalA closes it, restores focus to triggerA, removes scroll lock
  modalA.dispatch('click', { target: modalA });
  assert.equal(modalA.hidden, true);
  assert.equal(MM.top(), null);
  assert.equal(documentObj.activeElement, triggerA, 'focus restores to modalA trigger');
  assert.equal(htmlClasses.has('modal-open'), false, 'scroll lock cleared when stack empty');

  // 7. Outside-rect backdrop click closes <dialog>, inside-rect click keeps it open
  triggerB.focus();
  MM.open(dialogB);
  dialogB.dispatch('click', { target: dialogB, clientX: 250, clientY: 200 });
  assert.equal(dialogB.open, true, 'inside click does not close dialog');
  dialogB.dispatch('click', { target: dialogB, clientX: 10, clientY: 10 });
  assert.equal(dialogB.open, false, 'outside backdrop click closes dialog');
  assert.equal(documentObj.activeElement, triggerB);
  assert.equal(bLast.id, 'b-last');

  // 8. Static CSS architecture guards: @layer declaration, --z-* tokens, !important budget <= 35
  const cssFiles = [
    'css/styles.css', 'css/ui-themes.css', 'css/motion.css',
    'css/liquid-glass.css', 'css/library.css', 'css/workspace.css',
    'css/account-glass.css', 'css/liquid-icons.css',
  ];
  const stylesCss = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
  assert.ok(
    stylesCss.includes('@layer base, theme, layout, components, icons, overrides;'),
    'css/styles.css must declare canonical @layer order'
  );
  for (const tok of ['--z-base', '--z-dock', '--z-sticky', '--z-dropdown', '--z-popover', '--z-modal', '--z-toast', '--z-tooltip']) {
    assert.ok(stylesCss.includes(`${tok}:`), `css/styles.css must define ${tok}`);
  }
  let totalImportant = 0;
  for (const f of cssFiles) {
    const body = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(body.includes('@layer '), `${f} must participate in CSS @layer`);
    totalImportant += (body.match(/!important/g) || []).length;
  }
  assert.ok(totalImportant <= 35, `Expected <= 35 !important across 8 main CSS files, got ${totalImportant}`);
  console.log(`PASS test_modal_manager (stack/trap/Esc/backdrop/focus/CSS layers, !important=${totalImportant})`);
}

run();
