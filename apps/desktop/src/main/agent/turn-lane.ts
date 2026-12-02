export type TurnLaneAdmission = "immediate" | "start" | "wait";

export type TurnLaneAdmissionFacts = {
  exclusiveStart: boolean;
  isStreaming: boolean;
  delivery: string;
  hasOutputTracker: boolean;
  laneWaiting: number;
  laneHolders: number;
  preflightReserved: boolean;
};

/** Decide whether a prompt joins/executes immediately or serializes behind the session lane. */
export function turnLaneAdmission(facts: TurnLaneAdmissionFacts): TurnLaneAdmission {
  if (
    !facts.exclusiveStart &&
    facts.isStreaming &&
    (facts.delivery !== "normal" || facts.hasOutputTracker) &&
    facts.laneWaiting === 0
  ) {
    return "immediate";
  }
  const mustWait = !facts.exclusiveStart && facts.laneHolders > 0;
  if (mustWait && facts.preflightReserved) return "immediate";
  return mustWait ? "wait" : "start";
}

export type TurnLaneCounters = {
  holders: number;
  waiting: number;
};

export type TurnLaneBeginAction = "join-immediate" | "start-now" | "wait-for-previous";

export type TurnLaneBeginPlan = {
  action: TurnLaneBeginAction;
  lane?: TurnLaneCounters;
};

/**
 * Pure counter transition for registering a prompt in the serialized lane. The
 * promise tail itself remains a host concern; immediate streaming joins bypass
 * the lane without mutating it, while start/wait registrations always hold it.
 */
export function turnLaneBegin(
  lane: TurnLaneCounters | undefined,
  admission: TurnLaneAdmission,
): TurnLaneBeginPlan {
  if (admission === "immediate") {
    return lane ? { action: "join-immediate", lane: { ...lane } } : { action: "join-immediate" };
  }
  const next = {
    holders: (lane?.holders ?? 0) + 1,
    waiting: (lane?.waiting ?? 0) + (admission === "wait" ? 1 : 0),
  };
  return {
    action: admission === "wait" ? "wait-for-previous" : "start-now",
    lane: next,
  };
}

/** Pure counter transition after a waiting prompt observes the previous tail settle. */
export function turnLaneWaitingFinished(lane: TurnLaneCounters): TurnLaneCounters {
  return { ...lane, waiting: lane.waiting - 1 };
}

/** Pure counter/removal transition after a lane holder finishes its turn. */
export function turnLaneFinish(
  lane: TurnLaneCounters,
  sameEntry: boolean,
): { lane: TurnLaneCounters; remove: boolean } {
  const next = { ...lane, holders: lane.holders - 1 };
  return { lane: next, remove: next.holders === 0 && sameEntry };
}
