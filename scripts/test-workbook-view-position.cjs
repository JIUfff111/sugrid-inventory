const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const source = path.join(__dirname, '../src/app/data/workbook-view-position.ts');
const { outputText } = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  fileName: source,
});
const compiled = { exports: {} };
new Function('exports', 'require', outputText)(compiled.exports, name => {
  assert.equal(name, '../../lib/workbook-tool-coordinates');
  return require('../src/lib/workbook-tool-coordinates.ts');
});
const {
  attachWorkbookViewPosition, clearWorkbookView, mapWorkbookAxisRange, mapWorkbookCell, readWorkbookView, rememberWorkbookDocument, writeWorkbookViewPosition,
} = compiled.exports;

const user = 'experience-qa';
const workbookId = 'daily-workbook';
const position = {
  sheetId: 'december',
  selection: { row: 71, col: 9 },
  scroll: { sheetViewStartRow: 24, sheetViewStartColumn: 2, offsetX: 11.25, offsetY: 8.5 },
};

test('axis changes map selected ranges and retain an edit only while its original cell survives', () => {
  const insert = { sheetId: 'december', axis: 'row', start: 6, count: 2, insert: true };
  const remove = { sheetId: 'december', axis: 'col', start: 3, count: 2, insert: false };
  const cell = { sheetId: 'december', row: 7, col: 6, input: 'draft' };
  assert.deepEqual(mapWorkbookCell(cell, [insert, remove]), { ...cell, row: 9, col: 4 });
  assert.equal(mapWorkbookCell({ ...cell, col: 4 }, [insert, remove]), null);
  const otherSheet = { ...cell, sheetId: 'january' };
  assert.equal(mapWorkbookCell(otherSheet, [insert, remove]), otherSheet);
  assert.deepEqual(mapWorkbookAxisRange(6, 8, insert), [8, 10]);
  assert.deepEqual(mapWorkbookAxisRange(4, 8, insert), [4, 10]);
  assert.deepEqual(mapWorkbookAxisRange(1, 6, remove), [1, 4]);
  assert.deepEqual(mapWorkbookAxisRange(1, 4, remove), [1, 2]);
  assert.deepEqual(mapWorkbookAxisRange(3, 4, remove), [3, 3]);
});

function sessionStorage(entries) {
  const values = new Map(entries);
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

function setGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

test('the restored tab retains its document and view while other tabs and accounts have independent state', t => {
  const original = sessionStorage();
  setGlobal(t, 'window', { sessionStorage: original });
  rememberWorkbookDocument(user, null, workbookId);
  writeWorkbookViewPosition(user, null, workbookId, position);
  rememberWorkbookDocument(user, workbookId, workbookId);
  writeWorkbookViewPosition(user, workbookId, workbookId, position);

  const restored = sessionStorage(original.values);
  const newTab = sessionStorage();
  window.sessionStorage = newTab;
  assert.equal(readWorkbookView(user, null), null);
  assert.equal(readWorkbookView(user, workbookId), null);
  rememberWorkbookDocument(user, workbookId, workbookId);
  writeWorkbookViewPosition(user, workbookId, workbookId, { ...position, selection: { row: 0, col: 0 } });

  window.sessionStorage = restored;
  assert.deepEqual(readWorkbookView(user, null), { workbookId, position });
  assert.deepEqual(readWorkbookView(user, workbookId), { workbookId, position });
  assert.equal(readWorkbookView('another-user', workbookId), null);
  assert.equal(readWorkbookView(user, 'other-workbook'), null);

  const duplicated = sessionStorage(restored.values);
  window.sessionStorage = duplicated;
  writeWorkbookViewPosition(user, workbookId, workbookId, { ...position, sheetId: 'january' });
  window.sessionStorage = restored;
  assert.deepEqual(readWorkbookView(user, workbookId), { workbookId, position });
});

test('late editor events cannot reopen a closed document or overwrite a different document', t => {
  setGlobal(t, 'window', { sessionStorage: sessionStorage() });
  rememberWorkbookDocument(user, null, workbookId);
  writeWorkbookViewPosition(user, null, workbookId, position);
  rememberWorkbookDocument(user, null, workbookId);
  assert.deepEqual(readWorkbookView(user, null), { workbookId, position });

  rememberWorkbookDocument(user, null, 'other-workbook');
  writeWorkbookViewPosition(user, null, workbookId, position);
  assert.deepEqual(readWorkbookView(user, null), { workbookId: 'other-workbook', position: null });

  clearWorkbookView(user, null);
  writeWorkbookViewPosition(user, null, 'other-workbook', position);
  assert.equal(readWorkbookView(user, null), null);
  rememberWorkbookDocument(user, workbookId, 'other-workbook');
  assert.equal(readWorkbookView(user, workbookId), null);
});

test('invalid or unavailable browser storage falls back safely', t => {
  const storage = sessionStorage();
  setGlobal(t, 'window', { sessionStorage: storage });
  rememberWorkbookDocument(user, null, workbookId);
  const [key] = storage.values.keys();
  storage.setItem(key, JSON.stringify({ workbookId, position: { sheetId: 'december', selection: { row: -1, col: 3 }, scroll: { ...position.scroll, offsetX: '11' } } }));
  assert.deepEqual(readWorkbookView(user, null), { workbookId, position: { sheetId: 'december', selection: null, scroll: null } });
  storage.setItem(key, '{"invalid":');
  assert.equal(readWorkbookView(user, null), null);
  Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('browser storage disabled'); } });
  assert.doesNotThrow(() => rememberWorkbookDocument(user, null, workbookId));
  assert.doesNotThrow(() => writeWorkbookViewPosition(user, null, workbookId, position));
  assert.doesNotThrow(() => clearWorkbookView(user, null));
  assert.equal(readWorkbookView(user, null), null);
});

