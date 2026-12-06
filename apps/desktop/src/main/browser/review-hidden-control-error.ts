export type HiddenViewFailureClassification = "proof_failed" | "infrastructure_inconclusive";

export class ReviewHiddenControlError extends Error {
  constructor(
    message: string,
    readonly classification: HiddenViewFailureClassification = "infrastructure_inconclusive",
  ) {
    super(message);
    this.name = "ReviewHiddenControlError";
    this.proofOutcome = classification;
  }

  readonly proofOutcome: HiddenViewFailureClassification;
}

export function infrastructureInconclusive(message: string): ReviewHiddenControlError {
  return new ReviewHiddenControlError(message, "infrastructure_inconclusive");
}
