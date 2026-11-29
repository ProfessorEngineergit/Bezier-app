/**
 * Counts and measurements for `/metrics`, in the Prometheus text format. Aggregates only: no
 * label ever holds a vault, a user or an address, since those would be metadata the server is
 * meant to keep to itself.
 */

import { statfsSync } from 'node:fs';
import { dirname } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';

type Labels = Record<string, string>;

class Counter {
  readonly values = new Map<string, number>();
  readonly name: string;
  readonly help: string;
  // Plain fields: the server runs under Node's type stripping, which has no parameter properties.
  constructor(name: string, help: string) {
    this.name = name;
    this.help = help;
  }
  inc(labels: Labels = {}, by = 1): void {
    const key = labelText(labels);
    this.values.set(key, (this.values.get(key) ?? 0) + by);
  }
}

const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();

export const metrics = {
  requests: new Counter('bezier_sync_requests_total', 'HTTP requests by API area and status.'),
  logins: new Counter('bezier_sync_logins_total', 'Login attempts by result.'),
  limited: new Counter('bezier_sync_rate_limited_total', 'Requests refused by a rate limit.'),
  connections: 0,
};

const counters = [metrics.requests, metrics.logins, metrics.limited];

/** The whole exposition, with the gauges read now. */
export function exposition(dataDir: string, replicasOk: number, replicas: number): string {
  const lines: string[] = [];
  for (const counter of counters) {
    lines.push(`# HELP ${counter.name} ${counter.help}`, `# TYPE ${counter.name} counter`);
    if (counter.values.size === 0) lines.push(`${counter.name} 0`);
    for (const [labels, value] of counter.values) lines.push(`${counter.name}${labels} ${value}`);
  }
  const memory = process.memoryUsage();
  const gauge = (name: string, help: string, value: number) =>
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, `${name} ${value}`);
  gauge('bezier_sync_connections', 'Open connections.', metrics.connections);
  gauge('bezier_sync_replicas_ok', 'Storage copies that took the last write.', replicasOk);
  gauge('bezier_sync_replicas', 'Storage copies configured.', replicas);
  gauge('bezier_sync_disk_free_bytes', 'Free space where the data lives.', diskFree(dataDir));
  gauge('bezier_sync_rss_bytes', 'Resident memory of the process.', memory.rss);
  gauge('bezier_sync_heap_used_bytes', 'JavaScript heap in use.', memory.heapUsed);
  gauge(
    'bezier_sync_event_loop_delay_p99_seconds',
    'How late the event loop ran, 99th percentile since start.',
    loop.percentile(99) / 1e9,
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Free bytes on the file system holding `dir`, or -1 where the system will not say. A folder not
 * made yet is measured at the nearest one that exists, which is where it will be made.
 */
export function diskFree(dir: string): number {
  for (let at = dir; ; at = dirname(at)) {
    try {
      const stats = statfsSync(at);
      return stats.bavail * stats.bsize;
    } catch {
      if (dirname(at) === at) return -1;
    }
  }
}

function labelText(labels: Labels): string {
  const entries = Object.entries(labels);
  if (entries.length === 0) return '';
  const text = entries.map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, '_')}"`).join(',');
  return `{${text}}`;
}
