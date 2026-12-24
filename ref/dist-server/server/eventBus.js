export class RealtimeEventBus {
    clients = new Set();
    persistLog;
    localSeq = 0;
    setLogPersister(fn) {
        this.persistLog = fn;
    }
    addClient(res) {
        this.clients.add(res);
        this.sendToClient(res, {
            type: 'connected',
            payload: { clients: this.clients.size },
            ts: Date.now(),
        });
    }
    removeClient(res) {
        this.clients.delete(res);
    }
    getClientCount() {
        return this.clients.size;
    }
    broadcast(type, payload) {
        const envelope = {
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
            }
            catch {
                this.clients.delete(client);
            }
        }
    }
    sendHeartbeat() {
        for (const client of this.clients) {
            if (client.destroyed || client.writableEnded) {
                this.clients.delete(client);
                continue;
            }
            try {
                client.write(`: ping ${Date.now()}\n\n`);
            }
            catch {
                this.clients.delete(client);
            }
        }
    }
    log(level, category, message, meta) {
        const base = {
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
    sendToClient(res, envelope) {
        try {
            res.write(`event: ${envelope.type}\ndata: ${JSON.stringify(envelope)}\n\n`);
        }
        catch {
            this.clients.delete(res);
        }
    }
}
