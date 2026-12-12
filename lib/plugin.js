import { createGuard } from "./guard.js";
import { collectHostStats } from "./host.js";
import { createSessionMetrics } from "./metrics.js";
import { registerSessionGuardRoutes } from "./routes.js";

export const name = "dsh-session-guard";
export const inject = [];

const DEFAULTS = {
  enabled: true,
  sampleIntervalMs: 30000,
  warnAtEvents: 40000,
  compactAtEvents: 50000,
  autoCompact: false,
  compactHeapCeilingBytes: 2147483648,
  rolloverAtEvents: 60000,
  rolloverAtTurns: 250,
  rolloverMode: "suggest",
  archiveAfterRollover: true,
  restartAfterRollover: false,
  emergency: {
    enabled: false,
    oldSpaceBytes: 2415919104,
    cgroupBytes: 3006477107,
    idleForMs: 300000,
    cooldownMs: 3600000,
    bootGraceMs: 900000
  }
};

function mergeConfig(config = {}) {
  return {
    ...DEFAULTS,
    ...config,
    emergency: { ...DEFAULTS.emergency, ...(config.emergency ?? {}) }
  };
}

function getService(ctx, name) {
  if (typeof ctx.get === "function") return ctx.get(name);
  return ctx[name];
}

export function createPlugin(deps = {}) {
  return {
    name,
    inject,
    apply(ctx, rawConfig) {
      const config = mergeConfig(rawConfig);
      const logger = ctx.logger ?? console;
      const metrics = deps.metrics ?? createSessionMetrics();
      const setIntervalFn = deps.setIntervalFn ?? setInterval;
      const clearIntervalFn = deps.clearIntervalFn ?? clearInterval;
      const now = deps.now ?? Date.now;

      const services = {
        listLiveSessions: () => getService(ctx, "sessions")?.list?.() ?? [],
        listAgents: () => getService(ctx, "agents")?.list?.() ?? [],
        listStoredSessions: () => getService(ctx, "sessionPersistence")?.list?.() ?? [],
        statSession: (id) => getService(ctx, "sessionPersistence")?.stat?.(id)
      };

      const guard = deps.guard ?? createGuard({
        config,
        metrics,
        collectHost: deps.collectHost ?? collectHostStats,
        services,
        now,
        logger
      });

      ctx.on("session/event", (session, event) => {
        if (typeof session?.id === "string") metrics.noteEvent(session.id, event);
      });
      ctx.on("agent/status", ({ agent, status } = {}) => {
        if (typeof agent?.id === "string") metrics.noteAgentStatus(agent.id, status);
      });
      ctx.on("session/disposed", (session) => {
        if (typeof session?.id === "string") metrics.remove(session.id);
      });

      let routesInstalled = false;
      const installRoutes = () => {
        if (routesInstalled) return;
        const webServer = getService(ctx, "webServer");
        if (webServer === undefined || webServer === null) return;
        const dispose = registerSessionGuardRoutes(webServer, {
          getState: () => guard.snapshot(),
          ...deps.readPanel === undefined ? {} : { readPanel: deps.readPanel }
        });
        routesInstalled = true;
        if (typeof dispose === "function" && typeof ctx.effect === "function") ctx.effect(() => dispose);
      };

      installRoutes();
      if (!routesInstalled && typeof ctx.inject === "function") {
        ctx.inject(["webServer"], (webCtx) => {
          if (routesInstalled) return;
          const webServer = typeof webCtx.get === "function" ? webCtx.get("webServer") : webCtx.webServer;
          if (webServer === undefined || webServer === null) return;
          const dispose = registerSessionGuardRoutes(webServer, {
            getState: () => guard.snapshot(),
            ...deps.readPanel === undefined ? {} : { readPanel: deps.readPanel }
          });
          routesInstalled = true;
          if (typeof dispose === "function") {
            if (typeof webCtx.effect === "function") webCtx.effect(() => dispose);
            else if (typeof ctx.effect === "function") ctx.effect(() => dispose);
          }
        });
      }

      const timer = setIntervalFn(() => {
        installRoutes();
        Promise.resolve(guard.tick()).catch((error) => {
          logger.error?.(`session-guard tick failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }, config.sampleIntervalMs);

      if (typeof ctx.effect === "function") {
        ctx.effect(() => () => clearIntervalFn(timer));
      }
    }
  };
}
