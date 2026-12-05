import { createHash, createHmac } from 'crypto';
import express, { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { Prisma } from '@prisma/client';
import { authenticate } from '../middleware/auth';
import { prisma } from '../prisma/client';
import { createSpreadsheet, MAX_BYTES, parseSpreadsheet, TransferData, TransferError } from '../dataTransfer/spreadsheet';

const router = express.Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.use(authenticate);
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const previewSecret = () => createHmac('sha256', process.env.JWT_SECRET || 'your-secret-key')
  .update('data-import-preview-v1').digest();
type Preview = {
  drinks: { create: number; skip: number };
  entries: { create: number; skip: number };
  conflicts: number;
};

async function evaluate(tx: Prisma.TransactionClient, userId: number, data: TransferData) {
  const [storedDrinks, storedEntries] = await Promise.all([
    tx.drink.findMany({ where: { userId } }),
    tx.entry.findMany({ where: { userId }, include: { drink: { select: { exportId: true } } } }),
  ]);
  const drinks = new Map(storedDrinks.map((d) => [d.exportId.toLowerCase(), d]));
  const entries = new Map(storedEntries.map((e) => [e.exportId.toLowerCase(), e]));
  const preview: Preview = { drinks: { create: 0, skip: 0 }, entries: { create: 0, skip: 0 }, conflicts: 0 };
  const state: unknown[] = [];
  for (const drink of data.drinks) {
    const existing = drinks.get(drink.exportId);
    if (!existing) { preview.drinks.create++; state.push(null); continue; }
    preview.drinks.skip++;
    const fields = [existing.name, existing.volumeMl, existing.alcoholPct, existing.createdAt.toISOString()];
    if (JSON.stringify(fields) !== JSON.stringify([drink.name, drink.volumeMl, drink.alcoholPct, drink.createdAt])) preview.conflicts++;
    state.push(fields);
  }
  for (const entry of data.entries) {
    const existing = entries.get(entry.exportId);
    if (!existing) { preview.entries.create++; state.push(null); continue; }
    preview.entries.skip++;
    const fields = [existing.drink.exportId.toLowerCase(), existing.date.toISOString(), existing.quantity, existing.createdAt.toISOString()];
    if (JSON.stringify(fields) !== JSON.stringify([entry.drinkExportId, entry.date, entry.quantity, entry.createdAt])) preview.conflicts++;
    state.push(fields);
  }
  return { preview, drinks, entries, stateHash: digest(JSON.stringify(state)) };
}
function sign(userId: number, fileHash: string, stateHash: string) {
  return jwt.sign({ purpose: 'data-import-preview', userId, fileHash, stateHash }, previewSecret(), { expiresIn: '10m' });
}
function responseError(res: Response, error: unknown) {
  if (error instanceof TransferError) { res.status(400).json({ error: error.message }); return; }
  if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034', 'P2028', 'P1008'].includes(error.code)) {
    res.status(409).json({ error: 'Import was interrupted by a concurrent change; preview and retry.' });
    return;
  }
  console.error('Data transfer failed');
  res.status(500).json({ error: 'Data transfer failed' });
}

router.get('/export', async (req, res) => {
  try {
    const data = await prisma.$transaction(async (tx) => {
      const drinks = await tx.drink.findMany({ where: { userId: req.userId! }, orderBy: { id: 'asc' } });
      const entries = await tx.entry.findMany({ where: { userId: req.userId! }, include: { drink: { select: { exportId: true } } }, orderBy: { id: 'asc' } });
      return {
        drinks: drinks.map((d) => ({ exportId: d.exportId, name: d.name, volumeMl: d.volumeMl, alcoholPct: d.alcoholPct, createdAt: d.createdAt.toISOString() })),
        entries: entries.map((e) => ({ exportId: e.exportId, drinkExportId: e.drink.exportId, date: e.date.toISOString(), quantity: e.quantity, createdAt: e.createdAt.toISOString() })),
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    const file = createSpreadsheet(data);
    parseSpreadsheet(file);
    res.set({ 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': `attachment; filename="alcohol-consumption-${new Date().toISOString().slice(0, 10)}.xml"`, 'Cache-Control': 'no-store' }).send(file);
  } catch (error) { responseError(res, error); }
});

const rawXml = express.raw({ type: 'application/xml', limit: MAX_BYTES });
function parseBody(req: Request): TransferData {
  if (!Buffer.isBuffer(req.body)) throw new TransferError('Expected an XML file');
  return parseSpreadsheet(req.body);
}
router.post('/import/preview', rawXml, async (req, res) => {
  try {
    const data = parseBody(req);
    const result = await prisma.$transaction((tx) => evaluate(tx, req.userId!, data),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.set('Cache-Control', 'no-store').json({
      preview: result.preview, token: sign(req.userId!, digest(req.body), result.stateHash),
    });
  } catch (error) { responseError(res, error); }
});

router.post('/import', rawXml, async (req, res) => {
  try {
    const data = parseBody(req);
    let payload: jwt.JwtPayload | string;
    try { payload = jwt.verify(req.get('X-Import-Preview') || '', previewSecret()); }
    catch { res.status(400).json({ error: 'Preview token is invalid or expired' }); return; }
    if (typeof payload === 'string' || payload.purpose !== 'data-import-preview' ||
        payload.userId !== req.userId || payload.fileHash !== digest(req.body) || typeof payload.stateHash !== 'string') {
      res.status(400).json({ error: 'Preview does not match this file or user' }); return;
    }
    const result = await prisma.$transaction(async (tx) => {
      const current = await evaluate(tx, req.userId!, data);
      if (current.stateHash !== payload.stateHash) {
        return { changed: true, preview: current.preview, token: sign(req.userId!, digest(req.body), current.stateHash) };
      }
      const newDrinks = data.drinks.filter((drink) => !current.drinks.has(drink.exportId));
      if (newDrinks.length) {
        await tx.drink.createMany({ data: newDrinks.map((drink) => ({ ...drink, createdAt: new Date(drink.createdAt), userId: req.userId! })) });
        const allDrinks = await tx.drink.findMany({ where: { userId: req.userId! } });
        for (const drink of allDrinks) current.drinks.set(drink.exportId.toLowerCase(), drink);
      }
      const newEntries = data.entries.filter((entry) => !current.entries.has(entry.exportId));
      if (newEntries.length) {
        await tx.entry.createMany({ data: newEntries.map((entry) => ({
            exportId: entry.exportId, date: new Date(entry.date), quantity: entry.quantity,
            createdAt: new Date(entry.createdAt), userId: req.userId!, drinkId: current.drinks.get(entry.drinkExportId)!.id,
        })) });
      }
      return { changed: false, preview: current.preview };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60000 });
    res.set('Cache-Control', 'no-store').status(result.changed ? 409 : 200).json(result);
  } catch (error) { responseError(res, error); }
});

router.use((err: Error & { type?: string }, _req: Request, res: Response, _next: express.NextFunction) => {
  if (err.type === 'entity.too.large') { res.status(413).json({ error: 'File exceeds the 4 MB limit' }); return; }
  res.status(400).json({ error: 'Invalid upload' });
});

export default router;