function editor(t, { hidden = false } = {}) {
  const window = new EventTarget();
  const document = new EventTarget();
  const frames = new Map();
  const listeners = new Map();
  const published = [];
  const applied = [];
  const container = { clientWidth: 900, clientHeight: 500 };
  let nextFrame = 0;
  let stage = 1;
  let resize;
  window.requestAnimationFrame = callback => { frames.set(++nextFrame, callback); return nextFrame; };
  window.cancelAnimationFrame = id => frames.delete(id);
  setGlobal(t, 'window', window);
  setGlobal(t, 'document', document);
  setGlobal(t, 'ResizeObserver', class {
    constructor(callback) { resize = callback; }
    observe() {}
    disconnect() { resize = undefined; }
  });

  const events = { LifeCycleChanged: 'lifecycle', ActiveSheetChanged: 'active', SelectionChanged: 'selection', Scroll: 'scroll', CommandExecuted: 'command' };
  const emit = event => listeners.get(event)?.();
  const flush = () => {
    for (const [id, callback] of [...frames]) {
      frames.delete(id);
      callback();
    }
  };
  const makeSheet = (id, visibility) => ({
    getSheetId: () => id,
    getHiddenState: () => visibility,
    getMaxRows: () => 80,
    getMaxColumns: () => 12,
    getRange: (row, col) => ({ row, col }),
    getScrollState: () => state.scroll,
  });
  const sheets = { current: makeSheet('current', 0), december: makeSheet('december', hidden ? 2 : 0) };
  const state = { active: sheets.current, selection: { row: 0, col: 0 }, scroll: { sheetViewStartRow: 0, sheetViewStartColumn: 0, offsetX: 0, offsetY: 0 } };
  const workbook = {
    id: 'engine-workbook',
    getActiveSheet: () => state.active,
    getSheetBySheetId: id => sheets[id],
    getActiveCell: () => ({ getRow: () => state.selection.row, getColumn: () => state.selection.col }),
    setActiveSheet: sheet => { applied.push('sheet'); state.active = sheet; emit(events.ActiveSheetChanged); },
    setActiveRange: cell => { applied.push('cell'); state.selection = cell; emit(events.SelectionChanged); },
  };
  const univerAPI = {
    Event: events,
    Enum: { LifecycleStages: { Rendered: 2, Steady: 3 }, WorksheetHiddenState: { VISIBLE: 0 } },
    getCurrentLifecycleStage: () => stage,
    addEvent: (event, callback) => {
      listeners.set(event, callback);
      return { dispose: () => listeners.delete(event) };
    },
    syncExecuteCommand: (id, { unitId, sheetId, ...scroll }) => {
      assert.equal(id, 'scroll-view');
      assert.equal(unitId, workbook.id);
      assert.equal(sheetId, state.active.getSheetId());
      applied.push('scroll');
      state.scroll = scroll;
      emit(events.Scroll);
    },
  };
  return {
    state, sheets, applied, published, flush, listeners, frames, window, document,
    attach: position => attachWorkbookViewPosition({ workbook, univerAPI, container, scrollCommandId: 'scroll-view', position, onPosition: next => published.push(next) }),
    stage(next) { stage = next; emit(events.LifeCycleChanged); },
    show(visible) { container.clientWidth = visible ? 900 : 0; resize?.(); },
    select(selection) { state.selection = selection; emit(events.SelectionChanged); },
    scroll(scroll) { state.scroll = scroll; emit(events.Scroll); },
  };
}

test('the editor restores the selected cell and independent scroll offset after the grid is visible', t => {
  const grid = editor(t);
  grid.show(false);
  const dispose = grid.attach(position);
  grid.stage(2);
  grid.flush();
  assert.deepEqual(grid.applied, []);
  assert.deepEqual(grid.published, []);

  grid.show(true);
  grid.flush();
  assert.deepEqual(grid.applied, ['sheet', 'cell', 'scroll']);
  assert.deepEqual(grid.published, [position]);
  grid.flush();
  assert.deepEqual(grid.published, [position]);

  grid.select({ row: 31, col: 3 });
  grid.scroll({ ...position.scroll, offsetY: 4 });
  assert.equal(grid.published.length, 1);
  grid.window.dispatchEvent(new Event('pagehide'));
  assert.deepEqual(grid.published.at(-1), { ...position, selection: { row: 31, col: 3 }, scroll: { ...position.scroll, offsetY: 4 } });
  dispose();
  assert.equal(grid.frames.size, 0);
  assert.equal(grid.listeners.size, 0);
  grid.window.dispatchEvent(new Event('pagehide'));
  assert.equal(grid.published.length, 2);
});

test('a removed or hidden sheet falls back to the live active sheet', t => {
  const grid = editor(t, { hidden: true });
  grid.stage(2);
  for (const sheetId of ['december', 'absent']) {
    const dispose = grid.attach({ ...position, sheetId });
    grid.flush();
    assert.deepEqual(grid.applied, []);
    assert.equal(grid.published.at(-1).sheetId, 'current');
    dispose();
  }
});

test('saved cell and scroll indexes are clamped when a sheet has been resized', t => {
  const grid = editor(t);
  grid.stage(2);
  const dispose = grid.attach({
    ...position,
    selection: { row: 103, col: 12 },
    scroll: { sheetViewStartRow: 100, sheetViewStartColumn: 12, offsetX: -7, offsetY: 8 },
  });
  grid.flush();
  assert.deepEqual(grid.published.at(-1), {
    sheetId: 'december',
    selection: { row: 79, col: 11 },
    scroll: { sheetViewStartRow: 79, sheetViewStartColumn: 11, offsetX: -7, offsetY: 8 },
  });
  dispose();
});
