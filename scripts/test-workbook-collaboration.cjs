/* The actual workbook route handlers share a fresh SQLite database in these tests. */
const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');
const ts = require('typescript');
const Database = require('better-sqlite3');
const { NextRequest } = require('next/server');
const { InsertRowMutation, RemoveRowMutation, SetRangeValuesMutation } = require('@univerjs/sheets');
const { initDatabase, seedDatabase } = require('./database.cjs');

const root = path.resolve(__dirname, '..');
function load(relative, overrides = {}) {
  const filename = path.join(root, relative);
  const target = new Module(filename, module);
  target.filename = filename;
  target.paths = Module._nodeModulePaths(path.dirname(filename));
  const native = target.require.bind(target);
  target.require = name => Object.hasOwn(overrides, name) ? overrides[name] : native(name);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  target._compile(code, filename);
  return target.exports;
}

function setup(db) {
  db.pragma('foreign_keys=ON');
  initDatabase(db);
  seedDatabase(db);
  const cookies = new AsyncLocalStorage();
  const access = load('src/lib/workbook-access.ts');
  const deps = { '@/lib/db': { __esModule: true, default: db }, '@/lib/workbook-access': access, '@/lib/workbook-tool-operations': toolbar };
  const api = load('src/lib/api-helpers.ts');
  const auth = load('src/lib/auth.ts', { ...deps, '@/lib/api-helpers': api, 'next/headers': {
    cookies: async () => ({ get: () => cookies.getStore() ? { value: cookies.getStore() } : undefined }),
  } });
  const workbooks = load('src/lib/workbooks.ts', { ...deps, '@/lib/auth': auth });
  const http = load('src/lib/workbook-http.ts', {
    '@/lib/auth': auth, '@/lib/api-helpers': api, '@/lib/workbooks': workbooks,
  });
  const xlsx = load('src/lib/workbook-xlsx.ts');
  const routeDeps = {
    '@/lib/api-helpers': api,
    '@/lib/workbook-http': http,
    '@/lib/workbooks': workbooks,
    '@/lib/workbook-xlsx': xlsx,
  };
  const prefix = 'src/app/api/workbooks/[id]';
  const routes = Object.fromEntries(['collaboration', 'lock', 'history', 'export'].map(name => [name, load(path.join(prefix, name, 'route.ts'), routeDeps)]));
  routes.detail = load(path.join(prefix, 'route.ts'), routeDeps);

  const adminId = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active' LIMIT 1").get().id;
  db.prepare("UPDATE users SET username='experience-qa', realName='QA 管理员' WHERE id=?").run(adminId);
  const setAccess = (id, level) => auth.assignUserWorkbookPermissions(id, {
    'after-sales': { access: 'none', canDownload: false },
    daily: { access: level, canDownload: false },
  });
  const newPage = id => ({ id, cookie: auth.createSession(id), pageId: randomUUID() });
  const editors = [];
  const now = new Date().toISOString();
  const createAccount = db.prepare("INSERT INTO users (id, username, password, realName, role, status, createdAt, updatedAt) VALUES (?,?,?,?,'viewer','active',?,?)");
  for (let number = 1; number <= 14; number++) {
    const id = 'qa-collaboration-' + number;
    createAccount.run(id, id, 'QA test fixture', 'QA ' + number, now, now);
    setAccess(id, number <= 12 ? 'edit' : number === 13 ? 'read' : 'none');
    if (number <= 12) editors.push(newPage(id));
  }

  function workbook(name, customize) {
    const actor = auth.getUserById(adminId);
    const snapshot = workbooks.blankWorkbook(name);
    const sheetId = snapshot.sheetOrder[0];
    customize?.(snapshot.sheets[sheetId], snapshot);
    return { ...workbooks.createWorkbook(actor, 'daily', name, snapshot), sheetId };
  }
  async function call(page, doc, route, method, { body, query, status = 200, code, binary = false, beforeBody, beforeParams } = {}) {
    const url = new URL('http://localhost/api/workbooks/' + doc.id + (route === 'detail' ? '' : '/' + route));
    if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    const content = beforeBody ? new ReadableStream({
      pull(controller) {
        beforeBody();
        controller.enqueue(Buffer.from(JSON.stringify(body)));
        controller.close();
      },
    }, { highWaterMark: 0 }) : body === undefined ? undefined : JSON.stringify(body);
    const request = new NextRequest(url, {
      method,
      ...(content === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: content }),
      ...(beforeBody ? { duplex: 'half' } : {}),
    });
    const context = { get params() { beforeParams?.(); return Promise.resolve({ id: doc.id }); } };
    const response = await cookies.run(page?.cookie, () => routes[route][method](request, context));
    if (binary) {
      assert.equal(response.status, status);
      return Buffer.from(await response.arrayBuffer());
    }
    const payload = await response.json();
    assert.equal(response.status, status, method + ' ' + url.pathname + ': ' + JSON.stringify(payload));
    assert.equal(payload.success, status < 400);
    if (code) assert.equal(payload.error.code, code, JSON.stringify(payload));
    return payload.success ? payload.data : payload.error;
  }
  const act = (page, doc, action, row, col, data = {}, status, code) => call(page, doc, 'collaboration', 'POST', {
    body: { action, pageId: page.pageId, sheetId: doc.sheetId, row, col, ...data }, status, code,
  });
  const claim = (page, doc, row, col, baseVersion = doc.version, status, code) =>
    act(page, doc, 'claim', row, col, { baseVersion }, status, code);
  const select = (page, doc, row, col, data = {}, status, code) =>
    act(page, doc, 'select', row, col, { baseVersion: doc.version, ...data }, status, code);
  const readChanges = (page, doc, since, status, code) => call(page, doc, 'collaboration', 'GET', {
    query: { since, pageId: page?.pageId ?? randomUUID() }, status, code,
  });
  const submitOperations = (page, doc, baseVersion, mutations, options = {}) => call(page, doc, 'collaboration', 'PUT', {
    body: { baseVersion, pageId: page.pageId, operationId: options.operationId ?? randomUUID(), mutations }, status: options.status, code: options.code,
  });
  return {
    admin: newPage(adminId), editors, newPage, setAccess, workbook, call, act, claim, select, readChanges, submitOperations, xlsx,
    reader: newPage('qa-collaboration-13'), denied: newPage('qa-collaboration-14'),
  };
}

