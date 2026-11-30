import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CollapsibleMotionPreset, collapsibleMotionTransitions } from "./CollapsibleMotion";
import {
  imageThumbNaturalSize,
  imageViewerAlt,
  imageViewerDrawPoint,
  imageViewerExportSize,
  imageViewerSaveName,
  imageViewerStage,
} from "./ImageViewer";
import {
  morphingDialogIds,
  morphingDialogOpenChange,
  resolveMorphingDialogOpen,
} from "./MorphingDialog";
import {
  acquireNativeSurfaceLease,
  nativeSurfaceSuppressed,
  nativeSurfaceSyncAction,
  STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR,
} from "./nativeSurface";

type Size = { width: number; height: number };
type Rect = { left: number; top: number; width: number; height: number };
type Case = { name: string; kind: string; input: Record<string, unknown>; expected: unknown };
type Fixture = {
  version: number;
  floatTolerance: number;
  constants: { streamdownMermaidFullscreenSelector: string };
  cases: Case[];
};

function nativeSurfaceStates(ops: string[]): { count: number; suppressed: boolean }[] {
  let count = 0;
  const leases = new Map<string, () => void>();
  return ops.map((op) => {
    const [kind, lease = ""] = op.split(" ");
    if (kind === "acquire") {
      leases.set(
        lease,
        acquireNativeSurfaceLease((next) => {
          count = next(count);
        }),
      );
    } else {
      leases.get(lease)?.();
    }
    return { count, suppressed: nativeSurfaceSuppressed(count) };
  });
}

function actual({ kind, input }: Case): unknown {
  switch (kind) {
    case "collapsibleMotion":
      return collapsibleMotionTransitions(
        input.preset as CollapsibleMotionPreset,
        input.reduced as boolean,
      );
    case "imageViewerStage":
      return imageViewerStage(input.viewport as Size, input.natural as Size);
    case "imageViewerDrawPoint":
      return imageViewerDrawPoint(
        input.clientX as number,
        input.clientY as number,
        input.rect as Rect,
      );
    case "imageViewerExportSize":
      return imageViewerExportSize(input as Size);
    case "imageThumbNaturalSize":
      return imageThumbNaturalSize(
        input.naturalWidth as number,
        input.naturalHeight as number,
        input.clientWidth as number,
        input.clientHeight as number,
      );
    case "imageViewerAlt":
      return imageViewerAlt((input.alt as string | null) ?? undefined);
    case "imageViewerSaveName":
      return imageViewerSaveName(input.alt as string);
    case "morphingDialogIds":
      return morphingDialogIds(input.uniqueId as string);
    case "morphingDialogOpen": {
      const open = (input.open as boolean | null) ?? undefined;
      return {
        isOpen: resolveMorphingDialogOpen(open, input.uncontrolledOpen as boolean),
        change: morphingDialogOpenChange(open, input.next as boolean),
      };
    }
    case "nativeSurfaceLeases":
      return nativeSurfaceStates(input.ops as string[]);
    case "nativeSurfaceSync":
      return nativeSurfaceSyncAction(input.open as boolean, input.holding as boolean);
    default:
      throw new Error(`unknown kind ${kind}`);
  }
}

describe("ui primitives shared Rust contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/ui-primitives.cases.json"),
      "utf8",
    ),
  ) as Fixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
    expect(fixture.constants.streamdownMermaidFullscreenSelector).toBe(
      STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR,
    );
  });

  it.each(fixture.cases)("$name", (testCase) => {
    expect(actual(testCase)).toEqual(testCase.expected);
  });
});
