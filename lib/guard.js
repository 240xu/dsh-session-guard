import { evaluateHost, evaluateSession } from "./policy.js";

function call(fn, fallback) {
  if (typeof fn !== "function") return fallback;
  try {
    return fn();
  } catch {
    return fallback;
  }
}

async function callAsync(fn, fallback) {
  if (typeof fn !== "function") return fallback;
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

export function createGuard({ config, metrics, collectHost, services = {}, now = Date.now, logger = console }) {
  const bootAt = now();
  const state = { bootAt, lastTickAt: null, host: null, sessions: [], warnings: [] };

  let inFlight = false;

  async function tick() {
    if (inFlight) return snapshot();
    inFlight = true;
    try {
    const at = now();
    const warnings = [];
    let host = null;
    try {
      host = await collectHost();
    } catch (error) {
      warnings.push(`host stats unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }

    const live = asArray(call(services.listLiveSessions, []));
    const agents = asArray(call(services.listAgents, []));
    const agentStatus = new Map();
    for (const agent of agents) {
      if (agent !== null && typeof agent === "object" && typeof agent.id === "string") {
        agentStatus.set(agent.id, agent.status);
      }
    }

    const stored = asArray(await callAsync(services.listStoredSessions, []));
    const storedById = new Map();
    for (const row of stored) {
      const id = row?.header?.id;
      if (typeof id === "string") storedById.set(id, row);
    }

    const liveIds = new Set();
    for (const session of live) {
      const id = session?.id;
      if (typeof id !== "string") continue;
      liveIds.add(id);
      const seq = Number.isFinite(Number(session.seq)) ? Number(session.seq) : 0;
      metrics.upsert(id, { seq, cwd: session.cwd, live: true });
      const status = agentStatus.get(id) ?? session.agentStatus;
      if (typeof status === "string") metrics.noteAgentStatus(id, status);
      const storedRow = storedById.get(id);
      if (storedRow !== undefined && Number.isFinite(Number(storedRow.sizeBytes))) {
        metrics.noteSize(id, Number(storedRow.sizeBytes));
      } else if (typeof services.statSession === "function") {
        try {
          const stat = await services.statSession(id);
          if (Number.isFinite(Number(stat?.sizeBytes))) metrics.noteSize(id, Number(stat.sizeBytes));
        } catch (error) {
          warnings.push(`stat ${id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }

    for (const row of stored) {
      const id = row?.header?.id;
      if (typeof id !== "string" || liveIds.has(id)) continue;
      metrics.upsert(id, { events: null, cwd: row.header.cwd, live: false });
      if (Number.isFinite(Number(row.sizeBytes))) metrics.noteSize(id, Number(row.sizeBytes));
    }

    const rows = metrics.snapshot();
    const allIdle = agents.every((agent) => agent?.status !== "running");
    let lastEventAt = 0;
    for (const row of rows) {
      if (Number.isFinite(Number(row.lastEventAt))) lastEventAt = Math.max(lastEventAt, Number(row.lastEventAt));
    }
    const hostLevel = evaluateHost({ host: host ?? {}, config, state, now: at, allIdle, lastEventAt, bootAt });
    if (hostLevel.level !== "ok") warnings.push(`host ${hostLevel.level}: ${hostLevel.reason}`);

    const sessions = rows.map((row) => {
      const result = evaluateSession({ session: row, host: host ?? {}, config, state, now: at });
      if (result.level !== "ok") warnings.push(`${row.id} ${result.level}: ${result.reason}`);
      return {
        ...row,
        level: result.level,
        canAct: result.canAct,
        reason: result.reason
      };
    });

    state.host = host;
    state.sessions = sessions;
    state.lastTickAt = at;
    state.warnings = warnings;
    for (const warning of warnings) logger.warn?.(warning);
    return snapshot();
    } finally {
      inFlight = false;
    }
  }

  function snapshot() {
    return {
      bootAt: state.bootAt,
      lastTickAt: state.lastTickAt,
      host: state.host === null ? null : { ...state.host },
      sessions: state.sessions.map((row) => ({ ...row })),
      warnings: [...state.warnings]
    };
  }

  return { tick, snapshot };
}
