import type { ContextItem } from "../../../../shared/contracts";

export type DomExcerptHit = {
  text: string;
  locator?: string;
  rect: DOMRect;
};

/** Platform shortcut shown in the floating Add-to-Chat control. */
export function addToChatShortcut(platform: string): string {
  return /Mac|iPhone|iPad/.test(platform) ? "⌘L" : "Ctrl+L";
}

/** Collapse selection whitespace exactly as the DOM selection string is projected. */
export function normalizeExcerptText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Fixed-widget placement: 32px above the selection, clamped to the viewport. */
export function addToChatWidgetPosition(
  anchor: { left: number; top: number },
  viewportWidth: number,
): { left: number; top: number } {
  return {
    top: Math.max(8, anchor.top - 32),
    left: Math.min(Math.max(8, anchor.left), viewportWidth - 140),
  };
}

/** PDF / docx-preview page marker value → `p.N` locator. */
export function pageLocator(page: string | null | undefined): string | undefined {
  return page ? `p.${page}` : undefined;
}

export type DomExcerptChromeOptions = {
  getPath(): string;
  getOnAdd(): ((item: Extract<ContextItem, { type: "excerpt" }>) => void) | undefined;
  /** Optional locator from the selection anchor (e.g. PDF `data-page` → `p.3`). */
  locatorFromAnchor?(anchor: Element): string | undefined;
};

/** Floating Add-to-Chat control shared by selection and PDF rect excerpt. */
export function createAddToChatWidget(): HTMLButtonElement {
  const shortcut = addToChatShortcut(typeof navigator !== "undefined" ? navigator.platform : "");
  const widget = document.createElement("button");
  widget.type = "button";
  widget.className = "modus-add-to-chat";
  widget.innerHTML = `<span class="label">Add to Chat</span><span class="hint">${shortcut}</span>`;
  widget.style.display = "none";
  widget.style.position = "fixed";
  widget.style.zIndex = "60";
  document.body.appendChild(widget);
  return widget;
}

export function placeAddToChatWidget(
  widget: HTMLButtonElement,
  anchor: { left: number; top: number },
): void {
  widget.style.display = "inline-flex";
  const position = addToChatWidgetPosition(anchor, window.innerWidth);
  widget.style.top = `${position.top}px`;
  widget.style.left = `${position.left}px`;
}

/** Resolve a non-empty text selection that lives inside `host`. */
export function selectionHitInsideHost(
  host: HTMLElement,
  locatorFromAnchor?: (anchor: Element) => string | undefined,
): DomExcerptHit | undefined {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    return undefined;
  }
  const range = sel.getRangeAt(0);
  const anchor =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement;
  if (!anchor || !host.contains(anchor)) {
    return undefined;
  }
  const text = normalizeExcerptText(sel.toString());
  if (!text) {
    return undefined;
  }
  const locator = locatorFromAnchor?.(anchor);
  return {
    text,
    ...(locator ? { locator } : {}),
    rect: range.getBoundingClientRect(),
  };
}

/**
 * Shared “Add to Chat” chrome for DOM-selectable previews (markdown, docx).
 * Appearance is native ::selection — no fused-band repaint.
 */
export function attachDomExcerptChrome(
  host: HTMLElement,
  options: DomExcerptChromeOptions,
): () => void {
  let pointerSelecting = false;
  const { getPath, getOnAdd, locatorFromAnchor } = options;

  host.classList.add("preview-excerpt-host");
  const widget = createAddToChatWidget();

  const hit = (): DomExcerptHit | undefined => selectionHitInsideHost(host, locatorFromAnchor);

  const syncWidget = (): void => {
    const current = hit();
    if (!current || pointerSelecting || !getOnAdd()) {
      widget.style.display = "none";
      return;
    }
    placeAddToChatWidget(widget, current.rect);
  };

  const emitAdd = (): void => {
    const current = hit();
    const add = getOnAdd();
    if (!current || !add) return;
    add({
      type: "excerpt",
      path: getPath(),
      text: current.text,
      ...(current.locator ? { locator: current.locator } : {}),
    });
  };

  const onWidgetMouseDown = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    emitAdd();
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (event.button === 0) {
      pointerSelecting = true;
      widget.style.display = "none";
    }
  };
  const onPointerUp = (): void => {
    pointerSelecting = false;
    syncWidget();
  };
  const onSelectionChange = (): void => {
    if (!pointerSelecting) syncWidget();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "l") {
      if (!hit() || !getOnAdd()) return;
      event.preventDefault();
      emitAdd();
    }
  };
  const onScrollOrResize = (): void => {
    if (!pointerSelecting) syncWidget();
  };

  widget.addEventListener("mousedown", onWidgetMouseDown);
  host.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointerup", onPointerUp);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("keydown", onKeyDown);
  host.addEventListener("scroll", onScrollOrResize, { passive: true });
  window.addEventListener("scroll", onScrollOrResize, { passive: true, capture: true });
  window.addEventListener("resize", onScrollOrResize);

  return () => {
    widget.removeEventListener("mousedown", onWidgetMouseDown);
    host.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("selectionchange", onSelectionChange);
    window.removeEventListener("keydown", onKeyDown);
    host.removeEventListener("scroll", onScrollOrResize);
    window.removeEventListener("scroll", onScrollOrResize, true);
    window.removeEventListener("resize", onScrollOrResize);
    host.classList.remove("preview-excerpt-host");
    widget.remove();
  };
}

/** PDF / docx-preview page markers → `p.N` locator. */
export function pageLocatorFromAnchor(anchor: Element): string | undefined {
  const page = anchor.closest("[data-page]")?.getAttribute("data-page");
  return pageLocator(page);
}
