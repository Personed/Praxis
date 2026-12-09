// Compatibility re-export: the canonical implementation is shared with the
// packaged review smoke so both use the same REV-017 matching engine.
export {
  evaluateFixtureOutcome,
  matchFindingsToOracle,
  scoreFindingAgainstRegion,
} from "../src/main/agent/rev017-evaluation.ts";
