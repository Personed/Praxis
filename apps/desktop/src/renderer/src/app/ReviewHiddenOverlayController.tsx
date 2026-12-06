import { useEffect, useRef, useState } from "react";
import type { ReviewHiddenOverlayControl } from "../../../preload/types";
import {
  useNativeSurfaceSuppressed,
  useSuppressNativeSurface,
} from "../components/ui/nativeSurface";

function ReviewHiddenOverlaySurface({ controlId }: { controlId: string }) {
  useSuppressNativeSurface();
  return (
    <div
      aria-hidden="true"
      data-review-hidden-overlay={controlId}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "rgba(0, 0, 0, 0.28)",
        pointerEvents: "none",
      }}
    />
  );
}

/** Hidden-view probe control surface. It exists only when explicitly commanded
 * by the main-process driver and reports the factual post-layout DOM/native
 * suppression state back for independent confirmation. */
export function ReviewHiddenOverlayController() {
  const [control, setControl] = useState<ReviewHiddenOverlayControl | null>(null);
  const suppressed = useNativeSurfaceSuppressed();
  const reportedRef = useRef<string | undefined>(undefined);

  useEffect(() => window.modus.reviewHiddenOverlay.onControl(setControl), []);

  useEffect(() => {
    if (!control) return;
    const overlayPresent = Boolean(
      document.querySelector(`[data-review-hidden-overlay="${control.controlId}"]`),
    );
    const confirmed = control.active
      ? overlayPresent && suppressed
      : !overlayPresent && !suppressed;
    const reportKey = `${control.controlId}:${control.active}`;
    if (!confirmed || reportedRef.current === reportKey) return;
    reportedRef.current = reportKey;
    void window.modus.reviewHiddenOverlay.report({
      controlId: control.controlId,
      active: control.active,
      overlayPresent,
      suppressed,
    });
  }, [control, suppressed]);

  if (!control?.active) return null;
  return <ReviewHiddenOverlaySurface controlId={control.controlId} />;
}
