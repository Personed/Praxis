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
