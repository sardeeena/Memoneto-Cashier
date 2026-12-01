import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

export interface PersistentAppPaths {
  baseDir: string;
  dataDir: string;
  dbPath: string;
  backupDir: string;
  logDir: string;
  logFilePath: string;
}

export function resolvePersistentAppPaths(userDataDir: string): PersistentAppPaths {
  const resolvedBase = path.resolve(userDataDir);
  const resolvedTmp = path.resolve(os.tmpdir());
  if (resolvedBase === resolvedTmp || resolvedBase.startsWith(resolvedTmp + path.sep)) {
    throw new Error(`Refusing to store persistent POS database inside temporary directory: ${resolvedBase}`);
  }
  const dataDir = path.join(resolvedBase, 'data');
  const backupDir = path.join(resolvedBase, 'backups');
  const logDir = path.join(resolvedBase, 'logs');
  return {
    baseDir: resolvedBase,
    dataDir,
    dbPath: path.join(dataDir, 'momento.sqlite'),
    backupDir,
    logDir,
    logFilePath: path.join(logDir, 'desktop.log'),
  };
}

export function ensurePersistentDirectories(paths: PersistentAppPaths): void {
  fs.mkdirSync(paths.dataDir, { recursive: true });
  fs.mkdirSync(paths.backupDir, { recursive: true });
  fs.mkdirSync(paths.logDir, { recursive: true });
}

