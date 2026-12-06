export const hiddenViewVisualMarkerLayout = Object.freeze({
  x: 0,
  y: 0,
  cellWidth: 8,
  cellHeight: 8,
  magicBits: "1010011110001100",
  markerBits: 32,
});

export function hiddenViewMarkerBits(frameMarker) {
  if (!Number.isInteger(frameMarker) || frameMarker < 0 || frameMarker > 0xffffffff)
    throw new Error("frameMarker must be a uint32");
  return (
    hiddenViewVisualMarkerLayout.magicBits +
    frameMarker.toString(2).padStart(hiddenViewVisualMarkerLayout.markerBits, "0")
  );
}

export function renderHiddenViewMarkerTo2D(context, frameMarker) {
  const layout = hiddenViewVisualMarkerLayout;
  const bits = hiddenViewMarkerBits(frameMarker);
  for (const [index, bit] of [...bits].entries()) {
    context.fillStyle = bit === "1" ? "#ffffff" : "#000000";
    context.fillRect(
      layout.x + index * layout.cellWidth,
      layout.y,
      layout.cellWidth,
      layout.cellHeight,
    );
  }
}

export function installHiddenViewMarkerFixture(windowObject = globalThis) {
  const documentObject = windowObject.document;
  if (!documentObject) throw new Error("marker fixture requires a document");
  const canvas = documentObject.getElementById("hidden-view-marker");
  if (!(canvas instanceof windowObject.HTMLCanvasElement))
    throw new Error("hidden-view-marker canvas missing");
  const context = canvas.getContext("2d", { alpha: false });
  let currentMarker = 0;
  const render = (frameMarker) => {
    if (!Number.isInteger(frameMarker) || frameMarker < 0 || frameMarker > 0xffffffff)
      throw new Error("frameMarker must be a uint32");
    currentMarker = frameMarker;
    context.fillStyle = "#000000";
    context.fillRect(0, 0, canvas.width, canvas.height);
    renderHiddenViewMarkerTo2D(context, frameMarker);
    const detail = documentObject.getElementById("marker-detail");
    if (detail) {
      detail.textContent = `hidden-view frame marker ${frameMarker}`;
      detail.style.backgroundColor = frameMarker % 2 === 0 ? "#103050" : "#301050";
    }
    return currentMarker;
  };
  windowObject.setHiddenViewFrameMarker = render;
  windowObject.hiddenViewMarkerFrameMarker = () => currentMarker;
  render(0);
  return render;
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  installHiddenViewMarkerFixture(window);
}
