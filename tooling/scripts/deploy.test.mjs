// The deploy script's rules, run with a stand-in verifier and start command: an unsigned digest changes nothing, a signed
// one is written with the previous kept, and a rollback returns to it after the same check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

const script = new URL('./deploy.sh', import.meta.url).pathname;
const hex = (c) => c.repeat(64);
const line = (app, c) => `INVICTUS_${app}_DIGEST=sha256:${hex(c)}`;

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'deploy-'));
  // The verifier logs its arguments and refuses a digest of only f; the start command logs that it ran.
  writeFileSync(
    join(dir, 'cosign'),
    '#!/bin/sh\necho "$@" >> "$DEPLOY_ROOT/cosign.log"\ncase "$*" in *sha256:ffff*) exit 1;; esac\n',
  );
  writeFileSync(join(dir, 'up'), '#!/bin/sh\necho up >> "$DEPLOY_ROOT/up.log"\n');
  chmodSync(join(dir, 'cosign'), 0o755);
  writeFileSync(join(dir, 'production-up.sh'), '');
  writeFileSync(
    join(dir, '.env'),
    `INVICTUS_ENV=staging\n${line('API', '1')}\n${line('WORKER', '1')}\nWEB_ORIGIN=https://app.example.com\n`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (...args) =>
  spawnSync('sh', [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, DEPLOY_ROOT: dir, COSIGN: join(dir, 'cosign'), DEPLOY_UP: join(dir, 'up') },
  });
const file = (name) => {
  try {
    return readFileSync(join(dir, name), 'utf8');
  } catch {
    return undefined;
  }
};
const digests = (lines) => {
  writeFileSync(join(dir, 'next'), `${lines.join('\n')}\n`);
  return join(dir, 'next');
};

