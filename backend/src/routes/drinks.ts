import { Router, Request, Response } from 'express';
import { prisma } from '../prisma/client';
import { authenticate } from '../middleware/auth';
import { parseExactDecimal } from '../utils/decimal';
import { z } from 'zod';

const router = Router();
const numeric = z.union([
  z.number(),
  z.string().refine((value) => parseExactDecimal(value) !== null).transform(Number),
]);
const drinkSchema = z.object({
  name: z.string().min(1),
  volumeMl: numeric.pipe(z.number().int().positive().max(2147483647)),
  alcoholPct: numeric.pipe(z.number().finite().min(0).max(100)),
});

// All routes are protected
router.use(authenticate);

// Get all drinks for logged-in user
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const drinks = await prisma.drink.findMany({
      where: { userId: req.userId },
      orderBy: { createdAt: 'desc' },
    });

    res.json(drinks);
  } catch (error) {
    console.error('Get drinks error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Create a new drink
router.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const parsed = drinkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid drink data' });
      return;
    }

    const drink = await prisma.drink.create({
      data: {
        name: parsed.data.name,
        volumeMl: parsed.data.volumeMl,
        alcoholPct: parsed.data.alcoholPct,
        userId: req.userId!,
      },
    });

    res.status(201).json(drink);
  } catch (error) {
    console.error('Create drink error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Update a drink
router.put('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const parsed = drinkSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid drink data' });
      return;
    }

    // Check if drink belongs to user
    const existingDrink = await prisma.drink.findFirst({
      where: {
        id: parseInt(id as string),
        userId: req.userId,
      },
    });

    if (!existingDrink) {
      res.status(404).json({ error: 'Drink not found' });
      return;
    }

    const drink = await prisma.drink.update({
      where: { id: parseInt(id as string) },
      data: parsed.data,
    });

    res.json(drink);
  } catch (error) {
    console.error('Update drink error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete a drink
router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    // Check if drink belongs to user
    const existingDrink = await prisma.drink.findFirst({
      where: {
        id: parseInt(id as string),
        userId: req.userId,
      },
    });

    if (!existingDrink) {
      res.status(404).json({ error: 'Drink not found' });
      return;
    }

    await prisma.drink.delete({
      where: { id: parseInt(id as string) },
    });

    res.status(204).send();
  } catch (error) {
    console.error('Delete drink error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
