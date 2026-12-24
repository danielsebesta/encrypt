import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (name: string) => readFileSync(path.resolve(import.meta.dirname, '..', name), 'utf8').replace(/\r\n/g, '\n');

test('every job that deploys runs on main only, whatever started the workflow', () => {
  const workflow = read('.github/workflows/deploy.yml');
  const jobs = workflow.slice(workflow.indexOf('\njobs:\n') + 7).split(/\n(?=  [\w-]+:\n)/).filter((job) => job.trim());
  assert.equal(jobs.length, 1);
  for (const job of jobs) assert.match(job, /^    if: github\.ref == 'refs\/heads\/main'$/m);
});

test('the live check ends with the verdict of the comparison', () => {
  const workflow = read('.github/workflows/verify-live.yml');
  const last = workflow.slice(workflow.lastIndexOf('      - name:'));
  assert.match(last, /\n        run: node scripts\/verify-deployment\.mjs "\$SITE" --dist "\$RUNNER_TEMP\/deployed\/dist\/client"\n$/);
  assert.doesNotMatch(workflow, /exit 0|continue-on-error|set \+e/);
  assert.equal(workflow.match(/build-integrity\.json/g)?.length, 1);
});

test('the bundled TURN relay carries UDP only', () => {
  const entrypoint = read('docker/entrypoint.sh');
  const config = entrypoint.slice(entrypoint.indexOf('echo "listening-port='), entrypoint.indexOf('> "$runtime/turnserver.conf"'));
  assert.match(config, /^    echo "no-tcp-relay"$/m);
  assert.match(config, /^    echo "use-auth-secret"$/m);
});