export function redactSensitiveLogLine(raw: string): string {
  return raw
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+/gi, '$1[REDACTED]')
    .replace(/(x-momento-device-token\s*[:=]\s*)[A-Za-z0-9._~+/-]+/gi, '$1[REDACTED]')
    .replace(/(momento-auth\s*,\s*)[A-Za-z0-9._~+/-]+/gi, '$1[REDACTED]')
    .replace(/("(?:password|pin|overridePin|token|deviceToken|secret|MOMENTO_SESSION_SECRET|MOMENTO_BACKUP_ENCRYPTION_KEY|SUPABASE_SERVICE_ROLE_KEY)"\s*:\s*")([^"]*)(")/gi, '$1[REDACTED]$3')
    .replace(/((?:password|pin|token|access_token|deviceToken|secret|service_role_key)=)([^\s&"']+)/gi, '$1[REDACTED]');
}

export function createRedactedLogger(logFilePath: string) {
  fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
  return {
    log(level: 'INFO' | 'WARN' | 'ERROR', message: string) {
      const safe = redactSensitiveLogLine(message).trim();
      const line = `[${new Date().toISOString()}] [${level}] ${safe}\n`;
      try {
        fs.appendFileSync(logFilePath, line, 'utf8');
      } catch {
        // Ignore filesystem logging failure if disk is read-only
      }
    },
  };
}

export async function waitForServiceReady(
  healthUrl: string,
  options: { timeoutMs?: number; intervalMs?: number; fetchImpl?: typeof fetch } = {}
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const intervalMs = options.intervalMs ?? 300;
  const fetchFn = options.fetchImpl ?? fetch;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const res = await fetchFn(healthUrl, { method: 'GET' });
      if (res.ok) {
        return;
      }
    } catch {
      // Service still starting
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  throw new Error(`Timed out waiting for service readiness at ${healthUrl}`);
}

export interface ManagedServiceSpec {
  name: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  healthUrl: string;
}

export class ManagedServiceSupervisor {
  private specs: ManagedServiceSpec[] = [];
  private children = new Map<string, ChildProcess>();
  private restartCounts = new Map<string, number>();
  private shuttingDown = false;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private logger: ReturnType<typeof createRedactedLogger>;
  private maxRestarts: number;
  private onCriticalFailure?: (serviceName: string, reason: string) => void;

  constructor(options: {
    logFilePath: string;
    maxRestarts?: number;
    onCriticalFailure?: (serviceName: string, reason: string) => void;
  }) {
    this.logger = createRedactedLogger(options.logFilePath);
    this.maxRestarts = options.maxRestarts ?? 5;
    this.onCriticalFailure = options.onCriticalFailure;
  }

  register(spec: ManagedServiceSpec): void {
    if (this.specs.some((s) => s.name === spec.name)) {
      return;
    }
    this.specs.push(spec);
  }

  private async isAlreadyHealthy(healthUrl: string): Promise<boolean> {
    try {
      const res = await fetch(healthUrl, { method: 'GET' });
      return res.ok;
    } catch {
      return false;
    }
  }

  async startAllOrdered(): Promise<void> {
    this.shuttingDown = false;
    for (const spec of this.specs) {
      if (this.children.has(spec.name)) {
        continue;
      }
      // Guard against duplicate server instance on same port
      if (await this.isAlreadyHealthy(spec.healthUrl)) {
        this.logger.log('INFO', `Service ${spec.name} already healthy at ${spec.healthUrl}; reusing existing instance.`);
        continue;
      }

      this.spawnService(spec);
      await waitForServiceReady(spec.healthUrl, { timeoutMs: 25_000, intervalMs: 300 });
      this.logger.log('INFO', `Service ${spec.name} became ready at ${spec.healthUrl}`);
    }
  }

  private spawnService(spec: ManagedServiceSpec): void {
    this.logger.log('INFO', `Starting service ${spec.name}: ${spec.command} ${spec.args.join(' ')}`);
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: { ...process.env, ...spec.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.children.set(spec.name, child);

    child.stdout?.on('data', (chunk: Buffer) => {
      this.logger.log('INFO', `[${spec.name}] ${chunk.toString('utf8')}`);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      this.logger.log('ERROR', `[${spec.name}] ${chunk.toString('utf8')}`);
    });

    child.on('exit', (code, signal) => {
      this.children.delete(spec.name);
      if (this.shuttingDown) {
        this.logger.log('INFO', `Service ${spec.name} stopped cleanly (code=${code}, signal=${signal})`);
        return;
      }
      const count = (this.restartCounts.get(spec.name) || 0) + 1;
      this.restartCounts.set(spec.name, count);
      this.logger.log('WARN', `Service ${spec.name} exited unexpectedly (code=${code}, signal=${signal}), attempt ${count}/${this.maxRestarts}`);

      if (count <= this.maxRestarts) {
        const delayMs = Math.min(5000, count * 1000);
        setTimeout(() => {
          if (!this.shuttingDown && !this.children.has(spec.name)) {
            this.spawnService(spec);
          }
        }, delayMs);
      } else {
        this.logger.log('ERROR', `Service ${spec.name} exceeded max restarts (${this.maxRestarts})`);
        this.onCriticalFailure?.(spec.name, `Exited repeatedly with code ${code}`);
      }
    });
  }

  startHealthMonitor(intervalMs = 15_000): void {
    if (this.healthTimer) return;
    this.healthTimer = setInterval(() => {
      if (this.shuttingDown) return;
      for (const spec of this.specs) {
        void this.isAlreadyHealthy(spec.healthUrl).then((ok) => {
          if (!ok && !this.shuttingDown && !this.children.has(spec.name)) {
            this.logger.log('WARN', `Health check failed for ${spec.name}; recovering service.`);
            this.spawnService(spec);
          }
        });
      }
    }, intervalMs);
  }

  async stopAll(): Promise<void> {
    this.shuttingDown = true;
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }

    const waits: Promise<void>[] = [];
    for (const [name, child] of this.children.entries()) {
      this.logger.log('INFO', `Stopping service ${name}...`);
      waits.push(
        new Promise((resolve) => {
          const timer = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // Ignore
            }
            resolve();
          }, 4000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          try {
            child.kill('SIGTERM');
          } catch {
            clearTimeout(timer);
            resolve();
          }
        })
      );
    }

    await Promise.all(waits);
    this.children.clear();
  }

  getStatus(): Array<{ name: string; running: boolean; restarts: number; healthUrl: string }> {
    return this.specs.map((spec) => ({
      name: spec.name,
      running: this.children.has(spec.name),
      restarts: this.restartCounts.get(spec.name) || 0,
      healthUrl: spec.healthUrl,
    }));
  }
}
