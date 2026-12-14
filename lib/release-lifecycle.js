'use strict';

const fs = require('node:fs');
const pending = new Set();
let quiescing = false;
let drainController = new AbortController();
let deferring = false;
let deferredFlushed = false;
let deferredOptions = null;
const deferred = [];
const deferredTimers = new Set();

function clearDeferredTimers() {
  for (const timer of deferredTimers) clearTimeout(timer);
  deferredTimers.clear();
}

function track(task) {
  let started;
  try { started = Promise.resolve(task()); }
  catch (error) { started = Promise.reject(error); }
  pending.add(started);
  const done = () => pending.delete(started);
  started.then(done, done);
  return started;
}

function deferImmediateSchedules() {
  deferring = true;
  deferredFlushed = false;
}

function flushDeferredSchedules({delayMs = 2000, staggerMs = 120} = {}) {
  deferredOptions = {delayMs, staggerMs};
  if (quiescing || deferredFlushed) return;
  clearDeferredTimers();
  if (!deferred.length) {
    deferredFlushed = true;
    return;
  }
  let remaining = deferred.length;
  deferred.forEach((entry, index) => {
    if (entry.ran) {
      remaining--;
      if (remaining === 0) deferredFlushed = true;
      return;
    }
    const wait = Math.max(0, delayMs + index * staggerMs);
    const timer = setTimeout(() => {
      deferredTimers.delete(timer);
      if (quiescing || entry.ran) return;
      entry.ran = true;
      remaining--;
      if (remaining <= 0) deferredFlushed = true;
      entry.tick();
    }, wait);
    timer.unref();
    deferredTimers.add(timer);
  });
}

function schedule(task, interval, {immediate = true} = {}) {
  const tick = () => runBackground(task);
  if (immediate) {
    if (deferring && !deferredFlushed) deferred.push({tick, ran: false});
    else tick();
  }
  setInterval(tick, interval).unref();
}

function runBackground(task) {
  if (!quiescing) void track(task).catch(error => console.error('[后台任务]', error.code ?? error.name));
}

function drainSignal() {
  return drainController.signal;
}

function requestSignal(timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([timeout, drainController.signal]) : timeout;
}

function isDrained() {
  return quiescing && pending.size === 0;
}

async function waitForDrain(timeoutMs = 2000) {
  if (!pending.size) return true;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (pending.size) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    let timer;
    const timeout = new Promise(resolve => {
      timer = setTimeout(resolve, remaining);
      timer.unref();
    });
    await Promise.race([Promise.allSettled([...pending]), timeout]);
    clearTimeout(timer);
  }
  return true;
}

function beginShutdown() {
  quiescing = true;
  clearDeferredTimers();
  if (!drainController.signal.aborted) drainController.abort(new Error('release drain'));
}

function installDrainSignals({onDrain} = {}) {
  if (process.platform === 'win32') return;
  const marker = process.env.ASTRA_RELEASE_DRAIN_MARKER || '/tmp/astra-release-drained';
  let sequence = 0;
  process.on('SIGUSR2', () => {
    beginShutdown();
    const current = ++sequence;
    void (async () => {
      while (pending.size && current === sequence) await Promise.allSettled([...pending]);
      if (current === sequence && typeof onDrain === 'function') await onDrain();
      if (current === sequence) fs.writeFileSync(marker, '', {mode: 0o600});
    })().catch(error => console.error('[发布暂停]', error.code ?? error.name));
  });
  process.on('SIGHUP', () => {
    sequence++;
    quiescing = false;
    drainController = new AbortController();
    try { fs.rmSync(marker, {force: true}); }
    catch (error) { console.error('[发布恢复]', error.code ?? error.name); }
    if (!deferredFlushed && deferredOptions) flushDeferredSchedules(deferredOptions);
  });
}

module.exports = {
  track, schedule, runBackground, installDrainSignals,
  deferImmediateSchedules, flushDeferredSchedules,
  drainSignal, requestSignal, isDrained, waitForDrain, beginShutdown,
  isQuiescing: () => quiescing,
};