const toolbar = load('src/lib/workbook-tool-operations.ts', { './workbook-tool-coordinates': load('src/lib/workbook-tool-coordinates.ts') });
function toolStyle(doc, row, col, style) {
  const mutations = toolbar.captureWorkbookToolMutation(SetRangeValuesMutation.id, { unitId: doc.snapshot.id, subUnitId: doc.sheetId, cellValue: { [row]: { [col]: { s: style } } } });
  assert.ok(mutations?.length);
  return mutations;
}
function toolRow(doc, id, row) {
  const mutations = toolbar.captureWorkbookToolMutation(id, {
    unitId: doc.snapshot.id, subUnitId: doc.sheetId, range: { startRow: row, endRow: row, startColumn: 0, endColumn: 25 },
  });
  assert.ok(mutations?.length);
  return mutations;
}

test('workbook cell collaboration', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  const { admin, editors, reader, denied, newPage, setAccess, workbook, call, act, claim, select, readChanges, submitOperations, xlsx } = setup(db);
  const [first, second] = editors;

  await t.test('collaboration rejects workbook snapshots without changing the workbook or writing history', async () => {
    const doc = workbook('共享工具栏', sheet => { sheet.cellData = { 0: { 0: { v: '原内容', t: 4 } } }; });
    const snapshot = structuredClone(doc.snapshot);
    snapshot.sheets[doc.sheetId].cellData[0][0].s = { bl: 1 };
    const legacy = await call(first, doc, 'collaboration', 'PUT', {
      body: { baseVersion: doc.version, snapshot }, status: 400, code: 'VALIDATION_ERROR',
    });
    assert.match(legacy.message, /刷新页面/);
    const current = await call(second, doc, 'detail', 'GET');
    assert.equal(current.version, doc.version);
    assert.deepEqual(current.snapshot, doc.snapshot);
    const feed = await readChanges(second, doc, doc.version);
    assert.equal(feed.requiresReload, false);
    assert.deepEqual(feed.toolOperations, []);
    const history = await call(admin, doc, 'history', 'GET');
    assert.deepEqual(history.items.map(item => item.version), [doc.version]);
  });

  await t.test('style operations compose across accounts without invalidating drafts or returning workbook data', async () => {
    const doc = workbook('局部格式', sheet => { sheet.cellData = { 0: { 0: { v: '原内容', t: 4 } } }; });
    const bold = toolStyle(doc, 0, 0, { bl: 1 });
    const fill = toolStyle(doc, 0, 0, { bg: { rgb: '#ff0000' } });
    const operationId = randomUUID();
    const locked = await claim(second, doc, 0, 0);
    await submitOperations(reader, doc, doc.version, bold, { status: 403, code: 'FORBIDDEN' });
    const firstSave = await submitOperations(first, doc, doc.version, bold, { operationId });
    assert.deepEqual(firstSave, { version: doc.version + 1 });
    assert.deepEqual(await submitOperations(first, doc, doc.version, bold, { operationId }), firstSave);
    await submitOperations(first, doc, doc.version, fill, { operationId, status: 409, code: 'WORKBOOK_OPERATION_CONFLICT' });
    const secondSave = await submitOperations(second, doc, doc.version, fill);
    const written = await act(second, doc, 'commit', 0, 0, {
      lockToken: locked.lockToken, baseVersion: locked.baseVersion, operationId: randomUUID(), value: '正在输入的内容',
    });
    assert.deepEqual(written.change.cell.s, { bl: 1, bg: { rgb: '#ff0000' } });
    const replay = await readChanges(newPage(first.id), doc, doc.version);
    assert.equal(replay.requiresReload, false);
    assert.equal(replay.structuralVersion, doc.version);
    assert.equal(replay.throughVersion, written.change.version);
    assert.deepEqual(replay.toolOperations, [
      { version: firstSave.version, origin: 'same-account', mutations: bold },
      { version: secondSave.version, origin: 'other-account', mutations: fill },
    ]);
    assert.deepEqual(replay.changes, [{ ...written.change, origin: 'other-account' }]);
    assert.equal(Object.hasOwn(replay, 'snapshot'), false);
    assert.equal((await readChanges(first, doc, doc.version)).toolOperations[0].origin, 'same-page');
    const history = await call(admin, doc, 'history', 'GET');
    assert.deepEqual(history.items.map(item => item.version), [written.change.version, secondSave.version, firstSave.version, doc.version]);
    const lease = await call(first, doc, 'lock', 'POST', { body: {} });
    await submitOperations(second, doc, written.change.version, bold, { status: 409, code: 'WORKBOOK_LOCKED' });
    await call(first, doc, 'lock', 'DELETE', { body: { lockToken: lease.token } });
  });

  await t.test('row operations replay, translate later format coordinates, and preserve the original edit target', async () => {
    const doc = workbook('结构操作', sheet => { sheet.cellData = { 3: { 0: { v: '跟随原行', t: 4 } } }; });
    const draft = await act(second, doc, 'read-cell', 3, 0, { workbookVersion: doc.version });
    const inserted = await submitOperations(first, doc, doc.version, toolRow(doc, InsertRowMutation.id, 1));
    await submitOperations(first, doc, doc.version, toolRow(doc, InsertRowMutation.id, 1), { status: 409, code: 'WORKBOOK_VERSION_CONFLICT' });
    const styled = await submitOperations(second, doc, doc.version, toolStyle(doc, 3, 0, { bl: 1 }));
    const saved = await act(second, doc, 'save-cell', 3, 0, {
      workbookVersion: doc.version, baseVersion: draft.baseVersion, operationId: randomUUID(), value: '移动后继续输入',
    });
    assert.equal(saved.change.row, 4);
    assert.equal(saved.change.cell.v, '移动后继续输入');
    assert.deepEqual(saved.change.cell.s, { bl: 1 });
    const replay = await readChanges(second, doc, doc.version);
    assert.equal(replay.requiresReload, false);
    assert.equal(replay.structuralVersion, inserted.version);
    assert.deepEqual(replay.toolOperations.map(operation => operation.version), [inserted.version, styled.version]);
    const detail = await call(second, doc, 'detail', 'GET');
    assert.equal(detail.snapshot.sheets[doc.sheetId].rowCount, 1001);
    assert.equal(detail.snapshot.sheets[doc.sheetId].cellData[4][0].v, '移动后继续输入');
    const remove = toolRow(doc, RemoveRowMutation.id, 4);
    const removed = await submitOperations(first, doc, detail.version, remove);
    await act(second, doc, 'save-cell', 4, 0, {
      workbookVersion: detail.version, baseVersion: saved.change.version, operationId: randomUUID(), value: '目标已被删除',
    }, 409, 'WORKBOOK_STRUCTURE_CHANGED');
    assert.equal((await readChanges(second, doc, detail.version)).toolOperations[0].version, removed.version);
  });

  await t.test('a long operation gap is replayed in pages and identifies an actual history gap', async () => {
    const doc = workbook('长时间断线');
    const fill = toolStyle(doc, 0, 0, { bg: { rgb: '#ff0000' } });
    const insert = db.prepare(`INSERT INTO workbook_tool_operations (workbookId,version,mutations,operationId,operationHash,pageId,sessionId,createdBy,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    const numOperations = 510;
    db.transaction(() => {
      for (let version = doc.version + 1; version <= doc.version + numOperations; version++) {
        insert.run(doc.id, version, JSON.stringify(fill), randomUUID(), 'qa', first.pageId, 'qa', first.id, new Date().toISOString());
      }
      db.prepare('UPDATE workbooks SET version=? WHERE id=?').run(doc.version + numOperations, doc.id);
    })();
    const firstBatch = await readChanges(second, doc, doc.version);
    assert.equal(firstBatch.requiresReload, false);
    assert.equal(firstBatch.toolOperations.length, 500);
    const tail = await readChanges(second, doc, firstBatch.throughVersion);
    assert.equal(tail.requiresReload, false);
    assert.equal(tail.throughVersion, firstBatch.version);
    assert.equal(tail.toolOperations.length, 10);
    db.prepare('DELETE FROM workbook_tool_operations WHERE workbookId=? AND version=?').run(doc.id, 4);
    const missing = await readChanges(second, doc, doc.version);
    assert.equal(missing.requiresReload, true);
    assert.equal(missing.reloadReason, 'history-unavailable');
    assert.deepEqual(missing.toolOperations, []);
  });

  await t.test('selection and editing presence is shared before a write without creating an exclusive cell lease', async () => {
    const doc = workbook('共享选区状态', sheet => {
      sheet.mergeData = [{ startRow: 2, endRow: 2, startColumn: 1, endColumn: 2 }];
    });
    const sameAccount = newPage(first.id);
    const assertRange = (presence, expected) => assert.deepEqual([presence.sheetId, presence.row, presence.col, presence.endRow, presence.endCol], expected);
    await act(first, doc, 'presence', 2, 1, { revision: 1, workbookVersion: doc.version, endRow: 3, endCol: 2 });
    await act(second, doc, 'presence', 2, 1, { revision: 1, editing: true });
    await act(sameAccount, doc, 'presence', 2, 1, { revision: 1 });
    await call(reader, doc, 'collaboration', 'POST', { body: { action: 'presence', pageId: reader.pageId, revision: 1 } });
    await act(reader, doc, 'presence', 0, 0, { revision: 2, editing: true }, 403, 'FORBIDDEN');
    await act(denied, doc, 'presence', 0, 0, { revision: 1 }, 404, 'NOT_FOUND');

    const everyone = (await readChanges(admin, doc, doc.version)).presence;
    assert.equal(everyone.length, 4);
    const [range, editing, secondTab, online] = everyone;
    assertRange(range, [doc.sheetId, 2, 1, 3, 2]);
    assertRange(editing, [doc.sheetId, 2, 1, 2, 1]);
    assert.equal(editing.editing, true);
    assertRange(online, [null, null, null, null, null]);
    assert.equal(range.colorKey, secondTab.colorKey);
    assert.notEqual(range.presenceKey, secondTab.presenceKey);
    const clientView = await readChanges(first, doc, doc.version);
    assert.deepEqual(clientView.locks, []);
    assert.equal(clientView.presence.length, 3);
    assert.equal(clientView.presence.find(item => item.presenceKey === secondTab.presenceKey).owner, 'same-account');
    assert(![first.id, first.pageId, sameAccount.pageId, first.cookie].some(secret => JSON.stringify(everyone).includes(secret)));
    await act(first, doc, 'presence', 2, 1, { revision: 2, endRow: 2000 }, 400, 'VALIDATION_ERROR');
    await act(first, doc, 'presence', 0, 0, { revision: 2 });
    await act(first, doc, 'presence', 8, 8, { revision: 1 });
    assertRange((await readChanges(admin, doc, doc.version)).presence[0], [doc.sheetId, 0, 0, 0, 0]);
    await call(first, doc, 'collaboration', 'POST', { body: { action: 'leave', pageId: first.pageId, revision: 3 } });
    await act(first, doc, 'presence', 8, 8, { revision: 2 });
    assert(!(await readChanges(admin, doc, doc.version)).presence.some(entry => entry.presenceKey === range.presenceKey));
    setAccess(second.id, 'read');
    assert.equal((await readChanges(admin, doc, doc.version)).presence.find(entry => entry.presenceKey === editing.presenceKey).editing, false);
    setAccess(second.id, 'none');
    assert(!(await readChanges(admin, doc, doc.version)).presence.some(entry => entry.presenceKey === editing.presenceKey));
    setAccess(second.id, 'edit');
    try {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 16_000 });
      assert.equal((await readChanges(admin, doc, doc.version)).presence.length, 0, 'expired pages disappear from the feed');
    } finally { t.mock.timers.reset(); }
  });

  await t.test('parallel saves accept different cells and identical values, report true conflicts, and preserve both authors in history', async () => {
    const doc = workbook('写入冲突与历史', sheet => { sheet.cellData = { 0: { 0: { v: '原始输入', t: 4 } } }; });
    const read = (page, row, col) => act(page, doc, 'read-cell', row, col, { workbookVersion: doc.version });
    const firstDraft = await read(first, 0, 0);
    const secondDraft = await read(second, 0, 0);
    assert.deepEqual(firstDraft, secondDraft);
    assert.deepEqual(firstDraft, { baseVersion: doc.version, cell: { v: '原始输入', t: 4 }, editorName: 'QA 管理员' });
    const previousLease = await claim(first, doc, 1, 1);
    const secondCell = await read(second, 1, 1);
    const otherPayload = { ...secondCell, operationId: randomUUID(), value: '另一格' };
    const firstPayload = { baseVersion: firstDraft.baseVersion, operationId: randomUUID(), value: '同事一' };
    const [saved, other] = await Promise.all([
      act(first, doc, 'save-cell', 0, 0, firstPayload),
      act(second, doc, 'save-cell', 1, 1, otherPayload),
    ]);
    assert.notEqual(saved.change.version, other.change.version);
    assert.deepEqual(saved.previousCell, firstDraft.cell, 'undo receives the value before this edit');
    assert.equal(other.previousCell, null);
    assert.deepEqual((await act(first, doc, 'save-cell', 0, 0, firstPayload)).change, saved.change, 'network retry is idempotent');
    const proposal = { baseVersion: secondDraft.baseVersion, operationId: randomUUID(), value: '同事二' };
    const conflict = await act(second, doc, 'save-cell', 0, 0, proposal, 409, 'WORKBOOK_CELL_CONFLICT');
    assert.deepEqual(conflict.details, { baseVersion: saved.change.version, cell: saved.change.cell, editorName: 'QA 1' });
    const equivalent = await act(second, doc, 'save-cell', 0, 0, { ...proposal, operationId: randomUUID(), value: firstPayload.value });
    assert.ok(equivalent.change.version > saved.change.version);
    const restated = await act(first, doc, 'save-cell', 0, 0, { baseVersion: saved.change.version, operationId: randomUUID(), value: '同事一补充' });
    const conflictDuringReview = await act(second, doc, 'save-cell', 0, 0, { ...proposal, baseVersion: conflict.details.baseVersion, value: '同事一 / 同事二' }, 409, 'WORKBOOK_CELL_CONFLICT');
    assert.equal(conflictDuringReview.details.baseVersion, restated.change.version);
    const resolved = await act(second, doc, 'save-cell', 0, 0, { ...proposal, baseVersion: restated.change.version, value: '同事一 / 同事二' });
    assert.equal(resolved.change.cell.v, '同事一 / 同事二');
    await act(first, doc, 'release', 1, 1, { lockToken: previousLease.lockToken });
    const current = await call(admin, doc, 'detail', 'GET');
    assert.equal(current.version, doc.version + 5);
    assert.equal(current.snapshot.sheets[doc.sheetId].cellData[1][1].v, '另一格');
    const history = await call(admin, doc, 'history', 'GET');
    assert.deepEqual(history.items.slice(0, 2).map(item => item.createdByName), ['QA 2', 'QA 1']);
    assert.equal(history.items.find(item => item.version === saved.change.version).createdByName, 'QA 1');
  });

  await t.test('presence never blocks an exclusive workbook edit and stale cell operations reject a structural change', async () => {
    const doc = workbook('工作簿结构版本');
    await act(first, doc, 'presence', 0, 0, { revision: 1, workbookVersion: doc.version, editing: true });
    await act(reader, doc, 'presence', 1, 1, { revision: 1 });
    await act(reader, doc, 'read-cell', 0, 0, {}, 403, 'FORBIDDEN');
    await act(reader, doc, 'save-cell', 0, 0, { baseVersion: doc.version, operationId: randomUUID(), value: '只读' }, 403, 'FORBIDDEN');
    const lease = await call(admin, doc, 'lock', 'POST', { body: {} });
    await act(first, doc, 'read-cell', 0, 0, {}, 409, 'WORKBOOK_LOCKED');
    const action = { baseVersion: doc.version, operationId: randomUUID(), value: '不可错写' };
    await act(first, doc, 'save-cell', 0, 0, action, 409, 'WORKBOOK_LOCKED');
    const next = await call(admin, doc, 'detail', 'PUT', { body: { snapshot: doc.snapshot, version: doc.version, lockToken: lease.token } });
    await call(admin, doc, 'lock', 'DELETE', { body: { lockToken: lease.token } });
    await act(first, doc, 'read-cell', 0, 0, { workbookVersion: doc.version }, 409, 'WORKBOOK_STRUCTURE_CHANGED');
    await act(first, doc, 'save-cell', 0, 0, action, 409, 'WORKBOOK_STRUCTURE_CHANGED');
    await act(first, doc, 'presence', 1, 1, { revision: 2, workbookVersion: doc.version }, 409, 'WORKBOOK_STRUCTURE_CHANGED');
    const feed = await readChanges(admin, doc, next.version);
    assert(feed.presence.every(entry => entry.row === null && !entry.editing), 'old selection coordinates reset after structural changes');
    await act(first, doc, 'presence', 1, 1, { revision: 3, workbookVersion: next.version, editing: true });
    assert.equal((await readChanges(admin, doc, next.version)).presence.find(entry => entry.editorName === 'QA 1').editing, true);
  });

  await t.test('twelve logged-in editors save distinct cells from one starting version', async () => {
    const doc = workbook('同一版本的十二位编辑者');
    const initial = await Promise.all(editors.map(page => call(page, doc, 'detail', 'GET')));
    assert(initial.every(detail => detail.version === doc.version && detail.permissions.access === 'edit'));
    const locks = await Promise.all(editors.map((page, index) => claim(page, doc, index, 1)));
    const busy = await readChanges(first, doc, doc.version);
    assert.equal(busy.version, doc.version);
    assert.equal(busy.locks.length, 11);
    assert(!busy.locks.some(lock => lock.owner === 'self'), 'the feed shows other pages, not my own');
    assert.match(busy.locks[0].editorName, /^QA /);
    assert(!locks.some(lock => JSON.stringify(busy).includes(lock.lockToken)), 'lock tokens never appear in the read feed');
    const commits = await Promise.all(editors.map((page, index) => act(page, doc, 'commit', index, 1, {
      lockToken: locks[index].lockToken,
      baseVersion: locks[index].baseVersion,
      operationId: randomUUID(),
      value: '第 ' + (index + 1) + ' 位编辑者',
    })));
    const final = await call(admin, doc, 'detail', 'GET');
    const cells = final.snapshot.sheets[doc.sheetId].cellData;
    editors.forEach((_, index) => assert.equal(cells[index][1].v, '第 ' + (index + 1) + ' 位编辑者'));
    assert.equal(final.version, doc.version + 12);
    assert.equal(new Set(commits.map(commit => commit.change.version)).size, 12);
    assert(commits.every(commit => commit.change.origin === 'same-page'));
    const feed = await readChanges(second, doc, doc.version);
    assert.equal(feed.requiresReload, false);
    assert.equal(feed.structuralVersion, doc.version);
    assert.equal(feed.locks.length, 0);
    assert.deepEqual(feed.changes.map(change => change.version), Array.from({ length: 12 }, (_, index) => doc.version + index + 1));
    assert.deepEqual(feed.changes.map(change => change.origin), Array.from({ length: 12 }, (_, index) => index === 1 ? 'same-page' : 'other-account'));
    for (const change of feed.changes) assert.equal(change.cell.v, cells[change.row][change.col].v);
    const history = await call(admin, doc, 'history', 'GET');
    assert.deepEqual(history.items.map(item => item.version), [final.version, ...feed.changes.slice(0, -1).reverse().map(item => item.version), doc.version]);
  });

  await t.test('change origins distinguish the current page, another page on the same account, and another account without exposing identifiers', async () => {
    const doc = workbook('协作提交来源');
    const sameAccountOtherPage = { ...first, pageId: randomUUID() };
    const sameAccountOtherSession = { ...newPage(first.id), pageId: first.pageId };
    const locked = await claim(first, doc, 0, 0);
    const operationId = randomUUID();
    const commit = await act(first, doc, 'commit', 0, 0, {
      lockToken: locked.lockToken,
      baseVersion: locked.baseVersion,
      operationId,
      value: '来源标记内容',
    });
    assert.equal(commit.change.origin, 'same-page');
    assert.deepEqual(await act(first, doc, 'commit', 0, 0, {
      lockToken: locked.lockToken,
      baseVersion: locked.baseVersion,
      operationId,
      value: '来源标记内容',
    }), commit);

    const feeds = await Promise.all([
      readChanges(first, doc, doc.version),
      readChanges(sameAccountOtherPage, doc, doc.version),
      readChanges(sameAccountOtherSession, doc, doc.version),
      readChanges(second, doc, doc.version),
    ]);
    assert.deepEqual(feeds.map(feed => feed.changes[0].origin), [
      'same-page', 'same-account', 'same-account', 'other-account',
    ]);
    const { sessionId } = db.prepare('SELECT sessionId FROM workbook_cell_changes WHERE workbookId=?').get(doc.id);
    const serialized = JSON.stringify([commit, ...feeds]);
    assert(!serialized.includes(first.pageId), 'responses do not expose the submitter’s page identifier');
    assert(!serialized.includes(sessionId), 'responses do not expose the submitter’s session identifier');
  });

  await t.test('lock color keys identify the same collaborator within a workbook without exposing identifiers', async t => {
    const [owner, sameName] = editors.slice(2, 4);
    const rename = db.prepare('UPDATE users SET realName=? WHERE id=?');
    const getName = db.prepare('SELECT realName FROM users WHERE id=?');
    const originalNames = [owner, sameName].map(page => getName.get(page.id).realName);
    t.after(() => [owner, sameName].forEach((page, index) => rename.run(originalNames[index], page.id)));
    rename.run('QA 同名', owner.id);
    rename.run('QA 同名', sameName.id);
    const ownerOtherPage = newPage(owner.id);
    const doc = workbook('同名协作者的占位颜色');
    const otherDoc = workbook('另一份工作簿的占位颜色');
    await select(owner, doc, 1, 0);
    await select(ownerOtherPage, doc, 2, 0);
    await select(sameName, doc, 3, 0);
    await select(owner, otherDoc, 1, 0);

    const feed = await readChanges(first, doc, doc.version);
    const ownerLock = feed.locks.find(lock => lock.row === 1);
    const otherPageLock = feed.locks.find(lock => lock.row === 2);
    const sameNameLock = feed.locks.find(lock => lock.row === 3);
    assert.equal(feed.locks.length, 3);
    assert.match(ownerLock.colorKey, /^[a-f0-9]{12}$/u);
    assert.equal(ownerLock.colorKey, otherPageLock.colorKey);
    assert.equal(ownerLock.editorName, sameNameLock.editorName);
    assert.notEqual(ownerLock.colorKey, sameNameLock.colorKey);
    assert.notEqual(ownerLock.colorKey, (await readChanges(first, otherDoc, otherDoc.version)).locks[0].colorKey);

    const conflict = await select(ownerOtherPage, doc, 1, 0, {}, 409, 'WORKBOOK_CELL_LOCKED');
    assert.equal(conflict.details.owner, 'same-account');
    assert.equal(conflict.details.colorKey, ownerLock.colorKey);
    const sessionIds = db.prepare('SELECT sessionId FROM workbook_cell_leases WHERE workbookId=?').all(doc.id);
    const serialized = JSON.stringify([feed.locks, conflict.details]);
    for (const identifier of [owner.id, sameName.id, owner.pageId, ownerOtherPage.pageId, sameName.pageId, ...sessionIds.map(lease => lease.sessionId)]) {
      assert(!serialized.includes(identifier));
    }
  });

  await t.test('one coordinate is exclusive across users, tabs and sessions, then can be claimed again', async () => {
    const doc = workbook('同格编辑权交接');
    const sameTabSession = { ...first, pageId: randomUUID() };
    const sameAccountOtherSession = newPage(first.id);
    const lock = await claim(first, doc, 3, 2);
    for (const contender of [sameTabSession, sameAccountOtherSession, second]) {
      await claim(contender, doc, 3, 2, doc.version, 409, 'WORKBOOK_CELL_LOCKED');
    }
    for (const contender of [sameTabSession, { ...sameAccountOtherSession, pageId: first.pageId }]) {
      await act(contender, doc, 'commit', 3, 2, {
        lockToken: lock.lockToken, baseVersion: lock.baseVersion, operationId: randomUUID(), value: '错误页面',
      }, 409, 'WORKBOOK_CELL_LOCK_LOST');
    }
    assert.equal((await readChanges(sameAccountOtherSession, doc, doc.version)).locks[0].owner, 'same-account');
    assert.equal((await readChanges(second, doc, doc.version)).locks[0].owner, 'other');
    const renewed = await act(first, doc, 'renew', 3, 2, { lockToken: lock.lockToken });
    assert(Number.isFinite(Date.parse(renewed.expiresAt)));
    await act(first, doc, 'release', 3, 2, { lockToken: lock.lockToken });
    const other = await claim(second, doc, 3, 2);
    assert.notEqual(other.lockToken, lock.lockToken);
    assert.equal((await readChanges(first, doc, doc.version)).version, doc.version, 'release does not create a version');
  });

  await t.test('selection appears before edits, follows the page, and releases the old cell even when the next is occupied', async () => {
    const doc = workbook('选择单元格即占位', sheet => { sheet.cellData[3] = { 2: { v: '已有内容' } }; });
    const anotherTab = { ...first, pageId: randomUUID() };
    const anotherSession = { ...newPage(first.id), pageId: first.pageId };
    const selected = await select(first, doc, 3, 2);
    assert.equal(selected.baseVersion, doc.version);
    assert.equal(selected.cell.v, '已有内容');
    assert(Number.isFinite(Date.parse(selected.expiresAt)));
    assert.deepEqual((await readChanges(first, doc, doc.version)).locks, []);
    for (const [page, owner] of [[anotherTab, 'same-account'], [anotherSession, 'same-account'], [second, 'other']]) {
      const status = await readChanges(page, doc, doc.version);
      assert.deepEqual(status.locks.map(({ row, col, owner: lockOwner }) => [row, col, lockOwner]), [[3, 2, owner]]);
      assert.deepEqual(status.changes, []);
      const conflict = await select(page, doc, 3, 2, { previousLockToken: selected.lockToken }, 409, 'WORKBOOK_CELL_LOCKED');
      assert.equal(conflict.details.owner, owner);
    }
    const otherTabSelection = await select(anotherTab, doc, 3, 3, { previousLockToken: selected.lockToken });
    assert.equal((await readChanges(second, doc, doc.version)).locks.length, 2);
    await act(anotherTab, doc, 'release', 3, 3, { lockToken: otherTabSelection.lockToken });
    const renewed = await select(first, doc, 3, 2, { lockToken: selected.lockToken });
    assert.equal(renewed.lockToken, selected.lockToken);
    const lostResponse = await select(first, doc, 3, 3, { previousLockToken: renewed.lockToken });
    const moved = await select(first, doc, 3, 3, { previousLockToken: renewed.lockToken });
    assert.notEqual(moved.lockToken, renewed.lockToken);
    assert.notEqual(moved.lockToken, lostResponse.lockToken);
    await act(first, doc, 'renew', 3, 3, { lockToken: lostResponse.lockToken }, 409, 'WORKBOOK_CELL_LOCK_LOST');
    assert.deepEqual((await readChanges(second, doc, doc.version)).locks.map(({ row, col }) => [row, col]), [[3, 3]]);
    await select(first, doc, 3, 2, { previousLockToken: selected.lockToken }, 409, 'WORKBOOK_CELL_LOCK_LOST');
    await act(first, doc, 'release', 3, 3, { lockToken: selected.lockToken });
    assert.deepEqual((await readChanges(second, doc, doc.version)).locks.map(({ col }) => col), [3]);

    const occupied = await select(second, doc, 3, 4);
    await select(first, doc, 3, 4, { previousLockToken: moved.lockToken }, 409, 'WORKBOOK_CELL_LOCKED');
    assert.deepEqual((await readChanges(second, doc, doc.version)).locks, []);
    assert.deepEqual((await readChanges(first, doc, doc.version)).locks.map(({ col }) => col), [4]);
    await act(second, doc, 'release', 3, 4, { lockToken: occupied.lockToken });
    assert.equal((await readChanges(first, doc, doc.version)).version, doc.version);
  });

  await t.test('selection reads the current cell version and can commit until its lease expires', async () => {
    const doc = workbook('选择时取得当前版本');
    const firstWrite = await claim(second, doc, 1, 1);
    const committed = await act(second, doc, 'commit', 1, 1, {
      lockToken: firstWrite.lockToken, baseVersion: firstWrite.baseVersion, operationId: randomUUID(), value: '前一用户的新值',
    });
    const selected = await select(first, doc, 1, 1);
    assert.equal(selected.baseVersion, committed.change.version);
    assert.equal(selected.cell.v, '前一用户的新值');
    const saved = await act(first, doc, 'commit', 1, 1, {
      lockToken: selected.lockToken, baseVersion: selected.baseVersion, operationId: randomUUID(), value: '占位持有人提交',
    });
    assert.equal(saved.change.cell.v, '占位持有人提交');
    assert.deepEqual((await readChanges(second, doc, doc.version)).locks, []);

    const expired = await select(first, doc, 1, 1);
    db.prepare("UPDATE workbook_cell_leases SET expiresAt='2000-01-01T00:00:00.000Z' WHERE workbookId=?").run(doc.id);
    assert.deepEqual((await readChanges(second, doc, doc.version)).locks, []);
    const replacement = await select(second, doc, 1, 1);
    assert.notEqual(replacement.lockToken, expired.lockToken);
    await act(first, doc, 'renew', 1, 1, { lockToken: expired.lockToken }, 409, 'WORKBOOK_CELL_LOCK_LOST');
    await act(first, doc, 'commit', 1, 1, {
      lockToken: expired.lockToken, baseVersion: expired.baseVersion, operationId: randomUUID(), value: '过期占位提交',
    }, 409, 'WORKBOOK_CELL_LOCK_LOST');
    await act(second, doc, 'release', 1, 1, { lockToken: replacement.lockToken });
    assert.equal((await call(first, doc, 'detail', 'GET')).version, saved.change.version);
  });

  await t.test('expired and stale editors cannot overwrite a committed value', async () => {
    const doc = workbook('短期占位和保存冲突');
    const lost = await claim(first, doc, 2, 2);
    db.prepare("UPDATE workbook_cell_leases SET expiresAt='2000-01-01T00:00:00.000Z' WHERE workbookId=?").run(doc.id);
    const acquired = await claim(second, doc, 2, 2);
    const payload = {
      lockToken: acquired.lockToken, baseVersion: acquired.baseVersion, operationId: randomUUID(), value: '保存的新值',
    };
    const saved = await act(second, doc, 'commit', 2, 2, payload);
    await act(first, doc, 'commit', 2, 2, {
      lockToken: lost.lockToken, baseVersion: lost.baseVersion, operationId: randomUUID(), value: '离线旧值',
    }, 409, 'WORKBOOK_CELL_LOCK_LOST');
    await claim(first, doc, 2, 2, doc.version, 409, 'WORKBOOK_CELL_CONFLICT');
    const reclaimed = await act(first, doc, 'claim', 2, 2, { baseVersion: doc.version, reclaim: true });
    assert.equal(reclaimed.baseVersion, saved.change.version);
    assert.equal(reclaimed.cell.v, '保存的新值');
    await act(first, doc, 'commit', 2, 2, {
      lockToken: reclaimed.lockToken, baseVersion: lost.baseVersion, operationId: randomUUID(), value: '离线旧值',
    }, 409, 'WORKBOOK_CELL_CONFLICT');
    await act(first, doc, 'release', 2, 2, { lockToken: reclaimed.lockToken });
    assert.deepEqual(await act(second, doc, 'commit', 2, 2, payload), saved, 'retry after a lost response returns the original commit');
    await act(second, doc, 'commit', 2, 2, { ...payload, value: '同编号的不同值' }, 409, 'WORKBOOK_OPERATION_CONFLICT');
    const next = await call(first, doc, 'detail', 'GET');
    assert.equal(next.version, doc.version + 1);
    assert.equal(next.snapshot.sheets[doc.sheetId].cellData[2][2].v, '保存的新值');
  });

  await t.test('invalid cell values do not save a version or drop the current edit', async () => {
    const doc = workbook('单格值校验');
    const locked = await claim(first, doc, 0, 0);
    for (const value of [{ formula: '=1+1' }, '='.repeat(32768)]) {
      await act(first, doc, 'commit', 0, 0, {
        lockToken: locked.lockToken, baseVersion: locked.baseVersion, operationId: randomUUID(), value,
      }, 422, 'WORKBOOK_CELL_UNSUPPORTED');
    }
    const snapshot = await call(admin, doc, 'detail', 'GET');
    assert.equal(snapshot.version, doc.version);
    const stillOurs = await readChanges(second, doc, doc.version);
    assert.equal(stillOurs.locks[0].editorName, 'QA 1');
    await act(first, doc, 'release', 0, 0, { lockToken: locked.lockToken });
  });

  await t.test('permission checks apply to status, claiming, and changes after a downgrade', async () => {
    const doc = workbook('分类授权');
    await readChanges(null, doc, doc.version, 401, 'UNAUTHORIZED');
    await readChanges(denied, doc, doc.version, 404, 'NOT_FOUND');
    await claim(denied, doc, 0, 1, doc.version, 404, 'NOT_FOUND');
    assert.equal((await readChanges(reader, doc, doc.version)).version, doc.version);
    await claim(reader, doc, 0, 1, doc.version, 403, 'FORBIDDEN');
    const acquired = await claim(first, doc, 0, 1);
    try {
      setAccess(first.id, 'read');
      await act(first, doc, 'commit', 0, 1, {
        lockToken: acquired.lockToken, baseVersion: acquired.baseVersion, operationId: randomUUID(), value: '已撤权',
      }, 403, 'FORBIDDEN');
      const replacement = await claim(second, doc, 0, 1);
      assert.notEqual(replacement.lockToken, acquired.lockToken);
    } finally { setAccess(first.id, 'edit'); }
  });

  await t.test('a workbook permission change takes effect while an authenticated request is waiting for its input', async () => {
    const doc = workbook('权限变化时重新核验', sheet => { sheet.cellData[0] = { 0: { v: 'QA 原始内容' } }; });
    const coordinate = { pageId: first.pageId, sheetId: doc.sheetId, row: 0, col: 0 };
    try {
      await call(first, doc, 'collaboration', 'POST', {
        body: { ...coordinate, action: 'claim', baseVersion: doc.version },
        beforeBody: () => setAccess(first.id, 'none'), status: 404, code: 'NOT_FOUND',
      });
      assert.deepEqual((await readChanges(second, doc, doc.version)).locks, []);

      setAccess(first.id, 'edit');
      await call(first, doc, 'lock', 'POST', {
        body: {}, beforeBody: () => setAccess(first.id, 'read'), status: 403, code: 'FORBIDDEN',
      });
      assert.equal((await readChanges(second, doc, doc.version)).exclusiveLock, null);

      setAccess(first.id, 'edit');
      const whole = await call(first, doc, 'lock', 'POST', { body: {} });
      await call(first, doc, 'detail', 'PUT', {
        body: { snapshot: doc.snapshot, version: doc.version, lockToken: whole.token },
        beforeBody: () => setAccess(first.id, 'read'), status: 403, code: 'FORBIDDEN',
      });
      const status = await readChanges(second, doc, doc.version);
      assert.equal(status.exclusiveLock, null);
      assert.equal(status.version, doc.version);
      const acquired = await claim(second, doc, 0, 0);
      await act(second, doc, 'release', 0, 0, { lockToken: acquired.lockToken });

      await call(first, doc, 'collaboration', 'GET', {
        query: { since: doc.version, pageId: first.pageId },
        beforeParams: () => setAccess(first.id, 'none'), status: 404, code: 'NOT_FOUND',
      });
    } finally { setAccess(first.id, 'edit'); }
  });

  await t.test('whole-workbook edit and cell edit are mutually exclusive, even through the old save API', async () => {
    const doc = workbook('整表与单格互斥');
    const acquired = await claim(first, doc, 0, 0);
    await call(admin, doc, 'lock', 'POST', { body: {}, status: 409, code: 'WORKBOOK_CELLS_LOCKED' });
    await call(admin, doc, 'detail', 'PUT', {
      body: { snapshot: doc.snapshot, version: doc.version, lockToken: acquired.lockToken }, status: 409, code: 'WORKBOOK_CELLS_LOCKED',
    });
    await act(first, doc, 'release', 0, 0, { lockToken: acquired.lockToken });
    const whole = await call(admin, doc, 'lock', 'POST', { body: {} });
    await claim(first, doc, 0, 0, doc.version, 409, 'WORKBOOK_LOCKED');
    const status = await readChanges(second, doc, doc.version);
    assert.equal(status.exclusiveLock.owner, 'other');
    const snapshot = structuredClone(doc.snapshot);
    snapshot.sheets[doc.sheetId].cellData[2] = { 3: { v: '原有整表功能' } };
    const saved = await call(admin, doc, 'detail', 'PUT', {
      body: { snapshot, version: doc.version, lockToken: whole.token },
    });
    await call(admin, doc, 'lock', 'DELETE', { body: { lockToken: whole.token } });
    const oldView = await readChanges(first, doc, doc.version);
    assert.equal(oldView.version, saved.version);
    assert.equal(oldView.structuralVersion, saved.version);
    assert.equal(oldView.requiresReload, true);
    assert.deepEqual(oldView.changes, []);
    await act(first, doc, 'claim', 0, 0, { baseVersion: doc.version, reclaim: true }, 409, 'WORKBOOK_STRUCTURE_CHANGED');
  });

  await t.test('single-cell clearing, export, history restoration and database copy preserve prior workbook content', async () => {
    const doc = workbook('导入样式与历史', sheet => {
      sheet.cellData[0] = { 0: { v: '迁移前内容' }, 1: { v: '原始数据' } };
      sheet.cellData[1] = { 0: { v: '其他格不受影响' } };
    });
    const lock = await claim(first, doc, 0, 1);
    const written = await act(first, doc, 'commit', 0, 1, {
      lockToken: lock.lockToken, baseVersion: lock.baseVersion, operationId: randomUUID(), value: '新版本内容',
    });
    const clearing = await claim(second, doc, 0, 1, written.change.version);
    const cleared = await act(second, doc, 'commit', 0, 1, {
      lockToken: clearing.lockToken, baseVersion: clearing.baseVersion, operationId: randomUUID(), value: null,
    });
    const current = await call(admin, doc, 'detail', 'GET');
    assert.equal(current.version, cleared.change.version);
    const blank = current.snapshot.sheets[doc.sheetId].cellData[0][1]?.v;
    assert(blank === undefined || blank === null || blank === '');
    const structureLock = await call(admin, doc, 'lock', 'POST', { body: {} });
    const restored = await call(admin, doc, 'history', 'POST', {
      body: { version: written.change.version, expectedVersion: current.version, lockToken: structureLock.token },
    });
    const restoredCells = restored.snapshot.sheets[doc.sheetId].cellData;
    assert.equal(restoredCells[0][0].v, '迁移前内容');
    assert.equal(restoredCells[0][1].v, '新版本内容');
    assert.equal(restoredCells[1][0].v, '其他格不受影响');
    const history = await call(admin, doc, 'history', 'GET');
    assert.deepEqual(history.items.map(item => item.version), [4, 3, 2, 1]);
    assert.equal(history.items[0].restoredFromVersion, 2);
    const exported = await call(admin, doc, 'export', 'GET', { binary: true });
    const imported = await xlsx.importXlsx(exported, '从协作版本导出');
    const importedSheet = imported.workbook.sheets[imported.workbook.sheetOrder[0]];
    assert.equal(importedSheet.cellData[0][1].v, '新版本内容');
    const clone = new Database(db.serialize());
    try {
      assert.equal(clone.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(clone.pragma('foreign_key_check'), []);
      const copyAccess = load('src/lib/workbook-access.ts');
      const copyDeps = { '@/lib/db': { __esModule: true, default: clone }, '@/lib/workbook-access': copyAccess, '@/lib/api-helpers': load('src/lib/api-helpers.ts') };
      const copiedAuth = load('src/lib/auth.ts', copyDeps);
      const copiedStore = load('src/lib/workbooks.ts', { ...copyDeps, '@/lib/auth': copiedAuth, '@/lib/workbook-tool-operations': toolbar });
      const copy = copiedStore.getWorkbook({ id: admin.id, role: 'admin' }, doc.id);
      assert.deepEqual(copy.snapshot, restored.snapshot);
    } finally { clone.close(); }
  });

  await t.test('restoration reconstructs a historical cell edit while keeping earlier operations', async () => {
    const doc = workbook('历史检查点');
    let version = doc.version;
    for (let index = 0; index < 35; index++) {
      const page = editors[index % editors.length];
      const locked = await claim(page, doc, index, 0, version);
      const saved = await act(page, doc, 'commit', index, 0, {
        lockToken: locked.lockToken, baseVersion: locked.baseVersion, operationId: randomUUID(), value: '第 ' + index + ' 格',
      });
      version = saved.change.version;
    }
    const whole = await call(admin, doc, 'lock', 'POST', { body: {} });
    for (const target of [5, 34]) {
      const restored = await call(admin, doc, 'history', 'POST', {
        body: { version: target, expectedVersion: version, lockToken: whole.token },
      });
      const restoredCells = restored.snapshot.sheets[doc.sheetId].cellData;
      assert.equal(restored.version, version + 1);
      assert.equal(Object.keys(restoredCells).length, target - 1);
      for (let index = 0; index < target - 1; index++) assert.equal(restoredCells[index][0].v, '第 ' + index + ' 格');
      version = restored.version;
    }
    const history = await call(admin, doc, 'history', 'GET');
    assert.equal(history.items.length, version);
    assert.deepEqual(history.items.slice(0, 2).map(item => item.restoredFromVersion), [34, 5]);
  });
});

test('schema 37 workbooks and whole-sheet history are readable after the collaboration migration', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  const { admin, editors, workbook, call, act, claim, readChanges } = setup(db);
  const doc = workbook('旧版工作簿', sheet => {
    sheet.cellData[0] = { 0: { v: '旧库第一版' } };
  });
  const whole = await call(admin, doc, 'lock', 'POST', { body: {} });
  const secondSnapshot = structuredClone(doc.snapshot);
  secondSnapshot.sheets[doc.sheetId].cellData[0][0].v = '旧库第二版';
  const secondVersion = await call(admin, doc, 'detail', 'PUT', {
    body: { snapshot: secondSnapshot, version: doc.version, lockToken: whole.token },
  });
  await call(admin, doc, 'lock', 'DELETE', { body: { lockToken: whole.token } });
  db.exec(`
    DROP TABLE workbook_tool_operations;
    DROP TABLE workbook_cell_changes;
    DROP TABLE workbook_cell_leases;
    DROP TABLE workbook_collaboration_state;
    DROP TABLE rental_settlement_entries;
    DROP TABLE rental_order_settlements;
    DELETE FROM schema_migrations WHERE version > 37
  `);
  assert.equal(db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version, 37);
  initDatabase(db);
  initDatabase(db);
  assert.deepEqual(db.prepare('SELECT version FROM schema_migrations WHERE version > 37 ORDER BY version').pluck().all(), [38, 39, 40, 41]);
  const old = await call(editors[0], doc, 'detail', 'GET');
  assert.equal(old.version, secondVersion.version);
  assert.equal(old.snapshot.sheets[doc.sheetId].cellData[0][0].v, '旧库第二版');
  const acquired = await claim(editors[0], doc, 1, 0, old.version);
  const commit = await act(editors[0], doc, 'commit', 1, 0, {
    lockToken: acquired.lockToken, baseVersion: acquired.baseVersion, operationId: randomUUID(), value: '升级后改单元格',
  });
  const feed = await readChanges(editors[1], doc, old.version);
  assert.equal(feed.requiresReload, false);
  assert.equal(feed.structuralVersion, old.version);
  assert.deepEqual(feed.changes, [{ ...commit.change, origin: 'other-account' }]);
  assert.deepEqual((await call(admin, doc, 'history', 'GET')).items.map(item => item.version), [3, 2, 1]);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});
