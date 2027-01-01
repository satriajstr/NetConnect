import { randomFillSync } from 'node:crypto';
import { cpus, freemem, totalmem } from 'node:os';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

function hostCpu() {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

const round = (value: number) => Math.round(value * 10) / 10;

export function startServerMonitor() {
  const eventLoop = monitorEventLoopDelay({ resolution: 20 });
  eventLoop.enable();
  let previous = hostCpu();
  let hostUsage: number | null = null;
  let loopDelay: number | null = null;
  const recent: { at: number; cpu: number | null; ram: number }[] = [];
  const memoryTotal = totalmem();
  function expire(at: number) {
    while (recent.length && at - recent[0].at > 5000) recent.shift();
  }
  function sample() {
    const current = hostCpu();
    const elapsed = current.total - previous.total;
    hostUsage = elapsed > 0 ? round(Math.max(0, Math.min(100, (1 - (current.idle - previous.idle) / elapsed) * 100))) : null;
    loopDelay = eventLoop.count > 0 ? round(eventLoop.percentile(95) / 1_000_000) : null;
    previous = current;
    eventLoop.reset();
    const at = Date.now();
    expire(at);
    recent.push({ at, cpu: hostUsage, ram: round((1 - freemem() / memoryTotal) * 100) });
  }
  const interval = setInterval(sample, 1500);
  interval.unref();
  return {
    snapshot() {
      const memory = process.memoryUsage();
      const checkedAt = Date.now();
      expire(checkedAt);
      return {
        checkedAt, uptimeSeconds: Math.floor(process.uptime()), cpuPercent: hostUsage,
        logicalCores: cpus().length, memoryUsedBytes: memoryTotal - freemem(), memoryTotalBytes: memoryTotal,
        processMemoryBytes: memory.rss,
        eventLoopDelayMs: loopDelay, recent,
      };
    },
    stop() {
      clearInterval(interval);
      eventLoop.disable();
    },
  };
}

export interface InternetSample {
  checkedAt: number;
  reachable: boolean;
  latencyMs: number | null;
  downloadMbps: number | null;
  uploadMbps: number | null;
}

const target = 'https://speed.cloudflare.com';
const downloadBytes = 2_000_000;
const uploadBytes = 500_000;

async function transfer(path: string, limit: number, body?: Uint8Array<ArrayBuffer>) {
  const started = performance.now();
  const response = await fetch(target + path, {
    method: body ? 'POST' : 'GET', body, redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Internet sample endpoint rejected the request');
  }
  let received = 0;
  if (response.body) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > limit) throw new Error('Internet sample exceeded its limit');
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  return { received, ms: Math.max(1, performance.now() - started) };
}

export async function measureInternet(): Promise<InternetSample> {
  const result: InternetSample = {
    checkedAt: Date.now(), reachable: false, latencyMs: null, downloadMbps: null, uploadMbps: null,
  };
  try {
    const baseline = await transfer('/__down?bytes=0', 4096);
    result.reachable = true;
    result.latencyMs = round(baseline.ms);
  } catch {
    return result;
  }
  try {
    const sample = await transfer(`/__down?bytes=${downloadBytes}`, downloadBytes);
    if (sample.received === downloadBytes) result.downloadMbps = round(sample.received * 8 / (sample.ms * 1000));
  } catch {
    // A partial test should still show the successful measurements.
  }
  try {
    const payload = randomFillSync(new Uint8Array(uploadBytes));
    const sample = await transfer('/__up', 4096, payload);
    result.uploadMbps = round(uploadBytes * 8 / (sample.ms * 1000));
  } catch {
    // Keep the latency and download measurements if upload is unavailable.
  }
  return result;
}
