'use strict';

const os = require('node:os');
const {readFile, statfs} = require('node:fs/promises');

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const {times} of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return {idle, total};
}

async function readMemory() {
  const total = os.totalmem();
  if (total <= 0) return null;
  let available = os.freemem();
  if (process.platform === 'linux') {
    const meminfo = await readFile('/proc/meminfo', 'utf8').catch(() => '');
    const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo);
    if (match) available = Number(match[1]) * 1024;
  }
  return {used: total - Math.min(available, total), total};
}

async function readDisk(dataDir) {
  if (typeof statfs !== 'function') return null;
  const stats = await statfs(dataDir).catch(() => null);
  if (!stats || stats.blocks <= 0 || stats.bsize <= 0) return null;
  return {used: (stats.blocks - stats.bfree) * stats.bsize, total: stats.blocks * stats.bsize};
}

function createServerLoad(dataDir) {
  let previous = cpuTimes();
  let usagePercent = null;
  setInterval(() => {
    const next = cpuTimes();
    const total = next.total - previous.total;
    const idle = next.idle - previous.idle;
    usagePercent = total > 0 && idle >= 0 && idle <= total ? 100 * (total - idle) / total : null;
    previous = next;
  }, 5000).unref();

  return async function readServerLoad() {
    const [memory, disk] = await Promise.all([readMemory(), readDisk(dataDir)]);
    return {
      cpu: {usagePercent, loadAverages: os.loadavg()},
      memory,
      disk,
      service: {uptimeSeconds: Math.floor(process.uptime()), rssBytes: process.memoryUsage.rss()},
    };
  };
}

module.exports = {createServerLoad};
