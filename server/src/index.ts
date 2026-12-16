// #secure
import { createApp } from './app.js';
import { config } from './config/env.js';
import { errorKind, logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { InProcessJobQueue } from './queue/jobQueue.js';
import { WorkerPool } from './queue/workerPool.js';
import { storage } from './services/storage.service.js';
import { ImageValidator, failStaleProcessing } from './services/validator.service.js';

/** Grace period after which a PROCESSING row is considered orphaned (≫ two worker tasks). */
const STALE_PROCESSING_MS = 10 * 60_000;

async function main(): Promise<void> {
  await prisma.$connect();

  const pool = new WorkerPool(config.WORKER_CONCURRENCY);
  pool.start();
  const validator = new ImageValidator(pool, storage);
  const queue = new InProcessJobQueue(config.WORKER_CONCURRENCY, config.QUEUE_MAX_PENDING_BYTES, (job) => validator.process(job));

  const sweep = async () => {
    try {
      const failed = await failStaleProcessing(STALE_PROCESSING_MS);
      if (failed > 0) logger.warn({ event: 'images.stale_failed', count: failed }, 'marked stale PROCESSING rows as FAILED');
    } catch (err) {
      logger.error({ event: 'images.stale_sweep_error', kind: errorKind(err) }, 'stale sweep failed');
    }
  };
  await sweep();
  const sweeper = setInterval(() => void sweep(), 60_000);
  sweeper.unref();

  const app = createApp({ queue, storage });
  const server = app.listen(config.PORT, () => {
    logger.info({ event: 'server.listening', port: config.PORT }, 'API listening');
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ event: 'server.shutdown', signal }, 'shutting down');
    clearInterval(sweeper);
    server.close();
    // Let in-flight jobs finish (bounded), then stop workers and the DB pool.
    await Promise.race([queue.drain(), new Promise((resolve) => setTimeout(resolve, 30_000))]);
    await pool.stop();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ event: 'server.start_failed', kind: errorKind(err) }, 'failed to start');
  process.exit(1);
});
// #secure
