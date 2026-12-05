const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { runMigration } = require('../../scripts/migrate-vercel.cjs');

test('only production builds run migrations using a direct PostgreSQL connection', () => {
  let calls = 0;
  const spawn = (_command, args, options) => {
    calls++;
    assert.deepEqual(args.slice(1), ['migrate', 'deploy', '--schema', path.join('prisma', 'schema.prisma')]);
    assert.equal(new URL(options.env.DATABASE_URL).hostname, 'ep-example.region.aws.neon.tech');
    return { status: 0 };
  };
  const DATABASE_URL = 'postgresql://user:password@ep-example-pooler.region.aws.neon.tech/db';
  assert.equal(runMigration({ VERCEL_ENV: 'preview', DATABASE_URL }, spawn), 0);
  assert.equal(calls, 0);
  assert.equal(runMigration({ VERCEL_ENV: 'production', DATABASE_URL }, spawn), 0);
  assert.equal(calls, 1);
  assert.equal(runMigration({
    VERCEL_ENV: 'production', DATABASE_URL: 'postgresql://user:password@wrong-host/db',
    DIRECT_DATABASE_URL: 'postgresql://user:password@ep-example.region.aws.neon.tech/db',
  }, spawn), 0);
  assert.equal(calls, 2);
});

test('production builds fail when the migration cannot run', () => {
  assert.equal(runMigration({ VERCEL_ENV: 'production' }, () => assert.fail('spawned without a URL')), 1);
  assert.equal(runMigration({ VERCEL_ENV: 'production', DATABASE_URL: 'not-a-url' }, () => assert.fail('spawned with invalid URL')), 1);
  assert.equal(runMigration({ VERCEL_ENV: 'production', DATABASE_URL: 'postgresql://user:password@host/db' },
    () => ({ status: 1 })), 1);
});
