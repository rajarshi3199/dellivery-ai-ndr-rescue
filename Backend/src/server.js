import app from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { defaultReminderWorker } from './services/reminderWorker.js';

async function startServer() {
  const dbConnected = await connectDatabase();

  if (dbConnected && env.ENABLE_REMINDER_WORKER) {
    defaultReminderWorker.start();
  }

  const server = app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        env: env.NODE_ENV,
        evalEnabled: env.ENABLE_EVAL_ENDPOINTS,
        reminderWorkerEnabled: dbConnected && env.ENABLE_REMINDER_WORKER,
      },
      'Dellivery AI NDR Rescue Backend listening'
    );
  });

  const shutdown = async (signal) => {
    logger.info({ signal }, 'Shutting down server gracefully');
    defaultReminderWorker.stop();
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((error) => {
  logger.fatal({ err: error }, 'Fatal startup error');
  process.exit(1);
});
