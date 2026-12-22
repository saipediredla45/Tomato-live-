import 'dotenv/config';
import crypto from 'node:crypto';
import os from 'node:os';
import { isTransientConnectionError } from '../db/index.ts';
import { runDispatchTick } from '../services/dispatch-queue.ts';

const POLL_INTERVAL_MS = Number(process.env['DISPATCH_POLL_INTERVAL_MS']) || 2000;
const OFFER_TTL_SECONDS = Number(process.env['DISPATCH_OFFER_TTL_SECONDS']) || 30;
const SEARCH_RADIUS_KM = Number(process.env['DISPATCH_SEARCH_RADIUS_KM']) || 15;

export function createWorkerId(prefix = 'dispatch-worker'): string {
  const shortHost = os.hostname().replace(/[^a-zA-Z0-9-]/g, '').slice(0, 20) || 'node';
  return `${prefix}-${shortHost}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
}

export function startEmbeddedDispatchWorkerLoop(workerId = createWorkerId('embedded')): () => void {
  let running = false;
  let stopped = false;
  let backoffUntil = 0;
  let consecutiveFailures = 0;

  const tick = async () => {
    if (running || stopped || Date.now() < backoffUntil) return;
    running = true;
    try {
      await runDispatchTick(workerId, {
        offerTtlSeconds: OFFER_TTL_SECONDS,
        searchRadiusKm: SEARCH_RADIUS_KM,
      });
      consecutiveFailures = 0;
    } catch (error) {
      consecutiveFailures += 1;
      const delayMs = Math.min(30_000, POLL_INTERVAL_MS * Math.pow(2, consecutiveFailures));
      backoffUntil = Date.now() + delayMs;
      if (isTransientConnectionError(error)) {
        // Pool automatically opens a fresh connection on the next tick.
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[${workerId}] Dispatch poll warning: ${message}`);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, POLL_INTERVAL_MS);

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

// Run standalone when invoked directly: `npm run worker:dispatch`
const isDirectExecution =
  typeof process.argv[1] === 'string' && process.argv[1].includes('dispatch-worker');

if (isDirectExecution) {
  const workerId = createWorkerId();
  console.log(`[${workerId}] Starting asynchronous dispatch worker (poll=${POLL_INTERVAL_MS}ms, ttl=${OFFER_TTL_SECONDS}s, radius=${SEARCH_RADIUS_KM}km)`);
  const stop = startEmbeddedDispatchWorkerLoop(workerId);

  const shutdown = (signal: string) => {
    console.log(`[${workerId}] Received ${signal}; shutting down dispatch worker gracefully.`);
    stop();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
