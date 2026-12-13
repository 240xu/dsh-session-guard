export function createSessionMetrics({ now = Date.now } = {}) {
  const sessions = new Map();

  function ensure(id) {
    let row = sessions.get(id);
    if (row === undefined) {
      row = {
        id,
        seq: -1,
        events: 0,
        turns: 0,
        lastEventAt: now(),
        cwd: undefined,
        agentStatus: "unknown",
        sizeBytes: 0,
        live: false
      };
      sessions.set(id, row);
    }
    return row;
  }

  return {
    upsert(id, patch = {}) {
      const row = ensure(id);
      if (patch.events === null) {
        row.seq = -1;
        row.events = null;
      }
      if (typeof patch.seq === "number") {
        row.seq = patch.seq;
        row.events = patch.seq + 1;
      }
      if (typeof patch.cwd === "string") row.cwd = patch.cwd;
      if (typeof patch.agentStatus === "string") row.agentStatus = patch.agentStatus;
      if (typeof patch.live === "boolean") row.live = patch.live;
    },
    noteEvent(id, event) {
      const row = ensure(id);
      if (typeof event?.seq === "number") {
        row.seq = event.seq;
        row.events = event.seq + 1;
      } else {
        row.events += 1;
      }
      row.lastEventAt = now();
      if (event?.type === "turn/start") row.turns += 1;
    },
    noteAgentStatus(id, status) {
      ensure(id).agentStatus = String(status);
    },
    noteSize(id, sizeBytes) {
      if (Number.isFinite(sizeBytes)) ensure(id).sizeBytes = sizeBytes;
    },
    remove(id) {
      sessions.delete(id);
    },
    get(id) {
      return sessions.get(id);
    },
    snapshot() {
      return [...sessions.values()].map((row) => ({ ...row }));
    }
  };
}
