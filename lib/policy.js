export function evaluateSession({ session, host = {}, config, state = {}, now = Date.now() }) {
  const events = Number(session?.events ?? 0);
  const turns = Number(session?.turns ?? 0);
  const canAct = session?.agentStatus !== "running";

  if (events >= config.rolloverAtEvents) {
    return { level: "rollover", canAct, reason: `events ${events} >= rolloverAtEvents ${config.rolloverAtEvents}` };
  }
  if (turns >= config.rolloverAtTurns) {
    return { level: "rollover", canAct, reason: `turns ${turns} >= rolloverAtTurns ${config.rolloverAtTurns}` };
  }
  if (events >= config.compactAtEvents) {
    const oldSpace = Number(host?.oldSpaceBytes ?? 0);
    if (oldSpace < config.compactHeapCeilingBytes) {
      return { level: "compact", canAct, reason: `events ${events} >= compactAtEvents ${config.compactAtEvents}` };
    }
    return { level: "warn", canAct, reason: `old_space ${oldSpace} >= compactHeapCeilingBytes ${config.compactHeapCeilingBytes}` };
  }
  if (events >= config.warnAtEvents) {
    return { level: "warn", canAct, reason: `events ${events} >= warnAtEvents ${config.warnAtEvents}` };
  }
  return { level: "ok", canAct, reason: "below thresholds" };
}

export function evaluateHost({ host = {}, config, state = {}, now = Date.now(), allIdle, lastEventAt, bootAt }) {
  const emergency = config.emergency;
  const oldSpace = Number(host?.oldSpaceBytes ?? 0);
  const cgroup = Number(host?.cgroupAnonBytes ?? 0);
  const overOldSpace = oldSpace >= emergency.oldSpaceBytes;
  const overCgroup = cgroup >= emergency.cgroupBytes;
  if (!overOldSpace && !overCgroup) return { level: "ok", reason: "below host thresholds" };
  const overReason = overOldSpace
    ? `old_space ${oldSpace} >= ${emergency.oldSpaceBytes}`
    : `cgroup anon ${cgroup} >= ${emergency.cgroupBytes}`;
  if (!emergency.enabled) return { level: "high", reason: `${overReason}; emergency disabled` };
  if (allIdle !== true) return { level: "high", reason: `${overReason}; agents not idle` };
  if (now - Number(lastEventAt ?? 0) < emergency.idleForMs) {
    return { level: "high", reason: `${overReason}; recent session event` };
  }
  if (now - Number(bootAt ?? 0) < emergency.bootGraceMs) {
    return { level: "high", reason: `${overReason}; boot grace active` };
  }
  if (now - Number(state.lastEmergencyAt ?? -Infinity) < emergency.cooldownMs) {
    return { level: "high", reason: `${overReason}; cooldown active` };
  }
  return { level: "emergency", reason: overReason };
}
