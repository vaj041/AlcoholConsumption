import { Router, Request, Response } from 'express';
import { prisma } from '../prisma/client';
import { authenticate } from '../middleware/auth';

const router = Router();

// All routes are protected
router.use(authenticate);

// Calculate pure alcohol in grams: volumeMl * (alcoholPct / 100) * 0.789
const calculatePureAlcohol = (volumeMl: number, alcoholPct: number): number => {
  return volumeMl * (alcoholPct / 100) * 0.789;
};
class StatsOutOfRange extends Error {}
const roundStatistic = (value: number): number => {
  const rounded = Math.round(value * 100) / 100;
  if (!Number.isFinite(rounded)) throw new StatsOutOfRange();
  return rounded;
};

// Get statistics for a date range
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const { from, to } = req.query;

    if (!from || !to) {
      res.status(400).json({ error: 'from and to date parameters are required' });
      return;
    }

    const entries = await prisma.entry.findMany({
      where: {
        userId: req.userId,
        date: {
          gte: new Date(from as string),
          lte: new Date(to as string),
        },
      },
      include: {
        drink: true,
      },
      orderBy: { date: 'asc' },
    });

    // Calculate statistics
    let totalPureAlcoholGrams = 0;
    let totalPureAlcoholMl = 0;
    let totalDrinks = 0;
    const dailyStats: Record<string, { date: string; grams: number; ml: number; entries: number }> = {};

    entries.forEach((entry) => {
      const pureAlcoholGrams = calculatePureAlcohol(entry.drink.volumeMl, entry.drink.alcoholPct) * entry.quantity;
      const pureAlcoholMl = (entry.drink.volumeMl * (entry.drink.alcoholPct / 100)) * entry.quantity;

      totalPureAlcoholGrams += pureAlcoholGrams;
      totalPureAlcoholMl += pureAlcoholMl;
      totalDrinks += entry.quantity;

      const dateKey = entry.date.toISOString().split('T')[0];
      if (!dailyStats[dateKey]) {
        dailyStats[dateKey] = { date: dateKey, grams: 0, ml: 0, entries: 0 };
      }
      dailyStats[dateKey].grams += pureAlcoholGrams;
      dailyStats[dateKey].ml += pureAlcoholMl;
      dailyStats[dateKey].entries += entry.quantity;
    });

    res.json({
      period: {
        from: from as string,
        to: to as string,
      },
      total: {
        pureAlcoholGrams: roundStatistic(totalPureAlcoholGrams),
        pureAlcoholMl: roundStatistic(totalPureAlcoholMl),
        entries: entries.length,
        drinksConsumed: totalDrinks,
      },
      daily: Object.values(dailyStats).map((day) => ({
        ...day,
        grams: roundStatistic(day.grams),
        ml: roundStatistic(day.ml),
      })),
    });
  } catch (error) {
    if (error instanceof StatsOutOfRange) {
      res.status(422).json({ error: 'STATS_OUT_OF_RANGE' });
      return;
    }
    console.error('Get stats error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
