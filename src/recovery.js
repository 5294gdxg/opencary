export class RecoveryMonitor {
  constructor(engine, { intervalMs = 30000 } = {}) {
    this.engine = engine;
    this.intervalMs = intervalMs;
    this.timer = null;
    this.running = false;
  }

  canRetryModels() {
    const gateway = this.engine.gateway;
    if (!gateway?.targets) return false;
    const targets = gateway.targets('L3');
    return targets.some((target) => gateway.available(target));
  }

  async tick() {
    if (this.running || !this.canRetryModels()) return;
    this.running = true;
    try {
      const waiting = this.engine.store.list('tasks').filter((task) => task.status === 'waiting_model');
      for (const task of waiting.slice(0, 5)) {
        this.engine.resume(task.id);
      }
    } finally {
      this.running = false;
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
