const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

/** Exercises the real maintenance script, e.g. an active upgrade delays work and a stopped database rejects it. */
test('staging maintenance preflight waits for upgrades and requires an active database', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'outlierfit-maintenance-'));
  const stateFile = path.join(directory, 'calls');
  const script = path.resolve(__dirname, '../../scripts/deploy/wait-for-maintenance.sh');
  try {
    fs.writeFileSync(path.join(directory, 'systemctl'), `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'show') {
  const file = process.env.MAINTENANCE_TEST_STATE;
  const calls = Number(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, String(calls + 1));
  console.log(calls === 0 && process.env.MAINTENANCE_TEST_BUSY === '1' ? 'active\\ninactive' : 'inactive\\ninactive');
  process.exit(0);
}
process.exit(process.env.MAINTENANCE_TEST_DB_DOWN === '1' ? 3 : 0);
`, { mode: 0o700 });
    // Avoid a real five-second wait while still executing the script's upgrade-polling loop.
    fs.writeFileSync(path.join(directory, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    /** Resets the simulated service states for each invocation without contacting any VM. */
    function run(seconds, changes = {}) {
      fs.writeFileSync(stateFile, '0');
      return spawnSync('bash', [script, String(seconds)], {
        encoding: 'utf8', timeout: 5000,
        env: { ...process.env, PATH: `${directory}${path.delimiter}${process.env.PATH}`,
          MAINTENANCE_TEST_STATE: stateFile, MAINTENANCE_TEST_BUSY: '0', MAINTENANCE_TEST_DB_DOWN: '0', ...changes },
      });
    }
    const waited = run(600, { MAINTENANCE_TEST_BUSY: '1' });
    assert.equal(waited.status, 0, waited.stderr);
    assert.match(waited.stderr, /Waiting for staging OS maintenance/);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), '2');
    assert.match(waited.stdout, /PostgreSQL is active/);
    assert.equal(run(0).status, 0);
    const busy = run(0, { MAINTENANCE_TEST_BUSY: '1' });
    assert.equal(busy.status, 1);
    assert.match(busy.stderr, /aborting before build\/deploy\/tests/);
    assert.equal(run(600, { MAINTENANCE_TEST_DB_DOWN: '1' }).status, 3);
    assert.equal(run('invalid').status, 2);

    const source = fs.readFileSync(path.resolve(__dirname, '../../scripts/deploy/ci.sh'), 'utf8');
    for (const [action, operation] of [['build', 'npm ci'], ['deploy', 'scp '], ['regression', 'node scripts/deploy/playwright-regression.mjs']]) {
      const section = source.split(`  ${action})`)[1].split('\n    ;;')[0];
      assert.ok(section.indexOf('wait_for_staging_maintenance') < section.indexOf(operation));
      assert.ok(section.includes('wait_for_staging_maintenance'));
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

/** Both browser gates need Playwright's versioned FFmpeg cache, e.g. ffmpeg-1011, even with system Chrome installed. */
test('Jenkins installs FFmpeg after package dependencies before either browser suite', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../scripts/deploy/ci.sh'), 'utf8');
  for (const action of ['smoke', 'regression']) {
    const section = source.split(`  ${action})`)[1].split('\n    ;;')[0];
    const install = section.indexOf('npx playwright install ffmpeg');
    assert.ok(install > section.indexOf('npm ci --include=dev'));
    const run = action === 'smoke' ? section.indexOf('run test:smoke:production') : section.indexOf('node scripts/deploy/playwright-regression.mjs');
    assert.ok(run > install);
  }
});

/** Ensures production runs its read-only tagged Playwright features before finalization. */
test('production promotion runs only production-safe Playwright smoke features before finalization', () => {
  const root = path.resolve(__dirname, '../..');
  const pipeline = fs.readFileSync(path.join(root, 'Jenkinsfile'), 'utf8');
  assert.ok(pipeline.indexOf('production smoke') > pipeline.indexOf('production deploy'));
  assert.ok(pipeline.indexOf('production smoke') < pipeline.indexOf('production finalize'));
  assert.doesNotMatch(pipeline, /production auth|mvn\b/);
  assert.match(pipeline, /test-results-production\/junit\.xml/);
  const ci = fs.readFileSync(path.join(root, 'scripts/deploy/ci.sh'), 'utf8');
  assert.match(ci, /run test:smoke:production/);
  assert.doesNotMatch(ci, /auth-smoke\.mjs|smoke\.cjs/);
  for (const filename of ['scripts/deploy/smoke.cjs', 'scripts/deploy/auth-smoke.mjs']) {
    assert.equal(fs.existsSync(path.join(root, filename)), false);
  }
  const config = fs.readFileSync(path.join(root, 'playwright-tests/playwright.production.config.ts'), 'utf8');
  assert.match(config, /features\/production\/\*\.feature/);
  assert.match(config, /baseURL: "https:\/\/outlierfit\.shop"/);
  assert.doesNotMatch(config, /support\/fixtures|support\/bdd|TEST_DATABASE_URL/);
  const fixtures = fs.readFileSync(path.join(root, 'playwright-tests/production/fixtures.ts'), 'utf8');
  assert.match(fixtures, /\["GET", "HEAD", "OPTIONS"\]/);
  assert.match(fixtures, /route\.abort/);
  const scripts = JSON.parse(fs.readFileSync(path.join(root, 'playwright-tests/package.json'), 'utf8')).scripts;
  assert.match(scripts['test:smoke:production'], /--config playwright\.production\.config\.ts$/);
  // Let the dedicated config require BOTH tags; a CLI --grep would override its production-safe filter.
  assert.doesNotMatch(scripts['test:smoke:production'], /--grep/);
  assert.match(config, /grep:.*@smoke.*@production-safe/);
});

/** Checks the complete staging gate environment without Secret Manager access or any browser/payment actions. */
test('Playwright regression is pinned to staging test mode and its tunneled database', async () => {
  const { buildStagingRegressionEnv } = await import('../../scripts/deploy/playwright-regression.mjs');
  const runtime = {
    APP_URL: 'https://staging.outlierfit.shop', NEXTAUTH_URL: 'https://staging.outlierfit.shop',
    PGDATABASE: 'outlierfit_staging', PGUSER: 'unit-user', PGPASSWORD: 'unit:$password@',
    STRIPE_SECRET_KEY: 'sk_test_unit', RESEND_FROM_EMAIL: 'unit@example.invalid',
  };
  const ci = { GMAIL_ACCESS_TOKEN: 'unit-token', STRIPE_SECRET_KEY: 'sk_live_ignored', TEST_DATABASE_URL: 'postgresql://wrong/database' };
  const env = buildStagingRegressionEnv(runtime, ci, { HTTPS_PROXY: 'http://wrong-proxy.invalid', PLAYWRIGHT_BASE_URL: 'https://outlierfit.shop' });
  assert.equal(env.PLAYWRIGHT_BASE_URL, 'https://staging.outlierfit.shop');
  assert.equal(env.PLAYWRIGHT_STAGING_REGRESSION, '1');
  assert.equal(env.STRIPE_SECRET_KEY, 'sk_test_unit');
  const db = new URL(env.TEST_DATABASE_URL);
  assert.equal(db.hostname, '127.0.0.1');
  assert.equal(db.port, '15432');
  assert.equal(db.pathname, '/outlierfit_staging');
  assert.equal(decodeURIComponent(db.password), runtime.PGPASSWORD);
  assert.equal(env.RUN_MAIL_TESTS, '1');
  assert.equal(env.RUN_PAYMENT_TESTS, '1');
  assert.equal(env.RUN_MOCK_PAYMENT_TESTS, '0');
  assert.equal(env.NO_PROXY, '*');
  assert.equal(env.HTTPS_PROXY, '');
  for (const [changes, message] of [
    [{ PGDATABASE: 'outlierfit_production' }, /staging database/],
    [{ STRIPE_SECRET_KEY: 'sk_live_unit' }, /test-mode key/],
    [{ APP_URL: 'https://outlierfit.shop' }, /staging origin/],
    [{ EMAIL_VERIFICATION_APP_URL: 'http://localhost:3000' }, /staging origin/],
  ]) assert.throws(() => buildStagingRegressionEnv({ ...runtime, ...changes }, ci, {}), message);
  assert.throws(() => buildStagingRegressionEnv(runtime, {}, {}), /Gmail credentials/);
});

/** Ensures staging runs Playwright regression before publishing the artifact for production. */
test('staging deployment publishes artifacts only after the Playwright regression gate', () => {
  const root = path.resolve(__dirname, '../..');
  const pipeline = fs.readFileSync(path.join(root, 'Jenkinsfile.staging'), 'utf8');
  assert.match(pipeline, /ci\.sh staging regression/);
  assert.doesNotMatch(pipeline, /ci\.sh staging (smoke|auth|full)\b|mvn\b/);
  assert.ok(pipeline.indexOf('staging regression') > pipeline.indexOf('staging deploy'));
  assert.ok(pipeline.indexOf('staging regression') < pipeline.indexOf('staging publish'));
  assert.match(pipeline, /playwright-tests\/test-results\/junit\.xml/);
  assert.match(pipeline, /archiveArtifacts/);
  const scripts = JSON.parse(fs.readFileSync(path.join(root, 'playwright-tests/package.json'), 'utf8')).scripts;
  assert.match(scripts['test:regression:staging'], /PLAYWRIGHT_STAGING_REGRESSION=1/);
  assert.match(scripts['test:regression:staging'], /--workers=3/);
  assert.equal(scripts['pretest:regression:staging'], 'PLAYWRIGHT_STAGING_REGRESSION=1 bddgen');
  // Per-project filters must not be overridden by a command-wide grep-invert, which could duplicate mail scenarios.
  assert.doesNotMatch(scripts['test:regression:staging'], /--grep/);
  const config = fs.readFileSync(path.join(root, 'playwright-tests/playwright.config.ts'), 'utf8');
  assert.match(config, /name: "chromium-ui"[\s\S]*?fullyParallel: true,[\s\S]*?workers: 3/);
  for (const project of ['chromium-external', 'api', 'support']) {
    assert.match(config, new RegExp(`name: "${project}"[\\s\\S]*?workers: 1`));
  }
});

/** Checks private env serialization, e.g. a dollar sign remains data rather than executable shell syntax. */
test('deployment environment files are private and reject multiline entries', async () => {
  const { writeEnv } = await import('../../scripts/deploy/secret-env.mjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'outlierfit-deploy-'));
  try {
    const filename = path.join(directory, 'runtime.env');
    writeEnv(filename, { PGPORT: 5432, EXAMPLE: 'literal $value' });
    assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
    assert.deepEqual(require('dotenv').parse(fs.readFileSync(filename)), { PGPORT: '5432', EXAMPLE: 'literal $value' });
    assert.throws(() => writeEnv(filename, { BAD: 'first\nsecond' }), /Invalid environment/);
    assert.throws(() => writeEnv(filename, { 'BAD-NAME': 'value' }), /Invalid environment/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

/** Rejects arbitrary secret names before any metadata/network request, e.g. another project's secret. */
test('deployment secret reader only accepts OutlierFit environment secrets', async () => {
  const { readSecret } = await import('../../scripts/deploy/secret-env.mjs');
  await assert.rejects(readSecret('unrelated-secret'), /Unexpected deployment secret/);
});

/** Validates release arguments before root-owned state can be touched, e.g. ../etc cannot become a release ID. */
test('release helper rejects traversal and unknown environments/actions', () => {
  const script = path.resolve(__dirname, '../../scripts/deploy/remote-release.sh');
  for (const args of [['production', '../etc', 'deploy'], ['unknown', 'a'.repeat(40), 'deploy'], ['staging', 'a'.repeat(40), 'shell']]) {
    assert.equal(spawnSync('bash', [script, ...args]).status, 2);
  }
});

/** Enforces confidentiality in source and archives, e.g. the former passport URL has no public source file. */
test('artifact packaging excludes secrets and the sensitive public scan', () => {
  assert.equal(fs.existsSync(path.resolve(__dirname, '../../public/products/levis/000VT-0000/passport.png')), false);
  const source = fs.readFileSync(path.resolve(__dirname, '../../scripts/deploy/ci.sh'), 'utf8');
  assert.ok(source.includes("--exclude='.env*'"));
  assert.ok(source.includes('--exclude=.local'));
  assert.ok(source.includes('--exclude=public/products/levis/000VT-0000/passport.png'));
  assert.doesNotMatch(source, /source \.env/);
});

/** Tests actual tar exclusion behavior using fake files, e.g. a passport-named fixture is absent from the archive. */
test('tar artifact excludes private fixtures while retaining normal product assets', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'outlierfit-package-'));
  const fixture = path.join(directory, 'source');
  try {
    for (const file of ['.env.local', '.local/credential.json', '.git/config', 'public/products/levis/000VT-0000/passport.png', 'public/products/9653/1.jpg']) {
      const filename = path.join(fixture, file);
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      fs.writeFileSync(filename, 'synthetic test fixture, not real data');
    }
    const archive = path.join(directory, 'artifact.tar');
    const result = spawnSync('tar', ['--exclude=.git', '--exclude=.env*', '--exclude=.local',
      '--exclude=public/products/levis/000VT-0000/passport.png', '-cf', archive, '.'], {
      cwd: fixture, env: { ...process.env, COPYFILE_DISABLE: '1' }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const listing = spawnSync('tar', ['-tf', archive], { encoding: 'utf8' });
    assert.equal(listing.status, 0);
    assert.match(listing.stdout, /public\/products\/9653\/1\.jpg/);
    assert.doesNotMatch(listing.stdout, /passport\.png|\.env\.local|\.local\/|\.git\//);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
