const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

const backendDir = path.resolve(__dirname, '..');
const target = path.join(backendDir, '.env');

if (!process.env.DATABASE_URL) {
  try {
    let template = fs.readFileSync(path.join(backendDir, '.env.local.example'), 'utf8');
    for (const [key, bytes] of [['JWT_SECRET', 32], ['DEFAULT_ADMIN_PASSWORD', 18]]) {
      const pattern = new RegExp(`^${key}=.*$`, 'm');
      if (!pattern.test(template)) throw new Error(`Missing ${key} in .env.local.example`);
      template = template.replace(pattern, `${key}="${randomBytes(bytes).toString('hex')}"`);
    }
    fs.writeFileSync(target, template, { flag: 'wx', mode: 0o600 });
    console.log('Created backend/.env from .env.local.example for local development.');
    console.log('The generated password in backend/.env applies only when creating a new admin account.');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

if (fs.existsSync(target)) {
  const contents = fs.readFileSync(target, 'utf8');
  if (/^JWT_SECRET\s*=\s*["']?local-development-secret-change-before-deploy["']?\s*$/m.test(contents)) {
    console.warn('Warning: backend/.env uses the old public local JWT secret. Replace it with a unique random secret.');
  }
  if (/^DEFAULT_ADMIN_PASSWORD\s*=\s*["']?xxxxxx["']?\s*$/m.test(contents)) {
    console.warn('Warning: backend/.env contains the old default admin password. Change the account password in Settings and update the configuration.');
  }
}
