export class OpfsSyncWriter {
  constructor({ onCheckpoint = () => {}, onWrite = () => {}, onRecovery = () => {} } = {}) {
    this.worker = new Worker(new URL('./opfs-sync-writer.worker.js', import.meta.url), { type: 'module', name: 'climat-opfs-writer' });
    this.nextId = 1;
    this.pending = new Map();
    this.onCheckpoint = onCheckpoint;
    this.onWrite = onWrite;
    this.onRecovery = onRecovery;
    this.closed = false;
    this.failed = null;
    this.lastWrite = null;
    this.lastCheckpoint = null;
    this.lastRecovery = null;
    this.buffer = new Uint8Array(4 * 1024 * 1024);
    this.bufferedBytes = 0;
    this.worker.addEventListener('message', (event) => {
      const message = event.data || {};
      if (message.type === 'checkpoint') { this.lastCheckpoint = message.value; this.onCheckpoint(message.value); return; }
      if (message.type === 'recovery') { this.lastRecovery = message.value; this.onRecovery(message.value); return; }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.ok) {
        if (message.value?.requestedBytes !== undefined) this.lastWrite = message.value;
        pending.resolve(message.value);
      }
      else {
        const error = new Error(message.error?.message || 'Écriture OPFS impossible.',
          message.error?.cause ? { cause: message.error.cause } : undefined);
        error.name = message.error?.name || 'Error';
        error.opfs = message.error || null;
        pending.reject(error);
      }
    });
    this.worker.addEventListener('error', (event) => {
      this.failed = new Error(event.message || 'Le worker d’écriture OPFS s’est arrêté.');
      this.failed.name = event.error?.name || 'WorkerError';
      this.failed.opfs = {
        name: this.failed.name, message: this.failed.message, handleState: 'worker-error',
        operationCount: this.lastWrite?.operationCount ?? null,
        positionBytes: this.lastWrite?.actualPositionBytes ?? this.lastCheckpoint?.positionBytes ?? null,
        lastWrite: this.lastWrite, lastCheckpoint: this.lastCheckpoint, lastRecovery: this.lastRecovery
      };
      this.failAll(this.failed);
    });
    this.worker.addEventListener('messageerror', () => {
      this.failed = new Error('Réponse du worker OPFS illisible.');
      this.failed.name = 'WorkerMessageError';
      this.failed.opfs = {
        name: this.failed.name, message: this.failed.message, handleState: 'message-error',
        operationCount: this.lastWrite?.operationCount ?? null,
        positionBytes: this.lastWrite?.actualPositionBytes ?? this.lastCheckpoint?.positionBytes ?? null,
        lastWrite: this.lastWrite, lastCheckpoint: this.lastCheckpoint, lastRecovery: this.lastRecovery
      };
      this.failAll(this.failed);
    });
  }

  request(action, payload = {}, transfer = []) {
    if (this.failed) return Promise.reject(this.failed);
    if (this.closed && action !== 'abort') return Promise.reject(new Error('Le worker OPFS est fermé.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error('Délai dépassé pendant la commande OPFS « ' + action + ' »; la position confirmée reste disponible dans le diagnostic.');
        error.name = 'TimeoutError';
        error.opfs = {
          name: 'TimeoutError', action, message: error.message, handleState: 'worker-timeout',
          operationCount: this.lastWrite?.operationCount ?? null,
          positionBytes: this.lastWrite?.actualPositionBytes ?? this.lastCheckpoint?.positionBytes ?? null,
          lastWrite: this.lastWrite, lastCheckpoint: this.lastCheckpoint, lastRecovery: this.lastRecovery
        };
        this.failed = error;
        this.worker.terminate();
        this.failAll(error);
      }, 180000);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); }
      });
      try { this.worker.postMessage({ id, action, ...payload }, transfer); }
      catch (error) { this.pending.delete(id); clearTimeout(timer); reject(error); }
    });
  }

  failAll(error) {
    for (const item of this.pending.values()) item.reject(error);
    this.pending.clear();
  }

  open(fileName, options = {}) { return this.request('open', { fileName, ...options }); }

  async write(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('OPFS writer input must be Uint8Array.');
    for (let offset = 0; offset < bytes.byteLength;) {
      const count = Math.min(this.buffer.byteLength - this.bufferedBytes, bytes.byteLength - offset);
      // Copy before returning to the Zstandard decoder; its output view may be reused.
      this.buffer.set(bytes.subarray(offset, offset + count), this.bufferedBytes);
      this.bufferedBytes += count;
      offset += count;
      if (this.bufferedBytes === this.buffer.byteLength) await this.flushBuffer();
    }
    return { confirmedBytes: 0, bufferedBytes: this.bufferedBytes };
  }

  async flushBuffer() {
    if (!this.bufferedBytes) return null;
    const owned = this.buffer.slice(0, this.bufferedBytes);
    const requestedBytes = this.bufferedBytes;
    const result = await this.request('write', { buffer: owned.buffer }, [owned.buffer]);
    if (result.confirmedBytes !== requestedBytes) throw new Error('OPFS n’a pas confirmé la totalité du bloc transmis.');
    this.bufferedBytes = 0;
    this.onWrite(result);
    return result;
  }

  checkpoint(reason) { return this.request('checkpoint', { reason }); }

  async close() {
    await this.flushBuffer();
    const result = await this.request('close');
    this.closed = true;
    this.worker.terminate();
    return result;
  }

  async abort() {
    if (this.failed) {
      this.closed = true;
      this.worker.terminate();
      this.failAll(this.failed);
      return null;
    }
    this.bufferedBytes = 0;
    try { return await this.request('abort'); }
    finally { this.closed = true; this.worker.terminate(); this.failAll(new Error('Worker OPFS arrêté.')); }
  }
}
