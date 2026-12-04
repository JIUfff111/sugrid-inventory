const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
const { NextRequest } = require('next/server');
const ts = require('typescript');
const { initDatabase } = require('./database.cjs');

const root = path.resolve(__dirname, '..');
function load(relative, overrides = {}) {
  const filename = path.join(root, relative);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  const target = new Module(filename, module);
  target.filename = filename;
  target.paths = Module._nodeModulePaths(path.dirname(filename));
  const native = target.require.bind(target);
  target.require = name => Object.hasOwn(overrides, name) ? overrides[name] : native(name);
  target._compile(compiled, filename);
  return target.exports;
}

function fixture(t, editorRole = 'viewer') {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.pragma('foreign_keys=ON');
  initDatabase(db);
  const api = load('src/lib/api-helpers.ts');
  const access = load('src/lib/workbook-access.ts');
  const deps = { '@/lib/db': { __esModule: true, default: db }, '@/lib/api-helpers': api, '@/lib/workbook-access': access };
  let cookie;
  const auth = load('src/lib/auth.ts', {
    ...deps, 'next/headers': { cookies: async () => ({ get: () => cookie ? { value: cookie } : undefined }) },
  });
  const workbooks = load('src/lib/workbooks.ts', { ...deps, '@/lib/auth': auth });
  const users = load('src/app/api/users/route.ts', { ...deps, '@/lib/auth': auth });
  const me = load('src/app/api/auth/me/route.ts', { ...deps, '@/lib/auth': auth });
  const adminId = 'experience-qa';
  const editorId = 'workbook-editor-qa';
  const createUser = db.prepare('INSERT INTO users (id, username, password, role, status, canViewInventory, canEditInventory) VALUES (?, ?, ?, ?, ?, 1, 0)');
  const fixturePassword = auth.hashPassword(randomUUID());
  createUser.run(adminId, adminId, fixturePassword, 'admin', 'active');
  createUser.run(editorId, editorId, fixturePassword, editorRole, 'active');
  if (editorRole === 'warehouse_manager') {
    const warehouse = db.prepare('INSERT INTO warehouses (id, code, name) VALUES (?, ?, ?)');
    warehouse.run('qa-warehouse-a', 'QAA', 'QA 仓 A');
    warehouse.run('qa-warehouse-b', 'QAB', 'QA 仓 B');
    db.prepare('INSERT INTO user_warehouses (userId, warehouseId) VALUES (?, ?)').run(editorId, 'qa-warehouse-a');
  }
  const adminSession = auth.createSession(adminId);
  const editorSession = auth.createSession(editorId);
  const otherSession = auth.createSession(editorId);
  const signIn = session => { cookie = session; };
  const patch = async (fields, status = 200) => {
    signIn(adminSession);
    const response = await users.PATCH(new NextRequest('http://localhost/api/users', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: editorId, ...fields }),
    }));
    const payload = await response.json();
    assert.equal(response.status, status, JSON.stringify(payload));
    return payload.data;
  };
  return { auth, workbooks, me, adminId, editorId, adminSession, editorSession, otherSession, signIn, patch };
}

test('changing workbook permissions preserves existing sign-ins and releases only the downgraded edit lock', async t => {
  const { auth, workbooks, me, adminId, editorId, adminSession, editorSession, otherSession, signIn, patch } = fixture(t);
  const initial = { 'after-sales': { access: 'edit', canDownload: true }, daily: { access: 'edit', canDownload: false } };
  assert.equal((await patch({ workbookPermissions: initial })).sessionsRevoked, false);

  const admin = auth.getUserById(adminId);
  const afterSales = workbooks.createWorkbook(admin, 'after-sales', 'QA 售后工单');
  const daily = workbooks.createWorkbook(admin, 'daily', 'QA 每日工单');
  signIn(editorSession);
  const editor = await auth.getCurrentUser();
  assert.equal(editor.id, editorId);
  assert.deepEqual(editor.workbookPermissions, initial);
  const sessionId = await auth.currentSessionId();
  const afterSalesLease = workbooks.acquireWorkbookLease(editor, afterSales.id, sessionId);
  const dailyLease = workbooks.acquireWorkbookLease(editor, daily.id, sessionId);
  const next = { ...initial, 'after-sales': { access: 'read', canDownload: false } };
  const result = await patch({ workbookPermissions: next });
  assert.equal(result.sessionsRevoked, false);
  assert.deepEqual(result.user.workbookPermissions, next);

  signIn(editorSession);
  assert.equal(await auth.currentSessionId(), sessionId);
  const renewedEditor = await auth.getCurrentUser();
  const response = await me.GET();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data.user.workbookPermissions, next);
  assert.equal(workbooks.getWorkbook(renewedEditor, afterSales.id).lock, null);
  assert.throws(() => workbooks.acquireWorkbookLease(renewedEditor, afterSales.id, sessionId, afterSalesLease.token), error => error.code === 'FORBIDDEN');
  assert.throws(() => workbooks.saveWorkbook(renewedEditor, afterSales.id, sessionId, {
    version: afterSales.version, lockToken: afterSalesLease.token, snapshot: afterSales.snapshot,
  }), error => error.code === 'FORBIDDEN');
  assert.throws(() => workbooks.downloadWorkbook(renewedEditor, afterSales.id), error => error.code === 'FORBIDDEN');
  assert.equal(workbooks.acquireWorkbookLease(renewedEditor, daily.id, sessionId, dailyLease.token).token, dailyLease.token);

  signIn(otherSession);
  assert.deepEqual((await auth.getCurrentUser()).workbookPermissions, next);
  signIn(adminSession);
  assert.ok(workbooks.acquireWorkbookLease(admin, afterSales.id, await auth.currentSessionId()).token);

  const revoked = { ...next, 'after-sales': { access: 'none', canDownload: false } };
  assert.equal((await patch({ workbookPermissions: revoked })).sessionsRevoked, false);
  signIn(editorSession);
  const readRevoked = await auth.getCurrentUser();
  assert.throws(() => workbooks.getWorkbook(readRevoked, afterSales.id), error => error.code === 'NOT_FOUND');
});

test('account changes which previously signed out all sessions still do', async t => {
  for (const [name, fields, editorRole] of [
    ['disabling the account', { status: 'disabled' }],
    ['changing the role', { role: 'admin' }],
    ['resetting the password', { newPassword: randomUUID() }],
    ['changing inventory permissions', { canEditInventory: true }, 'warehouse_manager'],
    ['changing warehouse assignments', { warehouseIds: ['qa-warehouse-b'] }, 'warehouse_manager'],
  ]) {
    await t.test(name, async tt => {
      const { auth, editorSession, otherSession, signIn, patch } = fixture(tt, editorRole);
      assert.equal((await patch(fields)).sessionsRevoked, true);
      for (const session of [editorSession, otherSession]) {
        signIn(session);
        assert.equal(await auth.currentSessionId(), null);
        assert.equal(await auth.getCurrentUser(), null);
      }
    });
  }
});
