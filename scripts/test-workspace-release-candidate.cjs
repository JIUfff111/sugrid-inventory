'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../.github/workflows/workspace-release-candidate.yml'), 'utf8');
const productionScript = source.match(/script: \|\r?\n((?: {12}[^\n]*\r?\n|\r?\n)+)/)?.[1];
assert(productionScript, 'Production provenance validation script is missing');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const validateProduction = new AsyncFunction('github', 'context', 'core', 'process', productionScript);

function fixture() {
  const runId = 1234;
  const commit = 'a'.repeat(40);
  return {
    run: {
      repository: { full_name: 'JIUfff111/sugrid-inventory' }, workflow_id: 10,
      event: 'workflow_dispatch', head_branch: 'main', status: 'completed', run_attempt: 1, head_sha: 'b'.repeat(40),
    },
    jobs: ['inventory', 'manager'].map(name => ({ name, status: 'completed', conclusion: 'success' })),
    artifacts: ['site', 'manager'].map(kind => ({
      name: `workspace-${kind}-0.3.0-${commit}`, expired: false, size_in_bytes: 100,
      workflow_run: { id: runId },
    })),
    env: { ARTIFACT_RUN_ID: String(runId), APPROVED_SHA: commit, RELEASE_VERSION: '0.3.0', REUSING_ARTIFACTS: 'true' },
  };
}

async function validate(value) {
  const outputs = {};
  const listJobsForWorkflowRun = Symbol('jobs');
  const listWorkflowRunArtifacts = Symbol('artifacts');
  const github = {
    rest: { actions: {
      getWorkflow: async () => ({ data: { id: 10 } }),
      getWorkflowRun: async () => ({ data: value.run }),
      listJobsForWorkflowRun, listWorkflowRunArtifacts,
    } },
    paginate: async endpoint => endpoint === listJobsForWorkflowRun ? value.jobs : value.artifacts,
  };
  await validateProduction(github, { repo: { owner: 'JIUfff111', repo: 'sugrid-inventory' } },
    { setOutput: (key, result) => { outputs[key] = result; } }, { env: value.env });
  return outputs;
}

test('release workflow preserves full builds and permits explicitly selected artifact acceptance', () => {
  assert.equal((source.match(/if: github\.ref == 'refs\/heads\/main' && inputs\.artifact_run_id == ''/g) || []).length, 2);
  assert.match(source, /always\(\).*inputs\.artifact_run_id != ''/);
  assert.match(source, /ACCEPTANCE_SHA:.*inputs\.acceptance_sha \|\| inputs\.commit_sha/);
  assert.match(source, /git checkout --detach \$env:ACCEPTANCE_SHA/);
  assert.match(source, /Both commits must belong to the pushed rebuild\/frontend-core branch/);
  assert.equal((source.match(/run-id: \$\{\{ steps\.production\.outputs\.run_id \}\}/g) || []).length, 2);
  assert.match(source, /089120892bc15809b4972b5f621013dfd727d010b1d7f2817ad980e70e2ee35e/);
  assert.match(source, /\$siteHash -cne \$site\.sha256 -or \$managerHash -cne \$manager\.sha256/);
  assert.match(source, /productionCommit = \$env:APPROVED_SHA/);
  assert.match(source, /acceptanceCommit = \$env:RESOLVED_ACCEPTANCE_SHA/);
});

test('release workflow accepts one verified artifact pair from successful production jobs', async () => {
  assert.deepEqual(await validate(fixture()), { run_id: '1234', attempt: '1', workflow_sha: 'b'.repeat(40) });
});

for (const [label, change] of [
  ['foreign repository', value => { value.run.repository.full_name = 'someone/other'; }],
  ['foreign workflow', value => { value.run.workflow_id = 11; }],
  ['unfinished production run', value => { value.run.status = 'in_progress'; }],
  ['failed production job', value => { value.jobs[1].conclusion = 'failure'; }],
  ['duplicate production job', value => { value.jobs.push(value.jobs[0]); }],
  ['expired artifact', value => { value.artifacts[0].expired = true; }],
  ['foreign artifact run', value => { value.artifacts[0].workflow_run.id = 5678; }],
  ['wrong artifact commit', value => { value.artifacts[0].name = 'workspace-site-0.3.0-wrong'; }],
  ['duplicate artifact', value => { value.artifacts.push(value.artifacts[0]); }],
]) {
  test(`release workflow rejects ${label}`, async () => {
    const value = fixture();
    change(value);
    await assert.rejects(validate(value));
  });
}
