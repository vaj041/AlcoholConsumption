const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('local setup creates missing configuration without overwriting existing or supplied configuration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alcohol-local-setup-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'));
    const script = path.join(dir, 'scripts', 'setup-local-env.js');
    fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'setup-local-env.js'), script);
    fs.writeFileSync(path.join(dir, '.env.local.example'),
      'DATABASE_URL="file:test.db"\nJWT_SECRET="placeholder"\nDEFAULT_ADMIN_PASSWORD="placeholder"\n');
    const env = { ...process.env };
    delete env.DATABASE_URL;
    const run = (variables) => execFileSync(process.execPath, [script], { env: variables, encoding: 'utf8' });

    run({ ...env, DATABASE_URL: 'file:existing.db' });
    assert.equal(fs.existsSync(path.join(dir, '.env')), false);
    const output = run(env);
    assert.match(output, /Created backend\/\.env/);
    const generated = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    assert.match(generated, /DATABASE_URL="file:test.db"/);
    const secret = /^JWT_SECRET="([0-9a-f]{64})"$/m.exec(generated)[1];
    const password = /^DEFAULT_ADMIN_PASSWORD="([0-9a-f]{36})"$/m.exec(generated)[1];
    assert.ok(!output.includes(secret) && !output.includes(password));
    run(env);
    assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), generated);
    fs.unlinkSync(path.join(dir, '.env'));
    run(env);
    const second = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    assert.notEqual(/^JWT_SECRET="([^"]+)"$/m.exec(second)[1], secret);
    assert.notEqual(/^DEFAULT_ADMIN_PASSWORD="([^"]+)"$/m.exec(second)[1], password);
    fs.writeFileSync(path.join(dir, '.env'), 'DATABASE_URL="file:custom.db"\n');
    run(env);
    assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'DATABASE_URL="file:custom.db"\n');
    const old = 'DATABASE_URL="file:custom.db"\nJWT_SECRET="local-development-secret-change-before-deploy"\nDEFAULT_ADMIN_PASSWORD="xxxxxx"\n';
    fs.writeFileSync(path.join(dir, '.env'), old);
    const warning = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
    assert.equal(warning.status, 0);
    assert.match(warning.stderr, /old public local JWT secret/);
    assert.match(warning.stderr, /old default admin password/);
    assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), old);
    assert.ok(!warning.stdout.includes('xxxxxx') && !warning.stderr.includes('xxxxxx'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
