/* Workbook routes run against a fresh isolated SQLite database and QA identity. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const Database = require('better-sqlite3');
const { NextRequest } = require('next/server');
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
async function main() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sugrid-workbooks-qa-'));
  const databasePath = path.join(scratch, 'experience-qa.db');
  const db = new Database(databasePath);
  db.pragma('foreign_keys=ON');
  let backup;
  try {
    initDatabase(db); seedDatabase(db); initDatabase(db);
    const adminId = db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get().id;
    db.prepare("UPDATE users SET username='experience-qa',realName='QA 管理员' WHERE id=?").run(adminId);
    const access = load('src/lib/workbook-access.ts');
    const toolbar = load('src/lib/workbook-tool-operations.ts', { './workbook-tool-coordinates': load('src/lib/workbook-tool-coordinates.ts') });
    const deps = { '@/lib/db': { __esModule: true, default: db }, '@/lib/workbook-access': access, '@/lib/workbook-tool-operations': toolbar };
    const api = load('src/lib/api-helpers.ts');
    let cookie;
    const auth = load('src/lib/auth.ts', { ...deps, '@/lib/api-helpers': api, 'next/headers': {
      cookies: async () => ({ get: () => cookie ? { value: cookie } : undefined }),
    } });
    const admin = auth.getUserById(adminId);
    const token = auth.createSession(adminId);
    cookie = token;
    const sessionId = await auth.currentSessionId();
    db.prepare("INSERT INTO users (id,username,password,realName,role,status,createdAt,updatedAt) VALUES ('qa-reader','reader-qa','test-only','QA 阅读者','viewer','active',?,?)")
      .run(new Date().toISOString(), new Date().toISOString());
    auth.assignUserWorkbookPermissions('qa-reader', {
      'after-sales': { access: 'read', canDownload: false }, daily: { access: 'none', canDownload: false },
    });
    const workbooks = load('src/lib/workbooks.ts', { ...deps, '@/lib/auth': auth });
    const http = load('src/lib/workbook-http.ts', {
      '@/lib/auth': auth, '@/lib/api-helpers': api, '@/lib/workbooks': workbooks,
    });
    const xlsx = load('src/lib/workbook-xlsx.ts');
    const routesDeps = { '@/lib/api-helpers': api, '@/lib/workbook-http': http, '@/lib/workbooks': workbooks, '@/lib/workbook-xlsx': xlsx, '@/lib/workbook-access': access };
    const routes = {
      list: load('src/app/api/workbooks/route.ts', routesDeps),
      detail: load('src/app/api/workbooks/[id]/route.ts', routesDeps),
      lock: load('src/app/api/workbooks/[id]/lock/route.ts', routesDeps),
      history: load('src/app/api/workbooks/[id]/history/route.ts', routesDeps),
      restore: load('src/app/api/workbooks/[id]/restore/route.ts', routesDeps),
      export: load('src/app/api/workbooks/[id]/export/route.ts', routesDeps),
      original: load('src/app/api/workbooks/[id]/original/route.ts', routesDeps),
    };
    const request = (url, method = 'GET', body) => new NextRequest(`http://localhost${url}`, {
      method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    async function call(route, method, url, body, status = 200, id) {
      const response = await route[method](request(url, method, body), { params: Promise.resolve({ id }) });
      const payload = await response.json();
      assert.equal(response.status, status, `${method} ${url}: ${JSON.stringify(payload)}`);
      assert.equal(payload.success, status < 400);
      return payload;
    }
    // Authentication is checked before content or identifiers can expose data.
    cookie = undefined;
    await call(routes.list, 'GET', '/api/workbooks?category=daily', undefined, 401);
    await call(routes.lock, 'GET', '/api/workbooks/unknown/lock', undefined, 401, 'unknown');
    cookie = token;
    const created = (await call(routes.list, 'POST', '/api/workbooks', { category: 'after-sales', name: '自由售后登记' }, 201)).data;
    const id = created.id;
    assert.equal(created.version, 1);
    assert.equal(created.permissions.canDownload, true);
    const initial = structuredClone(created.snapshot);
    const sheet = initial.sheets[initial.sheetOrder[0]];
    sheet.cellData = { 0: { 0: { v: 'QA 内容' }, 1: { v: 3 }, 2: { f: '=B1*2', v: 6 } } };
    const list = (await call(routes.list, 'GET', '/api/workbooks?category=after-sales&q=自由')).data;
    assert.equal(list.total, 1);
    assert.equal(list.items[0].name, '自由售后登记');
    await call(routes.list, 'POST', '/api/workbooks', { category: 'other', name: 'bad' }, 400);
    await call(routes.list, 'POST', '/api/workbooks', { category: 'daily', name: ' ' }, 400);
    const readerToken = auth.createSession('qa-reader');
    cookie = readerToken;
    await call(routes.detail, 'GET', `/api/workbooks/${id}`, undefined, 200, id);
    await call(routes.list, 'GET', '/api/workbooks?category=daily', undefined, 404);
    await call(routes.list, 'POST', '/api/workbooks', { category: 'after-sales', name: '禁止创建' }, 403);
    await call(routes.lock, 'POST', `/api/workbooks/${id}/lock`, {}, 403, id);
    await call(routes.export, 'GET', `/api/workbooks/${id}/export`, undefined, 403, id);
    await call(routes.list, 'GET', '/api/workbooks?category=after-sales&deleted=1', undefined, 403);
    await call(routes.detail, 'DELETE', `/api/workbooks/${id}`, undefined, 403, id);
    cookie = token;
    const lease = (await call(routes.lock, 'POST', `/api/workbooks/${id}/lock`, {}, 200, id)).data;
    assert.equal(lease.editorName, 'QA 管理员');
    const firstStatus = (await call(routes.lock, 'GET', `/api/workbooks/${id}/lock`, undefined, 200, id)).data;
    assert.deepEqual(firstStatus, {
      version: 1, lock: { editorName: 'QA 管理员', expiresAt: lease.expiresAt, owner: 'same-session' },
    });
    assert.equal((await call(routes.detail, 'GET', `/api/workbooks/${id}`, undefined, 200, id)).data.lock.owner, 'same-session');
    assert.equal((await call(routes.list, 'GET', '/api/workbooks?category=after-sales', undefined, 200)).data.items[0].lock.owner, 'same-session');
    await call(routes.lock, 'POST', `/api/workbooks/${id}/lock`, {}, 409, id);
    const secondSession = auth.createSession(adminId);
    cookie = secondSession;
    const sameAccount = (await call(routes.lock, 'GET', `/api/workbooks/${id}/lock`, undefined, 200, id)).data;
    assert.equal(sameAccount.lock.owner, 'same-account');
    const occupied = await call(routes.lock, 'POST', `/api/workbooks/${id}/lock`, {}, 409, id);
    assert.deepEqual(occupied.error.details, sameAccount.lock);
    await call(routes.detail, 'PUT', `/api/workbooks/${id}`, { snapshot: initial, version: 1, lockToken: lease.token }, 409, id);
    cookie = readerToken;
    assert.equal((await call(routes.lock, 'GET', `/api/workbooks/${id}/lock`, undefined, 200, id)).data.lock.owner, 'other');
    auth.assignUserWorkbookPermissions('qa-reader', {
      'after-sales': { access: 'none', canDownload: false }, daily: { access: 'read', canDownload: false },
    });
    await call(routes.lock, 'GET', `/api/workbooks/${id}/lock`, undefined, 404, id);
    auth.assignUserWorkbookPermissions('qa-reader', {
      'after-sales': { access: 'read', canDownload: false }, daily: { access: 'none', canDownload: false },
    });
    cookie = token;
    await call(routes.lock, 'POST', `/api/workbooks/${id}/lock`, { lockToken: lease.token }, 200, id);
    await call(routes.detail, 'PATCH', `/api/workbooks/${id}`, { name: '编辑中不可改名' }, 409, id);
    await call(routes.detail, 'DELETE', `/api/workbooks/${id}`, undefined, 409, id);
    const saved = (await call(routes.detail, 'PUT', `/api/workbooks/${id}`, { snapshot: initial, version: 1, lockToken: lease.token }, 200, id)).data;
    assert.equal(saved.version, 2);
    const stale = await call(routes.detail, 'PUT', `/api/workbooks/${id}`, { snapshot: initial, version: 1, lockToken: lease.token }, 409, id);
    assert.equal(stale.error.code, 'WORKBOOK_VERSION_CONFLICT');
    const invalid = structuredClone(initial);
    invalid.sheets[invalid.sheetOrder[0]].rowCount = 1_000_001;
    await call(routes.detail, 'PUT', `/api/workbooks/${id}`, { snapshot: invalid, version: 2, lockToken: lease.token }, 400, id);
    const invalidMerge = structuredClone(initial);
    invalidMerge.sheets[invalidMerge.sheetOrder[0]].mergeData = [{ startRow: 0, endRow: 999999, startColumn: 0, endColumn: 0 }];
    await call(routes.detail, 'PUT', `/api/workbooks/${id}`, { snapshot: invalidMerge, version: 2, lockToken: lease.token }, 400, id);
    assert.equal(workbooks.getWorkbook(admin, id).version, 2);
    const history = (await call(routes.history, 'GET', `/api/workbooks/${id}/history`, undefined, 200, id)).data.items;
    assert.deepEqual(history.map(v => v.version), [2, 1]);
    const restored = (await call(routes.history, 'POST', `/api/workbooks/${id}/history`, { version: 1, expectedVersion: 2, lockToken: lease.token }, 200, id)).data;
    assert.equal(restored.version, 3);
    assert.deepEqual(restored.snapshot.sheets[restored.snapshot.sheetOrder[0]].cellData, {});
    db.prepare("UPDATE workbook_edit_leases SET expiresAt='2000-01-01T00:00:00.000Z' WHERE workbookId=?").run(id);
    await call(routes.detail, 'PUT', `/api/workbooks/${id}`, { snapshot: initial, version: 3, lockToken: lease.token }, 409, id);
    const newLease = (await call(routes.lock, 'POST', `/api/workbooks/${id}/lock`, {}, 200, id)).data;
    await call(routes.lock, 'DELETE', `/api/workbooks/${id}/lock`, { lockToken: newLease.token }, 200, id);
    assert.deepEqual((await call(routes.lock, 'GET', `/api/workbooks/${id}/lock`, undefined, 200, id)).data, { version: 3, lock: null });
    const renamed = (await call(routes.detail, 'PATCH', `/api/workbooks/${id}`, { name: '重命名成功' }, 200, id)).data;
    assert.equal(renamed.name, '重命名成功');
    await call(routes.detail, 'DELETE', `/api/workbooks/${id}`, undefined, 200, id);
    await call(routes.detail, 'GET', `/api/workbooks/${id}`, undefined, 404, id);
    assert.equal((await call(routes.list, 'GET', '/api/workbooks?category=after-sales&deleted=1')).data.total, 1);
    await call(routes.restore, 'POST', `/api/workbooks/${id}/restore`, {}, 200, id);
    // XLSX import/export and original bytes survive both browser requests and SQLite backup.
    const converted = await xlsx.exportXlsx(initial);
    const form = new FormData();
    form.set('category', 'daily'); form.set('name', '自由每日记录');
    form.set('file', new File([converted.bytes], '每日.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const importedResponse = await routes.list.POST(new NextRequest('http://localhost/api/workbooks', { method: 'POST', body: form }));
    const importedPayload = await importedResponse.json();
    assert.equal(importedResponse.status, 201, JSON.stringify(importedPayload));
    const importedId = importedPayload.data.workbook.id;
    assert(Array.isArray(importedPayload.data.warnings));
    const original = await routes.original.GET(request(`/api/workbooks/${importedId}/original`), { params: Promise.resolve({ id: importedId }) });
    assert.equal(original.status, 200);
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), converted.bytes);
    const draft = structuredClone(initial); draft.sheets[draft.sheetOrder[0]].cellData[0][0].v = '未保存副本';
    const draftResponse = await routes.export.POST(request(`/api/workbooks/${id}/export`, 'POST', { snapshot: draft }), { params: Promise.resolve({ id }) });
    assert.equal(draftResponse.status, 200);
    const draftImported = await xlsx.importXlsx(Buffer.from(await draftResponse.arrayBuffer()), '副本');
    assert.equal(draftImported.workbook.sheets[draftImported.workbook.sheetOrder[0]].cellData[0][0].v, '未保存副本');
    assert.equal(workbooks.getWorkbook(admin, id).version, 3, 'draft export cannot persist edits');
    const backupPath = path.join(scratch, 'backup.db');
    await db.backup(backupPath);
    backup = new Database(backupPath);
    assert.equal(backup.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(backup.pragma('foreign_key_check'), []);
    assert.deepEqual(backup.prepare('SELECT originalFile FROM workbooks WHERE id=?').get(importedId).originalFile, converted.bytes);
    assert.equal(backup.prepare('SELECT COUNT(*) AS total FROM workbook_versions WHERE workbookId=?').get(id).total, 3);
    assert.equal(backup.prepare('SELECT access FROM user_workbook_permissions WHERE userId=? AND category=?').get('qa-reader', 'after-sales').access, 'read');
    initDatabase(backup);
    const backupDeps = { ...deps, '@/lib/db': { __esModule: true, default: backup } };
    const backupAuth = load('src/lib/auth.ts', { ...backupDeps, '@/lib/api-helpers': api });
    const restoredStore = load('src/lib/workbooks.ts', { ...backupDeps, '@/lib/auth': backupAuth });
    const backupDetail = restoredStore.getWorkbook(admin, importedId);
    assert.equal(backupDetail.name, '自由每日记录');
    assert.equal(backupDetail.snapshot.sheets[backupDetail.snapshot.sheetOrder[0]].cellData[0][0].v, 'QA 内容');
    assert.deepEqual(restoredStore.originalWorkbook(admin, importedId).bytes, converted.bytes);
    assert.equal(restoredStore.workbookHistory(admin, id).items.length, 3);
    const sessionLease = workbooks.acquireWorkbookLease(admin, id, sessionId);
    db.prepare('UPDATE sessions SET revokedAt=? WHERE id=?').run(new Date().toISOString(), sessionId);
    assert.throws(() => workbooks.saveWorkbook(admin, id, sessionId, { snapshot: initial, version: 3, lockToken: sessionLease.token }), error => error.code === 'WORKBOOK_LOCK_LOST');
    cookie = secondSession;
    const third = auth.getUserById(adminId);
    const secondSessionId = await auth.currentSessionId();
    assert(workbooks.acquireWorkbookLease(third, id, secondSessionId).token, 'revoked session does not keep the lock');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    console.log('Workbook API, permission, lease, conflict, XLSX, original, recovery export and SQLite backup tests passed.');
  } finally {
    backup?.close();
    db.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
