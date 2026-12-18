import { config } from "zod/v4/core";

// Set this before any renderer schemas load. Zod's default JIT probe calls
// new Function(), which violates the renderer's script-src policy.
config({ jitless: true });
