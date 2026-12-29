import Fastify from 'fastify';
import { Queue } from 'bullmq';
import { CONFIG } from './config';
import type { JobRequest, FetchJobData } from './types';
import { ActionValidator } from './services/action-validator.service';
import { advertErrors } from './services/advert-validator';
import { collectionErrors, nextPagesErrors } from './services/collection-validator';
import { submitPage } from './services/page-submission';
import { permissionRefusal, requestedUrls } from './permissions/permission-records';

const MAX_QUEUE_EVENTS = 10;

const fastify = Fastify({
  logger: {
    level: CONFIG.nodeEnv === 'development' ? 'debug' : 'info',
  },
});

const fetchQueue = new Queue<FetchJobData>(CONFIG.queue.name, {
  connection: {
    host: CONFIG.redis.host,
    port: CONFIG.redis.port,
  },
  streams: { events: { maxLen: MAX_QUEUE_EVENTS } },
});

fastify.get('/health', async () => {
  return { status: 'ok', timestamp: new Date().toISOString() };
});

fastify.post<{ Body: JobRequest }>('/fetch', async (request, reply) => {
  const { url, actions, options, collection, nextPages, advert } = request.body;

  if (!url) {
    return reply.code(400).send({ error: 'URL is required' });
  }

  try {
    new URL(url);
  } catch {
    return reply.code(400).send({ error: 'Invalid URL format' });
  }

  if (actions && actions.length > 0) {
    const validation = ActionValidator.validate(actions);
    if (!validation.valid) {
      return reply.code(400).send({
        error: 'Invalid actions',
        details: validation.errors,
      });
    }
  }

  const invalidCollection = collection === undefined ? [] : collectionErrors(collection, url);
  if (invalidCollection.length > 0) {
    return reply.code(400).send({ error: 'Invalid collection', details: invalidCollection });
  }

  const invalidNextPages = nextPagesErrors(nextPages, collection);
  if (invalidNextPages.length > 0) {
    return reply.code(400).send({ error: 'Invalid nextPages', details: invalidNextPages });
  }

  const invalidAdvert = advertErrors(advert, collection, nextPages);
  if (invalidAdvert.length > 0) {
    return reply.code(400).send({ error: 'Invalid advert', details: invalidAdvert });
  }

  const refusal = permissionRefusal(CONFIG.permissionRecordsPath, requestedUrls(url, actions));
  if (refusal) {
    return reply.code(403).send({ error: refusal });
  }

  const queuedNextPages = nextPages && nextPages.length > 0 ? nextPages : undefined;
  const { jobId, status } = await submitPage(fetchQueue, await fetchQueue.client, {
    url,
    actions,
    options,
    collection,
    ...(queuedNextPages ? { nextPages: queuedNextPages } : {}),
    ...(advert ? { advert } : {}),
  });

  return {
    jobId,
    status,
    url,
    actionsCount: actions?.length || 0,
  };
});

fastify.get<{ Params: { jobId: string } }>('/job/:jobId', async (request, reply) => {
  const { jobId } = request.params;

  const job = await fetchQueue.getJob(jobId);

  if (!job) {
    return reply.code(404).send({ error: 'Job not found' });
  }

  const state = await job.getState();
  const progress = job.progress;

  return {
    jobId: job.id,
    state,
    progress,
    data: job.data,
    returnvalue: job.returnvalue,
    failedReason: job.failedReason,
  };
});

fastify.get('/queue/stats', async () => {
  const [waiting, active, completed, failed] = await Promise.all([
    fetchQueue.getWaitingCount(),
    fetchQueue.getActiveCount(),
    fetchQueue.getCompletedCount(),
    fetchQueue.getFailedCount(),
  ]);

  return {
    waiting,
    active,
    completed,
    failed,
  };
});

const start = async () => {
  try {
    await fastify.listen({ port: CONFIG.port, host: '0.0.0.0' });
    console.log(`Server listening on port ${CONFIG.port}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

start();