describe('deploy.sh', () => {
  it('refuses a digest the verifier refuses, before it changes or starts anything', () => {
    const before = file('.env');
    const result = run(digests([line('API', '2'), line('WEB', 'f')]));
    assert.notEqual(result.status, 0);
    assert.equal(file('.env'), before);
    assert.equal(file('up.log'), undefined);
  });

  it('refuses a file that names one app twice, before it verifies or changes anything', () => {
    const before = file('.env');
    const result = run(digests([line('API', '2'), line('API', '3')]));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /names an app twice/);
    assert.equal(file('.env'), before);
    assert.equal(file('cosign.log'), undefined);
  });

  for (const command of ['sort', 'uniq']) {
    for (const output of ['', 'INVICTUS_API_DIGEST']) {
      it(`stops before verification or writes when ${command} fails with output ${JSON.stringify(output)}`, () => {
        const before = file('.env');
        const previous = `${line('API', '0')}\n`;
        writeFileSync(join(dir, '.deploy-previous'), previous);
        writeFileSync(join(dir, command), `#!/bin/sh\nprintf '%s' '${output}'\nexit 1\n`);
        chmodSync(join(dir, command), 0o755);
        const source = digests([line('API', '2'), line('WEB', '3')]);
        for (const options of [[], ['--dry-run']]) {
          const result = spawnSync('sh', [script, ...options, source], {
            encoding: 'utf8',
            env: {
              ...process.env,
              PATH: `${dir}:${process.env.PATH}`,
              DEPLOY_ROOT: dir,
              COSIGN: join(dir, 'cosign'),
              DEPLOY_UP: join(dir, 'up'),
            },
          });
          assert.notEqual(result.status, 0);
          assert.match(result.stderr, /cannot validate duplicate apps/);
          assert.equal(file('.env'), before);
          assert.equal(file('.deploy-previous'), previous);
          assert.equal(file('cosign.log'), undefined);
          assert.equal(file('up.log'), undefined);
        }
      });
    }
  }

  it('refuses a file that holds anything but digests, or a short digest', () => {
    assert.notEqual(run(digests(['INVICTUS_ENV=production'])).status, 0);
    assert.notEqual(run(digests(['INVICTUS_API_DIGEST=sha256:abc'])).status, 0);
    assert.notEqual(run(digests([line('API', '2'), 'PATH=/tmp'])).status, 0);
    assert.equal(file('up.log'), undefined);
  });

  it('refuses an app named twice before verification or writes, including on dry runs', () => {
    const before = file('.env');
    const previous = `${line('API', '0')}\n`;
    writeFileSync(join(dir, '.deploy-previous'), previous);
    for (const app of ['API', 'WORKER', 'INDEXER', 'TELEGRAM', 'WEB']) {
      for (const options of [[], ['--dry-run']]) {
        const result = run(...options, digests([line(app, '2'), line('API', '2'), line(app, '3')]));
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /names an app twice/);
        assert.equal(file('.env'), before);
        assert.equal(file('.deploy-previous'), previous);
        assert.equal(file('cosign.log'), undefined);
        assert.equal(file('up.log'), undefined);
      }
    }
  });

  it('refuses identical duplicate digests too: one digest per app', () => {
    const result = run(digests([line('API', '2'), line('WEB', '3'), line('API', '2')]));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /names an app twice/);
    assert.equal(file('up.log'), undefined);
  });

  it('still verifies and restores existing rollback points with conflicting digests', () => {
    const previous = `${line('API', '2')}\n${line('API', '3')}\n`;
    writeFileSync(join(dir, '.deploy-previous'), previous);
    const result = run('--rollback');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(file('cosign.log').split('\n').filter(Boolean).length, 2);
    assert.ok(file('.env').endsWith(previous));
    assert.equal(file('up.log'), 'up\n');
  });

  it('verifies against the main workflow of the repository, writes the digests, keeps the previous and starts', () => {
    const result = run(digests([line('API', '2'), line('INDEXER', '2')]));
    assert.equal(result.status, 0, result.stderr);
    const log = file('cosign.log');
    assert.match(
      log,
      /--certificate-identity https:\/\/github\.com\/InvictusLP\/invictus\/\.github\/workflows\/ci\.yml@refs\/heads\/main/,
    );
    assert.match(log, /--certificate-oidc-issuer https:\/\/token\.actions\.githubusercontent\.com/);
    assert.match(log, new RegExp(`ghcr\\.io/invictuslp/invictus-indexer@sha256:${hex('2')}`));
    const env = file('.env');
    assert.match(env, new RegExp(line('API', '2')));
    assert.match(env, new RegExp(line('INDEXER', '2')));
    assert.match(env, new RegExp(line('WORKER', '1')));
    assert.match(env, /^INVICTUS_ENV=staging$/m);
    assert.equal(env.match(/INVICTUS_API_DIGEST/g).length, 1);
    assert.equal(file('.deploy-previous'), `${line('API', '1')}\n${line('WORKER', '1')}\n`);
    assert.equal(file('up.log'), 'up\n');
  });

  it('verifies each target against its own web image repository', () => {
    const candidate = digests([line('WEB', '2')]);
    assert.equal(run('--dry-run', candidate).status, 0);
    assert.match(file('cosign.log'), /invictus-web-staging@sha256:/);
    writeFileSync(join(dir, '.env'), 'INVICTUS_ENV=production\n');
    writeFileSync(join(dir, 'cosign.log'), '');
    assert.equal(run('--dry-run', candidate).status, 0);
    assert.match(file('cosign.log'), /invictus-web@sha256:/);
    assert.doesNotMatch(file('cosign.log'), /invictus-web-staging/);
  });

  it('drops a stale rollback point when the deploy replaces no digest', () => {
    writeFileSync(join(dir, '.env'), 'INVICTUS_ENV=staging\n');
    writeFileSync(join(dir, '.deploy-previous'), `${line('API', '0')}\n`);
    writeFileSync(join(dir, '.deploy-previous.new'), `${line('API', '0')}\n`);
    const result = run(digests([line('API', '2')]));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(file('.deploy-previous'), undefined);
    assert.equal(file('.deploy-previous.new'), undefined);
    assert.notEqual(run('--rollback').status, 0);
  });

  it('writes nothing on a dry run', () => {
    const before = file('.env');
    const result = run('--dry-run', digests([line('API', '2')]));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /dry run: nothing changed/);
    assert.equal(file('.env'), before);
    assert.equal(file('.deploy-previous'), undefined);
    assert.equal(file('up.log'), undefined);
  });

  it('rolls back to the previous digests after verifying them again, leaving the rest of .env alone', () => {
    assert.notEqual(run('--rollback').status, 0);
    run(digests([line('API', '2')]));
    const result = run('--rollback');
    assert.equal(result.status, 0, result.stderr);
    const env = file('.env');
    assert.match(env, new RegExp(line('API', '1')));
    assert.match(env, new RegExp(line('WORKER', '1')));
    assert.match(env, /^WEB_ORIGIN=https:\/\/app\.example\.com$/m);
    assert.equal(file('cosign.log').match(new RegExp(hex('1'), 'g')).length >= 2, true);
    assert.equal(file('up.log'), 'up\nup\n');
  });
});
