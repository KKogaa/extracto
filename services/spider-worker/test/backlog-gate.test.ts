import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { BacklogGate } from '../src/services/backlog-gate';

const LIMITS = { maxCompletedJobs: 20, checkIntervalMs: 5_000 };

class FakeWorker {
  private running = false;
  private paused = false;

  isRunning = () => this.running;
  isPaused = () => this.paused;
  takesJobs = () => this.running && !this.paused;

  async pause(doNotWaitActive?: boolean): Promise<void> {
    assert.equal(doNotWaitActive, true, 'waiting for the running jobs would hold the check');
    this.paused = true;
  }

  resume(): void {
    if (this.running) return;
    this.paused = false;
    this.running = true;
  }

  finishRunningJobs(): void {
    this.running = false;
  }
}

function setUp(t: TestContext, completedJobs: number) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(console, 'log', () => {});
  const warnings = t.mock.method(console, 'warn', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  const worker = new FakeWorker();
  const queue = { completedJobs, getCompletedCount: async () => queue.completedJobs };
  const gate = new BacklogGate(worker, queue, LIMITS);
  t.after(() => gate.stop());
  const nextCheck = async () => {
    t.mock.timers.tick(LIMITS.checkIntervalMs);
    await settle();
  };
  return { worker, queue, gate, warnings, errors, nextCheck };
}

test('the worker takes jobs while fewer than 20 completed jobs wait', async (t) => {
  const { worker, gate } = setUp(t, 19);

  await gate.start();

  assert.ok(worker.takesJobs());
});

test('the worker takes no job at start when 20 completed jobs already wait', async (t) => {
  const { worker, queue, gate, nextCheck } = setUp(t, 20);

  await gate.start();
  assert.equal(worker.isRunning(), false);

  queue.completedJobs = 19;
  await nextCheck();
  assert.ok(worker.takesJobs());
});

test('the worker stops at 20 waiting jobs and says why once', async (t) => {
  const { worker, queue, gate, warnings, nextCheck } = setUp(t, 0);
  await gate.start();

  queue.completedJobs = 20;
  await gate.check();
  await nextCheck();

  assert.equal(worker.takesJobs(), false);
  assert.equal(warnings.mock.callCount(), 1);
  assert.match(String(warnings.mock.calls[0].arguments[0]), /20 completed jobs wait/);
});

test('the worker continues when there is room and its running jobs have ended', async (t) => {
  const { worker, queue, gate, nextCheck } = setUp(t, 0);
  await gate.start();
  queue.completedJobs = 20;
  await gate.check();

  queue.completedJobs = 5;
  await nextCheck();
  assert.equal(worker.takesJobs(), false);

  worker.finishRunningJobs();
  await nextCheck();
  assert.ok(worker.takesJobs());
});

test('a failed count keeps the worker as it is and the next check decides', async (t) => {
  const { worker, queue, gate, errors, nextCheck } = setUp(t, 0);
  const count = t.mock.method(queue, 'getCompletedCount', async () => { throw new Error('invented Redis outage'); });

  await gate.start();
  assert.equal(worker.isRunning(), false);
  assert.equal(errors.mock.callCount(), 1);

  count.mock.restore();
  await nextCheck();
  assert.ok(worker.takesJobs());
});

test('a check that ends after the gate stopped does not touch the worker', async (t) => {
  const { worker, gate } = setUp(t, 0);

  const check = gate.check();
  gate.stop();
  await check;

  assert.equal(worker.isRunning(), false);
});
