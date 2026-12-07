/* Render the real Data page for each permission level, including independent categories. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
function load(relative, overrides) {
  const filename = path.join(root, relative);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  const target = new Module(filename, module);
  target.filename = filename;
  target.paths = Module._nodeModulePaths(path.dirname(filename));
  const native = target.require.bind(target);
  target.require = name => Object.hasOwn(overrides, name) ? overrides[name] : native(name);
  target._compile(code, filename);
  return target.exports;
}
const access = load('src/lib/workbook-access.ts', {});
let user;
let workspaceSearch;
let workspaceHref;
const noop = () => null;
const displayDateTime = { formatDisplayDateTime: value => value };
const { createWorkbookToolSyncGate, groupWorkbookReplay, planWorkbookCellSync, workbookCellKey, workbookCollaboratorColor } = load('src/app/data/workbook-cell-client.ts', {});
const toolCoordinates = load('src/lib/workbook-tool-coordinates.ts', {});
const workbookInteractions = load('src/app/data/workbook-ui-interactions.ts', {});
const headerModule = load('src/app/data/WorkbookHeader.tsx', {
  '@/lib/display-date-time': displayDateTime,
  './workbook-ui-interactions': workbookInteractions,
});
const listActionsModule = load('src/app/data/WorkbookListActions.tsx', {
  '@/lib/workbook-contract': {},
  './workbook-ui-interactions': workbookInteractions,
});
const DataPage = load('src/app/data/page.tsx', {
  'next/dynamic': { __esModule: true, default: () => noop },
  'next/navigation': { useRouter: () => ({ push: noop, replace: noop }) },
  '@/components/BusinessDialog': { __esModule: true, default: noop },
  '@/components/ConfirmDialog': { __esModule: true, default: noop },
  '@/components/WorkspaceContext': {
    useWorkspace: () => ({ user, active: true, searchParams: workspaceSearch, href: workspaceHref }),
    useWorkspaceDirty: () => {},
  },
  '@/lib/display-date-time': displayDateTime,
  '@/lib/workbook-access': access,
  '@/lib/workbook-tool-coordinates': toolCoordinates,
  './WorkbookHeader': headerModule,
  './WorkbookListActions': listActionsModule,
  './workbook-cell-client': load('src/app/data/workbook-cell-client.ts', {}),
  './workbook-ui-interactions': workbookInteractions,
  './workbook-view-position': load('src/app/data/workbook-view-position.ts', { '../../lib/workbook-tool-coordinates': toolCoordinates }),
  './WorkbookPersonalFilterDialog': { __esModule: true, default: noop },
}).default;

const insertedRow = {
  id: 'sheet.mutation.insert-row', params: { subUnitId: 'sheet1', range: { startRow: 4, endRow: 5, startColumn: 0, endColumn: 9 } },
};
const removedCol = {
  id: 'sheet.mutation.remove-col', params: { subUnitId: 'sheet1', range: { startRow: 0, endRow: 9, startColumn: 2, endColumn: 2 } },
};
const [insert, remove] = toolCoordinates.workbookToolAxisChanges([insertedRow, removedCol]);
assert.equal(toolCoordinates.mapWorkbookToolIndex(3, insert), 3);
assert.equal(toolCoordinates.mapWorkbookToolIndex(4, insert), 6);
assert.equal(toolCoordinates.mapWorkbookToolIndex(2, remove), null);
assert.equal(toolCoordinates.mapWorkbookToolIndex(3, remove), 2);
const firstTool = { version: 4, origin: 'other-account', mutations: [insertedRow] };
const secondTool = { version: 6, origin: 'same-page', mutations: [removedCol] };
const replayCells = [2, 3, 5, 7].map(version => ({ version, sheetId: 'sheet1', row: 0, col: 0, cell: null, origin: 'other-account' }));
assert.deepEqual(groupWorkbookReplay(replayCells, [firstTool, secondTool]), [
  { cells: replayCells.slice(0, 2), throughVersion: 3 }, { tool: firstTool, throughVersion: 4 },
  { cells: replayCells.slice(2, 3), throughVersion: 5 }, { tool: secondTool, throughVersion: 6 },
  { cells: replayCells.slice(3), throughVersion: 7 },
]);

test('a local draft can collect input while the cell read waits for toolbar replay', async () => {
  const syncGate = createWorkbookToolSyncGate();
  const draft = { text: 'a', read: false };
  syncGate.start();
  const read = syncGate.wait(new AbortController().signal).then(() => { draft.read = true; });
  syncGate.start();
  draft.text += 'bc';
  await Promise.resolve();
  assert.deepEqual(draft, { text: 'abc', read: false });
  syncGate.finish();
  await read;
  assert.deepEqual(draft, { text: 'abc', read: true });
});

test('an abandoned or remapped draft cannot read stale coordinates after toolbar replay', async () => {
  const syncGate = createWorkbookToolSyncGate();
  const previous = new AbortController();
  const current = new AbortController();
  const cancelledBeforeRead = new AbortController();
  const ready = [];
  syncGate.start();
  const superseded = assert.rejects(syncGate.wait(previous.signal), { name: 'AbortError' });
  previous.abort();
  const remapped = syncGate.wait(current.signal).then(() => { ready.push('B4'); });
  const stillWaiting = assert.rejects(syncGate.wait(cancelledBeforeRead.signal), { name: 'AbortError' });
  syncGate.finish();
  cancelledBeforeRead.abort();
  await Promise.all([superseded, remapped, stillWaiting]);
  assert.deepEqual(ready, ['B4']);
});

test('toolbar failure releases the waiting draft and retry waits for a new replay', async () => {
  const syncGate = createWorkbookToolSyncGate();
  const signal = new AbortController().signal;
  const failure = new Error('Toolbar save failed');
  syncGate.start();
  const original = assert.rejects(syncGate.wait(signal), failure);
  syncGate.finish(failure);
  await original;
  await assert.rejects(syncGate.wait(signal), failure);
  syncGate.start();
  const retry = syncGate.wait(signal);
  syncGate.finish();
  await retry;

  syncGate.start();
  const oldWorkbook = assert.rejects(syncGate.wait(signal), { name: 'AbortError' });
  syncGate.reset();
  await oldWorkbook;
  await syncGate.wait(signal);
});

function render(account, search = '') {
  user = { id: account.role, username: account.role, realName: null, ...account };
  workspaceSearch = new URLSearchParams(search);
  workspaceHref = '/data' + (search ? '?' + search : '');
  return renderToStaticMarkup(React.createElement(DataPage));
}
const admin = render({ role: 'admin' });
assert.match(admin, /售后工单/);
assert.match(admin, /每日工单/);
assert.match(admin, /新建文档/);
assert.match(admin, /导入 Excel/);
assert.match(admin, /回收站/);
assert.match(admin, /role="tablist" aria-orientation="horizontal"/);
assert.match(admin, /role="tab" aria-selected="true" aria-controls="workbook-panel"/);
assert.match(admin, /role="tabpanel" aria-labelledby="workbook-category-after-sales"/);
assert.ok((admin.match(/新建文档/g) || []).length >= 2, 'empty lists retain both toolbar and contextual create entry points');
const reader = render({ role: 'viewer', workbookPermissions: {
  'after-sales': { access: 'read', canDownload: false },
  daily: { access: 'none', canDownload: false },
} });
assert.match(reader, /售后工单/);
assert.doesNotMatch(reader, /每日工单|新建文档|导入 Excel|回收站/);
assert.doesNotMatch(reader, /role="tablist"|role="tab"/);
const editor = render({ role: 'viewer', workbookPermissions: {
  'after-sales': { access: 'none', canDownload: false },
  daily: { access: 'edit', canDownload: false },
} });
assert.match(editor, /每日工单|新建文档|导入 Excel/);
assert.doesNotMatch(editor, /售后工单|回收站/);
assert.match(render({ role: 'viewer' }), /没有数据工作簿权限/);

const openingInNewTab = render({ role: 'admin' }, 'workbook=qa-workbook-1');
assert.match(openingInNewTab, /正在打开表格…/);
assert.doesNotMatch(openingInNewTab, /数据分类|新建文档|导入 Excel|回收站/);
const missingWorkbook = render({ role: 'admin' }, 'workbook=');
assert.match(missingWorkbook, /返回文档列表/);
assert.doesNotMatch(missingWorkbook, /正在打开表格…|新建文档/);

function renderHeader(overrides) {
  return renderToStaticMarkup(React.createElement(headerModule.default, {
    workbook: { name: 'QA 日常记录', version: 4, updatedAt: '2026-12-04 14:45:00', updatedByName: 'QA', originalFileName: 'QA.xlsx' },
    status: 'saved', dirty: false, editing: true, canEdit: true, canDownload: true, busy: false, toolsVisible: true, fullscreen: false,
    onBack: noop, onSave: noop, onRequestEdit: noop, onToggleTools: noop, onToggleFullscreen: noop, onHistory: noop, onExport: noop, onOriginal: noop,
    ...overrides,
  }));
}
const openHeader = renderHeader({ dirty: true, status: 'dirty', newTabHref: '/data?workbook=qa-workbook-1' });
const beforeOptions = openHeader.split('<details')[0];
assert.match(beforeOptions, /返回文档列表/);
assert.match(beforeOptions, /QA 日常记录/);
assert.match(beforeOptions, /未保存/);
assert.match(beforeOptions, /aria-label="保存"/);
assert.match(beforeOptions, /aria-label="收起表格工具栏"/);
assert.doesNotMatch(beforeOptions, /aria-label="全屏"|aria-label="在新标签页打开"/);
assert.doesNotMatch(beforeOptions, /版本 4|历史版本|下载原文件/);
assert.match(openHeader, /<details [^>]*><summary [^>]*aria-label="更多工作簿操作"/);
assert.match(openHeader, /历史版本/);
assert.match(openHeader, /下载当前内容/);
assert.match(openHeader, /下载原文件/);
assert.match(openHeader, /在新标签页打开/);
const readHeader = renderHeader({ editing: false, canEdit: false, canDownload: false, toolsVisible: false });
assert.match(readHeader, /只读/);
assert.match(readHeader, /aria-label="展开表格工具栏" aria-expanded="false"/);
assert.doesNotMatch(readHeader, /整表操作/);
assert.doesNotMatch(readHeader, /aria-label="保存"|取得编辑权|导出 Excel|下载原文件/);
const lockInfo = { editorName: '同名测试用户', expiresAt: '2026-12-04T09:30:00Z' };
const lockedHeader = owner => renderHeader({
  editing: false,
  workbook: { name: 'QA 日常记录', version: 4, updatedAt: '2026-12-04 14:45:00', updatedByName: 'QA', lock: { ...lockInfo, owner } },
  onPersonalFilter: noop,
  onReleaseEdit: noop,
});
assert.match(lockedHeader('same-session'), /你在另一个标签页持有编辑权/);
assert.match(lockedHeader('same-account'), /你的账号在其他窗口或设备持有编辑权/);
assert.match(lockedHeader('other'), /同名测试用户 持有编辑权/);
assert.match(lockedHeader('other'), /aria-label="个人筛选[^\"]*"/);
assert.doesNotMatch(lockedHeader('other'), /释放编辑权|正在编辑/);
assert.match(renderHeader({ onReleaseEdit: noop, dirty: true }), /保存并释放编辑权/);
assert.match(renderHeader({ editing: false, newerVersion: true, onRefreshVersion: noop }), /查看新版/);
const structuralUpdate = renderHeader({ editing: false, reloadRequired: true, onRefreshVersion: noop });
assert.match(structuralUpdate, /更新表格/);
assert.doesNotMatch(structuralUpdate, /查看新版/);
assert.doesNotMatch(renderHeader({ editing: false, dirty: true, newerVersion: true, onRefreshVersion: noop }), /查看新版/);
const firstColor = workbookCollaboratorColor('12345678abcdef');
const secondColor = workbookCollaboratorColor('e3bc4567abcd');
assert.equal(workbookCollaboratorColor('12345678abcdef'), firstColor);
assert.notEqual(firstColor, secondColor);
for (let hue = 0; hue < 360; hue++) {
  const brightest = 360 * (4 * 13 + 12) + hue;
  const color = workbookCollaboratorColor(brightest.toString(16).padStart(8, '0'));
  const channels = color.slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255);
  const [red, green, blue] = channels.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  assert.ok(1.05 / (luminance + 0.05) >= 4.5, `white labels must remain readable on ${color}`);
}
const collaborators = [
  { key: 'daily-B7', sheetName: '每日记录', address: 'B7', editorName: 'QA 同事', color: firstColor, editing: true },
  { key: 'follow-D9', sheetName: '跟进', address: 'D9:E10', editorName: '你的另一个页面', color: secondColor, editing: false },
  { key: 'reading', editorName: 'QA 查看者', color: secondColor, editing: false },
];
const viewingCollaboration = renderHeader({ editing: false, canEdit: true, collaborativeMode: true, onEnterExclusive: noop, collaborators });
assert.match(viewingCollaboration, /协作编辑/);
assert.match(viewingCollaboration, /aria-label="收起表格工具栏"/);
assert.match(viewingCollaboration, /整表操作/);
assert.match(viewingCollaboration, /aria-label="3 位在线协作者"/);
assert.match(viewingCollaboration, /aria-label="在线协作者"/);
assert.match(viewingCollaboration, /QA 同事.*正在编辑 · 每日记录 B7/);
assert.match(viewingCollaboration, /你的另一个页面.*已选中 · 跟进 D9:E10/);
assert.match(viewingCollaboration, /QA 查看者.*正在查看/);
assert.ok(viewingCollaboration.includes(`background-color:${firstColor}`));
assert.ok(viewingCollaboration.includes(`background-color:${secondColor}`));
assert.doesNotMatch(renderHeader({ editing: false }), /在线页面/);
assert.doesNotMatch(viewingCollaboration, /占位|取得编辑权|开始编辑|退出协作/);
assert.match(renderHeader({ editing: false, canEdit: true }), /可编辑/);
const fullscreenHeader = renderHeader({ fullscreen: true });
assert.match(fullscreenHeader, /退出全屏/);
assert.doesNotMatch(fullscreenHeader.split('<details')[0], /全屏/);

const occupiedHeader = renderHeader({ newTabHref: '/data?workbook=qa-workbook-1' });
const newTabLink = occupiedHeader.match(/<a\b[^>]*href="\/data\?workbook=qa-workbook-1"[^>]*>/)?.[0];
assert.ok(newTabLink, 'The workbook header needs a directly accessible new-tab link');
assert.match(newTabLink, /href="\/data\?workbook=qa-workbook-1"/);
assert.match(newTabLink, /target="_blank"/);
assert.match(newTabLink, /rel="[^"]*\bnoopener\b[^"]*"/);
assert.match(newTabLink, /rel="[^"]*\bnoreferrer\b[^"]*"/);
const detachedHeader = renderHeader({ onToggleFullscreen: undefined });
assert.doesNotMatch(detachedHeader, /在新标签页打开|aria-label="(?:退出)?全屏"/);
assert.match(detachedHeader, /QA 日常记录/);
assert.doesNotMatch(detachedHeader, /aria-label="保存"/);
assert.match(detachedHeader, /aria-label="收起表格工具栏"/);

const cleanHeader = renderHeader({ dirty: false, status: 'saved' });
assert.doesNotMatch(cleanHeader.split('<details')[0], /aria-label="保存"/, 'a clean workbook does not occupy a disabled save button');
assert.match(cleanHeader, /已保存/);
const scopedPersonalFilter = renderHeader({ onPersonalFilter: noop, personalFilterCount: 2 });
assert.match(scopedPersonalFilter, /个人筛选，已启用 2 个，仅当前标签页可见/);

const listActions = renderToStaticMarkup(React.createElement(listActionsModule.default, {
  workbook: { id: 'qa-1', name: 'QA 每日工作簿' }, inRecycleBin: false, canRename: true, canChangeRecycleState: true,
  onRename: noop, onChangeRecycleState: noop,
}));
assert.match(listActions, /aria-label="QA 每日工作簿 更多操作"/);
assert.match(listActions, /在新标签页打开/);
assert.match(listActions, /重命名/);
assert.match(listActions, />回收<\/button>/);
assert.doesNotMatch(listActions, />打开<\/button>/, 'row actions do not repeat the primary open action');
assert.match(listActions, /top-full mt-1/, 'ordinary rows open their actions menu downward');
assert.doesNotMatch(listActions, /bottom-full mb-1/);
assert.match(listActions, /max-h-\[min\(70dvh,24rem\)\].*overflow-y-auto/, 'the menu is height-limited and scrolls internally');
const lastRowActions = renderToStaticMarkup(React.createElement(listActionsModule.default, {
  workbook: { id: 'qa-2', name: 'QA 最后一行' }, inRecycleBin: false, canRename: true, canChangeRecycleState: true,
  openUp: true, onRename: noop, onChangeRecycleState: noop,
}));
assert.match(lastRowActions, /bottom-full mb-1/, 'the last row on the current page opens its actions menu upward');
assert.doesNotMatch(lastRowActions, /top-full mt-1/);
const menuPlacement = overrides => workbookInteractions.planDisclosureMenuPlacement({
  triggerTop: 205.9, triggerBottom: 249.9, boundaryTop: 0, boundaryBottom: 400,
  menuHeight: 145.6, heightLimit: 280, ...overrides,
});
assert.deepEqual(menuPlacement({}), { direction: 'down', maxHeight: 145.6 },
  'a menu fits below the first row in the compact viewport');
assert.deepEqual(menuPlacement({ triggerTop: 343.5, triggerBottom: 387.5 }),
  { direction: 'up', maxHeight: 145.6 },
  'a near-bottom row opens upward even when it is not the final list row');
assert.deepEqual(menuPlacement({ triggerTop: 240, triggerBottom: 284, boundaryTop: 100, boundaryBottom: 350, menuHeight: 145 }),
  { direction: 'up', maxHeight: 136 },
  'the menu respects a scroll container and scrolls internally when needed');
assert.deepEqual(menuPlacement({ triggerTop: 280, triggerBottom: 324, boundaryTop: 260, boundaryBottom: 375, menuHeight: 145 }),
  { direction: 'down', maxHeight: 47 },
  'the menu uses the larger available side in a very short list viewport');
assert.match(fs.readFileSync(path.join(root, 'src/app/data/WorkbookListActions.tsx'), 'utf8'),
  /onToggle=\{event => \{ setMenuOpen\(event\.currentTarget\.open\); if \(event\.currentTarget\.open\) updatePlacement\(\); \}\}/,
  'opening any row measures its current viewport placement');
const recycleActions = renderToStaticMarkup(React.createElement(listActionsModule.default, {
  workbook: { id: 'qa-1', name: 'QA 每日工作簿' }, inRecycleBin: true, canRename: true, canChangeRecycleState: true,
  onRename: noop, onChangeRecycleState: noop,
}));
assert.match(recycleActions, />恢复<\/button>/);
assert.doesNotMatch(recycleActions, /新标签页打开|重命名/);

const details = {
  open: true,
  focused: false,
  contains() { return false; },
  querySelector(selector) {
    assert.equal(selector, 'summary');
    return { focus: () => { details.focused = true; } };
  },
};
const escapeEvent = {
  key: 'Escape', currentTarget: details, prevented: false, stopped: false,
  preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; },
};
workbookInteractions.handleDisclosureMenuKeyDown(escapeEvent);
assert.equal(details.open, false);
assert.equal(details.focused, true, 'Escape closes a disclosure and returns focus to its summary');
assert.equal(escapeEvent.prevented, true);
assert.equal(escapeEvent.stopped, true);

const originalNode = global.Node;
global.Node = class TestNode {};
try {
  const outsideMenu = { open: true, contains: () => false };
  workbookInteractions.closeDisclosureMenuOnOutsidePointer(outsideMenu, new global.Node());
  assert.equal(outsideMenu.open, false, 'outside pointer closes a row disclosure without moving focus');
  const insideMenu = { open: true, contains: () => true };
  workbookInteractions.closeDisclosureMenuOnOutsidePointer(insideMenu, new global.Node());
  assert.equal(insideMenu.open, true, 'pointer events inside a disclosure leave it open');
} finally {
  if (originalNode === undefined) delete global.Node;
  else global.Node = originalNode;
}

const saveShortcut = overrides => workbookInteractions.isWorkbookSaveShortcut({
  key: 's', ctrlKey: true, metaKey: false, target: { closest: () => null }, ...overrides,
});
assert.equal(saveShortcut({}), true, 'Ctrl+S remains available from the workbook grid');
assert.equal(saveShortcut({ metaKey: true, ctrlKey: false }), true, '⌘+S remains available from the workbook grid');
assert.equal(saveShortcut({ ctrlKey: false }), false, 'unmodified S is not a save shortcut');
let excludedSelector = '';
assert.equal(saveShortcut({ target: { closest: selector => { excludedSelector = selector; return {}; } } }), false);
assert.match(excludedSelector, /input/);
assert.match(excludedSelector, /textarea/);
assert.match(excludedSelector, /contenteditable/);
const originalDocument = global.document;
global.document = { querySelector: selector => {
  assert.equal(selector, '[role="dialog"][aria-modal="true"]');
  return {};
} };
try {
  assert.equal(saveShortcut({}), false, 'an open modal suppresses the global save shortcut even when focus has moved to body');
} finally {
  if (originalDocument === undefined) delete global.document;
  else global.document = originalDocument;
}

const workbookEditorSource = fs.readFileSync(path.join(root, 'src/app/data/WorkbookEditor.tsx'), 'utf8');
assert.match(workbookEditorSource, /import \{ workbookEditorZhCN \} from '\.\/workbook-editor-locales'/);
assert.match(workbookEditorSource, /locales: \{ \[LocaleType\.ZH_CN\]: workbookEditorZhCN \}/);
const dataPageSource = fs.readFileSync(path.join(root, 'src/app/data/page.tsx'), 'utf8');
assert.match(dataPageSource, /isWorkbookSaveShortcut\(event\)/);
assert.match(dataPageSource, /closeDisclosureMenuOnOutsidePointer/);
assert.match(dataPageSource, /openUp=\{index === list\.items\.length - 1\}/,
  'the final visible workbook row starts upward before the measured placement is available');

const layoutSource = fs.readFileSync(path.join(root, 'src/app/ClientLayout.tsx'), 'utf8');
assert.match(dataPageSource, /onToggleFullscreen=\{/);
assert.match(dataPageSource, /fullscreenchange/);
assert.match(dataPageSource, /requestFullscreen/);
assert.match(layoutSource, /fullscreen/i, 'workspace layout must respond to fullscreen mode');

const afterSalesPage = fs.readFileSync(path.join(root, 'src/app/after-sales/page.tsx'), 'utf8');
assert.doesNotMatch(afterSalesPage, /流程教程|AfterSalesTutorial|after-sales-tutorial-preference/,
  'after-sales page must not show the retired tutorial entry points');

const sameAccount = { version: 2, sheetId: 'sheet', row: 0, col: 0, cell: { v: 'another device' }, origin: 'same-account' };
const colleague = { ...sameAccount, version: 3, col: 1, cell: { v: 'colleague' }, origin: 'other-account' };
const own = { ...colleague, version: 4, col: 2, cell: { v: 'this page' }, origin: 'same-page' };
const idle = planWorkbookCellSync([sameAccount, colleague, own], new Map(), false);
assert.deepEqual(idle.apply, [colleague, own]);
assert.deepEqual([...idle.pending.values()], [sameAccount]);
const laterColleague = { ...colleague, version: 5, col: 0 };
const mixed = planWorkbookCellSync([laterColleague], idle.pending, false);
assert.deepEqual(mixed.apply, [laterColleague]);
assert.equal(mixed.pending.has(workbookCellKey(sameAccount)), false, 'viewing the newer version cannot undo a later visible change');
assert.deepEqual(planWorkbookCellSync([sameAccount], new Map(), true).apply, [sameAccount]);
const laterSameAccount = { ...sameAccount, version: 5 };
assert.deepEqual([...planWorkbookCellSync([laterSameAccount], idle.pending, true).pending.values()], [laterSameAccount]);
console.log('Data page grants, new-tab workbook views, workbook toolbar, and retired tutorial checks passed');
