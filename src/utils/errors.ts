import { captureException, shutdownAnalytics } from './analytics.js';
import { closeCache } from './cache.js';
import { logger } from './logger.js';
import { errorCategory } from './safe-error.js';

export const registerGlobalErrorHandlers = () => {
  const handleShutdown = async (signal: string) => {
    logger.info(`Received ${signal}, shutting down gracefully`);
    closeCache();

    try {
      await shutdownAnalytics();
    } finally {
      // eslint-disable-next-line n/no-process-exit, unicorn/no-process-exit -- Must exit to stop infinite scraper loops and pending timers
      process.exit(0);
    }
  };

  process.on('SIGTERM', () => {
    void handleShutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void handleShutdown('SIGINT');
  });

  process.on('unhandledRejection', (reason) => {
    captureException(reason, {
      phase: 'unhandled_rejection',
      reason: 'unexpected_error',
    });
    logger.error(`Unhandled Promise Rejection (${errorCategory(reason)})`);
  });

  process.on('uncaughtException', async (err) => {
    captureException(err, {
      phase: 'uncaught_exception',
      reason: 'unexpected_error',
    });
    logger.error(`Uncaught Exception (${errorCategory(err)})`);

    closeCache();

    try {
      await shutdownAnalytics();
    } finally {
      // eslint-disable-next-line n/no-process-exit -- Must exit on uncaught exception to prevent undefined state
      process.exit(1);
    }
  });
};
