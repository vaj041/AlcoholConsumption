import express, { Request, Response } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { prisma } from './prisma/client';

// Import routes
import authRoutes from './routes/auth';
import drinksRoutes from './routes/drinks';
import entriesRoutes from './routes/entries';
import statsRoutes from './routes/stats';
import translationsRoutes from './routes/translations';
import dataTransferRoutes from './routes/dataTransfer';

// Load environment variables
dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3001);

if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// Middleware
app.use(cors());
app.use(express.json({ limit: '10kb' }));

// Health check endpoint
app.get('/health', (req: Request, res: Response) => {
  res.json({ status: 'ok', message: 'Alcohol Tracker API is running' });
});

app.get('/api/health', (req: Request, res: Response) => {
  res.json({ status: 'ok', message: 'Alcohol Tracker API is running' });
});

// Routes
app.use('/auth', authRoutes);
app.use('/drinks', drinksRoutes);
app.use('/entries', entriesRoutes);
app.use('/stats', statsRoutes);
app.use('/translations', translationsRoutes);
app.use('/data', dataTransferRoutes);

// Keep the /api-prefixed routes available when Vercel forwards the original path.
app.use('/api/auth', authRoutes);
app.use('/api/drinks', drinksRoutes);
app.use('/api/entries', entriesRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/translations', translationsRoutes);
app.use('/api/data', dataTransferRoutes);

// Vercel consumes the exported app as a serverless handler. Local development
// keeps the port listener so `npm run dev` behaves as before.
if (process.env.NODE_ENV !== 'production') {
  if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) throw new Error('Invalid PORT');
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
  });
}

export default app;

// Graceful shutdown
process.on('SIGINT', async () => {
  await prisma.$disconnect();
  process.exit(0);
});
