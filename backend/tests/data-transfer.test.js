const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');

test('SQLite upgrades a database that already applied the original export migration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alcohol-transfer-upgrade-'));
  try {
    const source = path.join(__dirname, '..', 'prisma', 'sqlite', 'migrations');
    const migrations = path.join(dir, 'migrations');
    const newMigrations = ['20261128095900_capture_export_sequences', '20261205130000_export_id_defaults'];
    fs.mkdirSync(migrations);
    for (const name of fs.readdirSync(source)) {
      if (!newMigrations.includes(name)) fs.cpSync(path.join(source, name), path.join(migrations, name), { recursive: true });
    }
    const schema = path.join(dir, 'schema.prisma');
    fs.copyFileSync(path.join(__dirname, '..', 'prisma', 'sqlite', 'schema.prisma'), schema);
    const env = { ...process.env, DATABASE_URL: `file:${path.join(dir, 'test.db').replace(/\\/g, '/')}` };
    const migrate = () => execFileSync(process.execPath, [path.join('node_modules', 'prisma', 'build', 'index.js'),
      'migrate', 'deploy', '--schema', schema], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8' });
    migrate();
    for (const name of newMigrations) fs.cpSync(path.join(source, name), path.join(migrations, name), { recursive: true });
    const output = migrate();
    assert.match(output, /20261128095900_capture_export_sequences/);
    assert.match(output, /20261205130000_export_id_defaults/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('data transfer validates, isolates and atomically imports SpreadsheetML', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alcohol-transfer-'));
  const dbPath = path.join(dir, 'test.db');
  process.env.DATABASE_URL = `file:${dbPath.replace(/\\/g, '/')}`;
  process.env.NODE_ENV = 'production';
  process.env.JWT_SECRET = 'data-transfer-test-secret';
  let server;
  let prisma;
  try {
    const originalMigrations = path.join(__dirname, '..', 'prisma', 'sqlite', 'migrations');
    const stagedMigrations = path.join(dir, 'migrations');
    const newMigrations = ['20261128095900_capture_export_sequences', '20261128100000_export_ids', '20261205130000_export_id_defaults'];
    fs.mkdirSync(stagedMigrations);
    for (const name of fs.readdirSync(originalMigrations)) {
      if (!newMigrations.includes(name)) fs.cpSync(path.join(originalMigrations, name), path.join(stagedMigrations, name), { recursive: true });
    }
    const schema = path.join(dir, 'schema.prisma');
    fs.copyFileSync(path.join(__dirname, '..', 'prisma', 'sqlite', 'schema.prisma'), schema);
    const migrate = () => execFileSync(process.execPath, [path.join('node_modules', 'prisma', 'build', 'index.js'),
      'migrate', 'deploy', '--schema', schema], { cwd: path.join(__dirname, '..'), env: process.env, stdio: 'pipe' });
    migrate();
    prisma = require('../dist/prisma/client').prisma;
    await prisma.$executeRawUnsafe(`INSERT INTO "User" ("id", "email", "password") VALUES (100, 'migration@example.test', 'x')`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Drink" ("id", "name", "volumeMl", "alcoholPct", "userId") VALUES (100, 'Before migration', 500, 5, 100), (101, 'Another', 500, 5, 100)`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Entry" ("id", "date", "quantity", "drinkId", "userId") VALUES (100, '2026-01-02T12:30:00.000Z', 1, 100, 100)`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Drink" ("id", "name", "volumeMl", "alcoholPct", "userId") VALUES (110, 'Deleted', 500, 5, 100)`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Entry" ("id", "date", "quantity", "drinkId", "userId") VALUES (110, '2026-01-02T12:30:00.000Z', 1, 110, 100)`);
    await prisma.$executeRawUnsafe(`DELETE FROM "Entry" WHERE "id" = 110`);
    await prisma.$executeRawUnsafe(`DELETE FROM "Drink" WHERE "id" = 110`);
    await prisma.$disconnect();
    for (const name of newMigrations) {
      fs.cpSync(path.join(originalMigrations, name), path.join(stagedMigrations, name), { recursive: true });
      migrate();
    }
    const migratedDrinks = await prisma.drink.findMany({ where: { userId: 100 }, orderBy: { id: 'asc' } });
    const migratedEntry = await prisma.entry.findUnique({ where: { id: 100 } });
    assert.match(migratedDrinks[0].exportId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(migratedDrinks[0].exportId, migratedDrinks[1].exportId);
    assert.match(migratedEntry.exportId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(migratedEntry.drinkId, migratedDrinks[0].id);
    const sequences = await prisma.$queryRawUnsafe(`SELECT name, seq FROM sqlite_sequence WHERE name IN ('Drink', 'Entry') ORDER BY name`);
    assert.deepEqual(sequences.map(({ name, seq }) => [name, Number(seq)]), [['Drink', 110], ['Entry', 110]]);
    await prisma.$executeRawUnsafe(`INSERT INTO "Drink" ("id", "name", "volumeMl", "alcoholPct", "userId") VALUES (102, 'Old client', 500, 5, 100)`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Entry" ("id", "date", "quantity", "drinkId", "userId") VALUES (102, '2026-01-02T12:30:00.000Z', 1, 102, 100)`);
    assert.match((await prisma.drink.findUnique({ where: { id: 102 } })).exportId, /^[0-9a-f-]{36}$/);
    assert.match((await prisma.entry.findUnique({ where: { id: 102 } })).exportId, /^[0-9a-f-]{36}$/);
    await assert.rejects(prisma.drink.create({ data: { userId: 100, exportId: migratedDrinks[0].exportId, name: 'duplicate', volumeMl: 1, alcoholPct: 0 } }));
    await assert.rejects(prisma.drink.create({ data: { userId: 100, exportId: '', name: 'empty', volumeMl: 1, alcoholPct: 0 } }));
    await prisma.user.delete({ where: { id: 100 } });

    const { parseSpreadsheet, createSpreadsheet, MAX_ROWS } = require('../dist/dataTransfer/spreadsheet');
    const app = require('../dist/index').default;
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const first = await prisma.user.create({ data: { email: 'first@example.test', password: 'x', role: 'admin' } });
    const second = await prisma.user.create({ data: { email: 'second@example.test', password: 'x' } });
    const token = (user) => jwt.sign({ userId: user.id }, process.env.JWT_SECRET);
    async function request(route, user, body, previewToken) {
      return fetch(`${base}${route}`, { method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${token(user)}`, ...(body !== undefined ? { 'Content-Type': 'application/xml' } : {}),
          ...(previewToken ? { 'X-Import-Preview': previewToken } : {}) },
        ...(body !== undefined ? { body } : {}) });
    }
    const preview = async (user, xml) => {
      const response = await request('/data/import/preview', user, xml);
      assert.equal(response.status, 200);
      return response.json();
    };

    const drink = await prisma.drink.create({ data: { userId: first.id, name: '=Žluťoučký & <+>\r\n', volumeMl: 500, alcoholPct: 5 } });
    const drink2 = await prisma.drink.create({ data: { userId: first.id, name: 'No entries', volumeMl: 50, alcoholPct: 40 } });
    const date = new Date('2026-01-02T12:30:00.000Z');
    const entry1 = await prisma.entry.create({ data: { userId: first.id, drinkId: drink.id, date, quantity: 1 } });
    await prisma.entry.create({ data: { userId: first.id, drinkId: drink.id, date, quantity: 1 } });
    const exportResponse = await request('/api/data/export', first);
    assert.equal(exportResponse.status, 200);
    assert.match(exportResponse.headers.get('content-type'), /application\/xml/);
    assert.equal(exportResponse.headers.get('cache-control'), 'no-store');
    const xml = Buffer.from(await exportResponse.arrayBuffer());
    const data = parseSpreadsheet(xml);
    const misplacedRow = xml.toString().match(/<Row>.*?<\/Row>/)[0];
    assert.throws(() => parseSpreadsheet(Buffer.from(xml.toString().replace(
      '</Table></Worksheet>', `</Table>${misplacedRow}</Worksheet>`,
    ))), /Row outside a worksheet table/);
    assert.equal(data.drinks[0].name, drink.name);
    assert.equal(data.entries[0].date, date.toISOString());
    assert.equal(data.drinks.length, 2);
    assert.equal(data.entries.length, 2);
    assert.equal((await request('/data/export', second)).status, 200);
    const p = await preview(second, xml);
    assert.deepEqual(p.preview, { drinks: { create: 2, skip: 0 }, entries: { create: 2, skip: 0 }, conflicts: 0 });
    for (const previewToken of [p.token, jwt.sign({ userId: second.id, purpose: 'data-import-preview' }, process.env.JWT_SECRET)]) {
      const response = await fetch(`${base}/auth/me`, { headers: { Authorization: `Bearer ${previewToken}` } });
      assert.equal(response.status, 401);
    }
    const adminPreview = await preview(first, xml);
    assert.equal((await fetch(`${base}/auth/admin/users`, { headers: { Authorization: `Bearer ${adminPreview.token}` } })).status, 401);
    assert.equal((await fetch(`${base}/auth/me`, { headers: { Authorization: `Bearer ${token(first)}` } })).status, 200);
    assert.equal((await request('/data/import', second, xml, token(second))).status, 400);
    assert.equal((await request('/data/import', first, xml, p.token)).status, 400);
    assert.equal((await request('/data/import', second, Buffer.concat([xml, Buffer.from(' ')]), p.token)).status, 400);
    const imported = await request('/data/import', second, xml, p.token);
    assert.equal(imported.status, 200);
    const next = await preview(second, xml);
    assert.deepEqual(next.preview, { drinks: { create: 0, skip: 2 }, entries: { create: 0, skip: 2 }, conflicts: 0 });
    assert.equal((await request('/data/import', second, xml, next.token)).status, 200);
    assert.equal(await prisma.entry.count({ where: { userId: second.id } }), 2);
    const exportedAgain = Buffer.from(await (await request('/data/export', second)).arrayBuffer());
    assert.deepEqual((await preview(second, exportedAgain)).preview, next.preview);

    await prisma.drink.update({ where: { id: drink.id }, data: { name: 'Changed' } });
    const changed = await preview(first, xml);
    assert.equal(changed.preview.conflicts, 1);
    await prisma.entry.delete({ where: { id: entry1.id } });
    const stale = await request('/data/import', first, xml, changed.token);
    assert.equal(stale.status, 409);
    const renewed = await stale.json();
    assert.equal(renewed.changed, true);
    assert.equal(renewed.preview.entries.create, 1);
    assert.equal((await request('/data/import', first, xml, renewed.token)).status, 200);
    assert.equal((await prisma.drink.findUnique({ where: { id: drink.id } })).name, 'Changed');

    const empty = createSpreadsheet({ drinks: [], entries: [] });
    assert.deepEqual(parseSpreadsheet(empty), { drinks: [], entries: [] });
    const legacyUser = await prisma.user.create({ data: { email: 'legacy@example.test', password: 'x' } });
    const targetUser = await prisma.user.create({ data: { email: 'target@example.test', password: 'x' } });
    const legacyDrink = await prisma.drink.create({ data: { userId: legacyUser.id, name: 'Legacy', volumeMl: 500, alcoholPct: 5 } });
    await prisma.entry.create({ data: { userId: legacyUser.id, drinkId: legacyDrink.id, date, quantity: 0 } });
    const legacyResponse = await request('/data/export', legacyUser);
    assert.equal(legacyResponse.status, 200);
    const legacyXml = Buffer.from(await legacyResponse.arrayBuffer());
    assert.equal(parseSpreadsheet(legacyXml).entries[0].quantity, 0);
    const legacyPreview = await preview(targetUser, legacyXml);
    assert.equal((await request('/data/import', targetUser, legacyXml, legacyPreview.token)).status, 200);
    assert.equal((await prisma.entry.findFirst({ where: { userId: targetUser.id } })).quantity, 0);
    const again = Buffer.from(await (await request('/data/export', targetUser)).arrayBuffer());
    assert.equal((await preview(targetUser, again)).preview.entries.skip, 1);
    const jsonRequest = (method, route, body) => fetch(`${base}${route}`, {
      method, headers: { Authorization: `Bearer ${token(legacyUser)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const legacyEntry = await prisma.entry.findFirst({ where: { userId: legacyUser.id } });
    for (const value of [0, 0.5, 1.5, -1, '1.5', '1.00000000000000001', '2junk']) {
      assert.equal((await jsonRequest('POST', '/entries', { date: date.toISOString(), drinkId: legacyDrink.id, quantity: value })).status, 400);
      assert.equal((await jsonRequest('PUT', `/entries/${legacyEntry.id}`, { quantity: value })).status, 400);
    }
    assert.equal((await jsonRequest('PUT', `/entries/${legacyEntry.id}`, { date: date.toISOString() })).status, 200);
    assert.equal((await prisma.entry.findUnique({ where: { id: legacyEntry.id } })).quantity, 0);
    assert.equal((await jsonRequest('POST', '/entries', { date: date.toISOString(), drinkId: legacyDrink.id, quantity: '2' })).status, 201);
    assert.equal((await jsonRequest('PUT', `/entries/${legacyEntry.id}`, { quantity: 2 })).status, 200);
    assert.equal((await prisma.entry.findUnique({ where: { id: legacyEntry.id } })).quantity, 2);
    const unusualDrink = await prisma.drink.create({ data: {
      userId: legacyUser.id, name: '', volumeMl: -5, alcoholPct: 101,
    } });
    await prisma.entry.create({ data: { userId: legacyUser.id, drinkId: unusualDrink.id, date, quantity: -2 } });
    const unusualEntry = await prisma.entry.findFirst({ where: { userId: legacyUser.id, drinkId: unusualDrink.id } });
    assert.equal((await jsonRequest('PUT', `/entries/${unusualEntry.id}`, { date: date.toISOString() })).status, 200);
    assert.equal((await prisma.entry.findUnique({ where: { id: unusualEntry.id } })).quantity, -2);
    const unusualResponse = await request('/data/export', legacyUser);
    assert.equal(unusualResponse.status, 200);
    const unusualXml = Buffer.from(await unusualResponse.arrayBuffer());
    const unusualData = parseSpreadsheet(unusualXml);
    const emptyNameCell = '<Cell><Data ss:Type="String"></Data></Cell><Cell><Data ss:Type="Number">-5</Data></Cell>';
    assert.ok(unusualXml.toString().includes(emptyNameCell));
    for (const replacement of [
      '<Cell/><Cell><Data ss:Type="Number">-5</Data></Cell>',
      '<Cell ss:Index="3"><Data ss:Type="Number">-5</Data></Cell>',
    ]) {
      const emptyNameXml = unusualXml.toString().replace(emptyNameCell, replacement);
      assert.equal(parseSpreadsheet(Buffer.from(emptyNameXml)).drinks.find((item) => item.exportId === unusualDrink.exportId).name, '');
      assert.equal((await request('/data/import/preview', targetUser, emptyNameXml)).status, 200);
    }
    assert.deepEqual(
      unusualData.drinks.filter((item) => item.exportId === unusualDrink.exportId).map(({ name, volumeMl, alcoholPct }) => ({ name, volumeMl, alcoholPct })),
      [{ name: '', volumeMl: -5, alcoholPct: 101 }],
    );
    assert.equal(unusualData.entries.find((item) => item.drinkExportId === unusualDrink.exportId).quantity, -2);
    const unusualPreview = await preview(targetUser, unusualXml);
    assert.equal((await request('/data/import', targetUser, unusualXml, unusualPreview.token)).status, 200);
    const restoredDrink = await prisma.drink.findFirst({ where: { userId: targetUser.id, exportId: unusualDrink.exportId } });
    assert.equal(restoredDrink.alcoholPct, 101);
    assert.equal((await prisma.entry.findFirst({ where: { userId: targetUser.id, drinkId: restoredDrink.id } })).quantity, -2);
    for (const bad of [{ name: '', volumeMl: 1, alcoholPct: 5 }, { name: 'Bad', volumeMl: -1, alcoholPct: 5 },
      { name: 'Bad', volumeMl: 1, alcoholPct: 101 }, { name: 'Bad', volumeMl: '1junk', alcoholPct: 5 },
      { name: 'Bad', volumeMl: '1.00000000000000001', alcoholPct: 5 },
      { name: 'Bad', volumeMl: 1, alcoholPct: '100.000000000000001' },
      { name: 'Bad', volumeMl: 1, alcoholPct: '-1e-9999' }]) {
      assert.equal((await jsonRequest('POST', '/drinks', bad)).status, 400);
      assert.equal((await jsonRequest('PUT', `/drinks/${legacyDrink.id}`, bad)).status, 400);
    }
    assert.equal((await jsonRequest('POST', '/drinks', { name: 'Valid', volumeMl: '500', alcoholPct: '4.5' })).status, 201);
    assert.equal((await jsonRequest('PUT', `/drinks/${legacyDrink.id}`, { volumeMl: '5e2', alcoholPct: '0.10' })).status, 200);
    const controlName = 'Legacy\u0001 and literal \\u0001 and C:\\test';
    const controlResponse = await jsonRequest('POST', '/drinks', { name: controlName, volumeMl: 500, alcoholPct: 5 });
    assert.equal(controlResponse.status, 201);
    const controlDrink = await controlResponse.json();
    const encodedExport = Buffer.from(await (await request('/data/export', legacyUser)).arrayBuffer());
    assert.match(encodedExport.toString(), /escaped-utf16-v1/);
    assert.equal(parseSpreadsheet(encodedExport).drinks.find((item) => item.exportId === controlDrink.exportId).name, controlName);
    assert.throws(() => parseSpreadsheet(Buffer.from(encodedExport.toString().replace('Legacy\\u0001', 'Legacy\\q'))), /invalid name encoding/);
    const encodedPreview = await preview(targetUser, encodedExport);
    assert.equal((await request('/data/import', targetUser, encodedExport, encodedPreview.token)).status, 200);
    assert.equal((await prisma.drink.findFirst({ where: { userId: targetUser.id, exportId: controlDrink.exportId } })).name, controlName);
    const extremeDrink = await prisma.drink.create({ data: { userId: legacyUser.id, name: 'Extreme', volumeMl: 500, alcoholPct: 1e308 } });
    await prisma.entry.create({ data: { userId: legacyUser.id, drinkId: extremeDrink.id, date, quantity: 1 } });
    const extremeExport = Buffer.from(await (await request('/data/export', legacyUser)).arrayBuffer());
    assert.equal(parseSpreadsheet(extremeExport).drinks.find((item) => item.exportId === extremeDrink.exportId).alcoholPct, 1e308);
    const extremePreview = await preview(targetUser, extremeExport);
    assert.equal((await request('/data/import', targetUser, extremeExport, extremePreview.token)).status, 200);
    const extremeStats = await request('/stats?from=2026-01-01&to=2026-01-03', targetUser);
    assert.equal(extremeStats.status, 422);
    assert.equal((await extremeStats.json()).error, 'STATS_OUT_OF_RANGE');

    const numeric = createSpreadsheet({
      drinks: [{ ...data.drinks[0], volumeMl: 1, alcoholPct: 100 }],
      entries: [{ ...data.entries[0], quantity: 1 }],
    }).toString();
    for (const [from, to] of [
      ['>1</Data></Cell><Cell><Data ss:Type="Number">100', '>1.00000000000000001</Data></Cell><Cell><Data ss:Type="Number">100'],
      ['>100</Data>', '>100.000000000000001</Data>'],
      ['>100</Data>', '>-1e-9999</Data>'],
      ['>100</Data>', '>1e309</Data>'],
      ['>100</Data>', `>${'1'.repeat(1025)}</Data>`],
      ['>1</Data></Cell><Cell><Data ss:Type="String">', '>1.00000000000000001</Data></Cell><Cell><Data ss:Type="String">'],
    ]) {
      const altered = numeric.replace(from, to);
      assert.notEqual(altered, numeric);
      assert.throws(() => parseSpreadsheet(Buffer.from(altered)), /invalid/);
      assert.equal((await request('/data/import/preview', second, altered)).status, 400);
    }
    const validNumeric = numeric.replace('>100</Data>', '>1e2</Data>')
      .replace('>1</Data></Cell><Cell><Data ss:Type="Number">', '>1.000</Data></Cell><Cell><Data ss:Type="Number">');
    assert.equal(parseSpreadsheet(Buffer.from(validNumeric)).drinks[0].volumeMl, 1);
    const decimalNumeric = validNumeric.replace('>1e2</Data>', '>0.10</Data>');
    assert.equal(parseSpreadsheet(Buffer.from(decimalNumeric)).drinks[0].alcoholPct, 0.1);
    assert.equal(parseSpreadsheet(Buffer.from(decimalNumeric.replace('>0.10</Data>', '>1e-1</Data>'))).drinks[0].alcoholPct, 0.1);
    assert.throws(() => parseSpreadsheet(Buffer.from(numeric.replace('>100</Data>', '>100.000000000000001</Data>'))),
      /Drinks row 2: invalid alcoholPct/);
    const source = xml.toString();
    const indexed = source.replace('<Row>', '<Row ss:Index="1">').replace('<Cell>', '<Cell ss:Index="1">');
    assert.deepEqual(parseSpreadsheet(Buffer.from(indexed)), data);
    const omitted = source.replace('<Cell><Data ss:Type="String">name</Data></Cell>', '<Cell ss:Index="2"/>');
    assert.throws(() => parseSpreadsheet(Buffer.from(omitted)), /invalid headers/);
    const reordered = source.replace(
      '<Cell><Data ss:Type="String">exportId</Data></Cell><Cell><Data ss:Type="String">name</Data></Cell>',
      '<Cell><Data ss:Type="String">name</Data></Cell><Cell><Data ss:Type="String">exportId</Data></Cell>',
    ).replace(
      `<Cell><Data ss:Type="String">${drink.exportId}</Data></Cell><Cell><Data ss:Type="String">=Žluťoučký &amp; &lt;+&gt;&#13;\n</Data></Cell>`,
      `<Cell><Data ss:Type="String">=Žluťoučký &amp; &lt;+&gt;&#13;\n</Data></Cell><Cell><Data ss:Type="String">${drink.exportId}</Data></Cell>`,
    ).replace(
      `<Cell><Data ss:Type="String">${drink2.exportId}</Data></Cell><Cell><Data ss:Type="String">No entries</Data></Cell>`,
      `<Cell><Data ss:Type="String">No entries</Data></Cell><Cell><Data ss:Type="String">${drink2.exportId}</Data></Cell>`,
    );
    assert.deepEqual(parseSpreadsheet(Buffer.from(reordered)), data);
    const invalid = [
      source.replace('version</Data></Cell><Cell><Data ss:Type="String">1', 'version</Data></Cell><Cell><Data ss:Type="String">2'),
      source.replace('<Workbook ', '<!DOCTYPE Workbook [<!ENTITY x "x">]><Workbook '),
      source.replace('<Cell><Data ss:Type="String">=Ž', '<Cell ss:Formula="=1"><Data ss:Type="String">=Ž'),
      source.replace(data.entries[1].exportId, entry1.exportId),
      source.replace(drink.exportId, randomUUID()),
      source.replace('ss:Type="Number">500', 'ss:Type="Number">500x'),
      source.replace('ss:Name="Entries"', 'ss:Name="Other"'),
    ];
    for (const [index, bad] of invalid.entries()) {
      assert.equal((await request('/data/import/preview', second, bad)).status, 400, `invalid case ${index}`);
    }
    assert.equal((await request('/data/import/preview', second, Buffer.alloc(4 * 1024 * 1024 + 1, 32))).status, 413);
    assert.throws(() => createSpreadsheet({ drinks: Array(MAX_ROWS + 1).fill(data.drinks[0]), entries: [] }), /10000/);
    assert.equal(await prisma.entry.count({ where: { userId: second.id } }), 2);

    const rollbackData = { drinks: [{ ...data.drinks[0], exportId: randomUUID() }],
      entries: [{ ...data.entries[0], exportId: randomUUID() }] };
    rollbackData.entries[0].drinkExportId = rollbackData.drinks[0].exportId;
    const rollbackXml = createSpreadsheet(rollbackData);
    const rollbackPreview = await preview(second, rollbackXml);
    await prisma.$executeRawUnsafe('CREATE TRIGGER fail_entry BEFORE INSERT ON "Entry" BEGIN SELECT RAISE(ABORT, \'test failure\'); END');
    assert.equal((await request('/data/import', second, rollbackXml, rollbackPreview.token)).status, 500);
    assert.equal(await prisma.drink.count({ where: { userId: second.id, exportId: rollbackData.drinks[0].exportId } }), 0);
    await prisma.$executeRawUnsafe('DROP TRIGGER fail_entry');

    await prisma.drink.delete({ where: { id: drink2.id } });
    const restore = await preview(first, xml);
    assert.equal(restore.preview.drinks.create, 1);
    assert.equal((await request('/data/import', first, xml, restore.token)).status, 200);

    const simultaneous = { drinks: [{ ...data.drinks[0], exportId: randomUUID() }], entries: [] };
    const concurrentXml = createSpreadsheet(simultaneous);
    const c1 = await preview(second, concurrentXml);
    const c2 = await preview(second, concurrentXml);
    const results = await Promise.all([request('/data/import', second, concurrentXml, c1.token), request('/data/import', second, concurrentXml, c2.token)]);
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal(await prisma.drink.count({ where: { userId: second.id, exportId: simultaneous.drinks[0].exportId } }), 1);

    for (let i = 0; i < 3; i++) {
      const scratch = await prisma.drink.create({ data: { userId: second.id, name: 'Snapshot', volumeMl: 1, alcoholPct: 0 } });
      await prisma.entry.create({ data: { userId: second.id, drinkId: scratch.id, date, quantity: 1 } });
      const [snapshotResponse] = await Promise.all([
        request('/data/export', second),
        prisma.drink.delete({ where: { id: scratch.id } }),
      ]);
      assert.equal(snapshotResponse.status, 200);
      const snapshot = parseSpreadsheet(Buffer.from(await snapshotResponse.arrayBuffer()));
      assert.equal(snapshot.drinks.some((d) => d.exportId === scratch.exportId),
        snapshot.entries.some((e) => e.drinkExportId === scratch.exportId));
    }

    const bulkDrink = { ...data.drinks[0], exportId: randomUUID() };
    const bulk = { drinks: [bulkDrink], entries: Array.from({ length: MAX_ROWS - 1 }, () => ({
      ...data.entries[0], exportId: randomUUID(), drinkExportId: bulkDrink.exportId,
    })) };
    const bulkXml = createSpreadsheet(bulk);
    const bulkPreview = await preview(second, bulkXml);
    assert.equal(bulkPreview.preview.entries.create, MAX_ROWS - 1);
    assert.equal((await request('/data/import', second, bulkXml, bulkPreview.token)).status, 200);
    assert.equal(await prisma.entry.count({ where: { userId: second.id } }), MAX_ROWS + 1);
    assert.equal((await request('/data/export', second)).status, 400);
  } finally {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (prisma) await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
