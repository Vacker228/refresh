import type { ServerResponse } from 'node:http';
import type { CheckLogEntry, SseEventEnvelope } from '../shared/types.js';

export type LogPersister = (entry: Omit<CheckLogEntry, 'id'>) => CheckLogEntry;

export class RealtimeEventBus {
  private clients = new Set<ServerResponse>();
  private persistLog?: LogPersister;
  private localSeq = 0;

  setLogPersister(fn: LogPersister): void {
    this.persistLog = fn;
  }

  addClient(res: ServerResponse): void {
    this.clients.add(res);
    this.sendToClient(res, {
      type: 'connected',
      payload: { clients: this.clients.size },
      ts: Date.now(),
    });
  }

  removeClient(res: ServerResponse): void {
    this.clients.delete(res);
  }

  getClientCount(): number {
    return this.clients.size;
  }

  broadcast(type: SseEventEnvelope['type'], payload: unknown): void {
    const envelope: SseEventEnvelope = {
      type,
      payload,
      ts: Date.now(),
    };
    const serialized = `event: ${type}\ndata: ${JSON.stringify(envelope)}\n\n`;
    for (const client of this.clients) {
      if (client.destroyed || client.writableEnded) {
        this.clients.delete(client);
        continue;
      }
      try {
        client.write(serialized);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  sendHeartbeat(): void {
    for (const client of this.clients) {
      if (client.destroyed || client.writableEnded) {
        this.clients.delete(client);
        continue;
      }
      try {
        client.write(`: ping ${Date.now()}\n\n`);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  log(
    level: CheckLogEntry['level'],
    category: CheckLogEntry['category'],
    message: string,
    meta?: Record<string, unknown>,
  ): CheckLogEntry {
    const base: Omit<CheckLogEntry, 'id'> = {
      timestamp: Date.now(),
      level,
      category,
      message,
      meta,
    };
    const saved = this.persistLog
      ? this.persistLog(base)
      : { ...base, id: ++this.localSeq };
    this.broadcast('log', saved);
    return saved;
  }

  private sendToClient(res: ServerResponse, envelope: SseEventEnvelope): void {
    try {
      res.write(`event: ${envelope.type}\ndata: ${JSON.stringify(envelope)}\n\n`);
    } catch {
      this.clients.delete(res);
    }
  }
}
