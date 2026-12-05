const { spawnSync } = require('node:child_process');
const path = require('node:path');

function runMigration(env, spawn = spawnSync) {
  if (env.VERCEL_ENV !== 'production') {
    console.log('Skipping database migrations outside Vercel production.');
    return 0;
  }

  const connectionString = env.DIRECT_DATABASE_URL || env.DATABASE_URL;
  if (!connectionString) {
    console.error('DATABASE_URL or DIRECT_DATABASE_URL is required for production migrations.');
    return 1;
  }

  let url;
  try {
    url = new URL(connectionString);
  } catch {
    console.error('The production database URL is invalid.');
    return 1;
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    console.error('The production database URL must use PostgreSQL.');
    return 1;
  }
  if (url.hostname.endsWith('.neon.tech')) {
    url.hostname = url.hostname.replace(/-pooler(?=\.)/, '');
  }

  const result = spawn(process.execPath, [
    path.join(__dirname, '..', 'backend', 'node_modules', 'prisma', 'build', 'index.js'),
    'migrate', 'deploy', '--schema', path.join('prisma', 'schema.prisma'),
  ], {
    cwd: path.join(__dirname, '..', 'backend'),
    env: { ...env, DATABASE_URL: url.toString() },
    stdio: 'inherit',
  });
  if (result.error) {
    console.error('Could not start Prisma migrate deploy:', result.error.message);
    return 1;
  }
  if (result.status !== 0) {
    console.error('Production database migration failed.');
    return result.status || 1;
  }
  return 0;
}

if (require.main === module) process.exitCode = runMigration(process.env);
module.exports = { runMigration };
