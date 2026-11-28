import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareTauriResourceDirectories } from '../scripts/prepare-tauri-resources.mjs';

const page = readFileSync(new URL('../src-tauri/installer-safe-upgrade.nsi', import.meta.url), 'utf8');
const hooks = readFileSync(new URL('../src-tauri/installer-hooks.nsh', import.meta.url), 'utf8');

function functionBody(source, name) {
  return source.split(new RegExp(`Function ${name}\\r?\\n`))[1]?.split('FunctionEnd')[0];
}

test('a clean checkout prepares both Tauri resource folders without changing staged binaries', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sugrid-tauri-resources-'));
  try {
    const service = path.join(root, 'src-tauri', 'resources', 'service-host');
    const updater = path.join(root, 'src-tauri', 'resources', 'updater');
    await prepareTauriResourceDirectories(root);
    assert.equal(existsSync(service), true);
    assert.equal(existsSync(updater), true);
    const binary = path.join(service, 'sugrid-inventory-service.exe');
    await writeFile(binary, 'existing binary');
    await prepareTauriResourceDirectories(root);
    assert.equal(await readFile(binary, 'utf8'), 'existing binary');
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.match(path.basename(root), /^sugrid-tauri-resources-/);
    await rm(root, { recursive: true, force: true });
  }
});

test('NSIS upgrades and same-version repairs skip the old uninstaller', () => {
  const reinstall = functionBody(page, 'PageReinstall');
  assert.ok(reinstall, 'Missing PageReinstall');
  const nsisBranch = reinstall.indexOf('$' + '{If} $WixMode = 0');
  const inplace = reinstall.indexOf('StrCpy $UpdateMode 1', nsisBranch);
  const skipPage = reinstall.indexOf('Abort', inplace);
  assert.ok(nsisBranch >= 0 && nsisBranch < inplace && inplace < skipPage);
  assert.ok(skipPage < reinstall.indexOf('nsDialogs::Create'));
  const downgrade = reinstall.indexOf('$' + '{If} $R0 = -1');
  const error = reinstall.indexOf('SetErrorLevel 6', downgrade);
  const quit = reinstall.indexOf('Quit', error);
  assert.ok(downgrade >= 0 && downgrade < error && error < quit && quit < nsisBranch);
});

test('updater registration failure exposes its diagnostic and fails installation', () => {
  assert.match(hooks, /nsExec::ExecToStack/);
  assert.match(hooks, /Pop \$0\s+Pop \$1/);
  assert.match(hooks, /"\$\{SUGRID_SERVICE_HOST\}" start/);
  assert.match(hooks, /"\$\{SUGRID_UPDATER\}" start-service/);
  assert.match(hooks, /DetailPrint "Updater installation failed \(exit \$0\): \$1"/);
  assert.match(hooks, /SetErrorLevel 1\s+Abort/);
});

test('first-install account page rejects an unqualified Windows name', () => {
  const pageBody = functionBody(page, 'PageOperator');
  const validation = functionBody(page, 'PageLeaveOperator');
  assert.ok(pageBody, 'Missing operator page');
  assert.ok(validation, 'Missing operator page validation');
  assert.match(pageBody, /ExpandEnvStrings \$OperatorAccount "%USERDOMAIN%\\%USERNAME%"/);
  assert.match(validation, /\$\{StrLoc\} \$0 \$OperatorAccount '\\' ">"/);
  assert.match(validation, /\$\{StrLoc\} \$0 \$OperatorAccount '@' ">"/);
  assert.match(validation, /Enter a qualified account/);
  assert.match(validation, /Abort/);
});

test('NSIS function bodies can be read from a CRLF checkout', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sugrid-nsis-crlf-'));
  try {
    const fixture = path.join(root, 'installer-safe-upgrade.nsi');
    await writeFile(fixture, page.replace(/\r?\n/g, '\r\n'));
    const windowsPage = await readFile(fixture, 'utf8');
    for (const name of ['PageReinstall', 'PageOperator', 'PageLeaveOperator']) {
      assert.ok(functionBody(windowsPage, name), `Missing ${name} in CRLF checkout`);
    }
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.match(path.basename(root), /^sugrid-nsis-crlf-/);
    await rm(root, { recursive: true, force: true });
  }
});
