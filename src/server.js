import { fileURLToPath } from 'node:url';
import express from 'express';
import env from './config/env.js';
import { pool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import embeddings from './providers/embeddings/index.js';
import { startBoss, stopBoss } from './queue/boss.js';
import { serviceAuth } from './middlewares/serviceAuth.js';
import { notFound, errorHandler } from './middlewares/errorHandler.js';
import reviewVerificationRoutes from './features/reviewVerification/routes.js';
import { whatsappRoutes, whatsappJson } from './features/whatsappUpdates/routes.js';
import { llmFor } from './providers/llm/index.js';
import { startReviewVerificationWorker } from './features/reviewVerification/worker.js';

/**
 * deps.whatsappLlm: the LLM adapter that reads WhatsApp updates (tests pass a
 * fake one); main() passes the one WHATSAPP_LLM_PROVIDER selects.
 */
function buildApp(deps = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Screenshots come as base64 JSON: a larger body limit, for authenticated callers only.
  app.use('/v1/whatsapp', serviceAuth, whatsappJson);
  app.use(express.json({ limit: '100kb' }));

  // Open so Docker / PM2 can probe it. Returns no data beyond up/down.
  app.get('/health', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true, db: 'up' });
    } catch {
      res.status(503).json({ ok: false, db: 'down' });
    }
  });

  app.use(serviceAuth);
  app.use(reviewVerificationRoutes);
  if (deps.whatsappLlm)
    app.use(whatsappRoutes({ llm: deps.whatsappLlm, timeoutMs: env.LLM_TIMEOUT_MS }));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

async function main() {
  await migrate();
  if (embeddings.warmup) {
    console.log('[shaheen-ai] loading embeddings model (first run downloads it)');
    await embeddings.warmup();
  }
  await startBoss();
  await startReviewVerificationWorker();

  const whatsappLlm = await llmFor(env.WHATSAPP_LLM_PROVIDER);
  const server = buildApp({ whatsappLlm }).listen(env.PORT, () => {
    console.log(
      `[shaheen-ai] listening on :${env.PORT} (llm=${env.LLM_PROVIDER}, whatsapp=${env.WHATSAPP_LLM_PROVIDER || env.LLM_PROVIDER})`,
    );
  });

  const shutdown = async (signal) => {
    console.log(`[shaheen-ai] ${signal}, shutting down`);
    server.close();
    await stopBoss();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[shaheen-ai] failed to start:', err.message);
    process.exit(1);
  });
}

export { buildApp };
