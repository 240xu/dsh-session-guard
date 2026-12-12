import z from "@deepseek-ai/schemastery";
import { createPlugin, inject, name } from "./plugin.js";

export { inject, name };

export const Config = z.object({
  enabled: z.boolean().default(true),
  sampleIntervalMs: z.number().default(30000),
  warnAtEvents: z.number().default(40000),
  compactAtEvents: z.number().default(50000),
  autoCompact: z.boolean().default(false),
  compactHeapCeilingBytes: z.number().default(2147483648),
  rolloverAtEvents: z.number().default(60000),
  rolloverAtTurns: z.number().default(250),
  rolloverMode: z.string().default("suggest"),
  archiveAfterRollover: z.boolean().default(true),
  restartAfterRollover: z.boolean().default(false),
  emergency: z.object({
    enabled: z.boolean().default(false),
    oldSpaceBytes: z.number().default(2415919104),
    cgroupBytes: z.number().default(3006477107),
    idleForMs: z.number().default(300000),
    cooldownMs: z.number().default(3600000),
    bootGraceMs: z.number().default(900000)
  })
});

export function apply(ctx, config) {
  return createPlugin().apply(ctx, config);
}
