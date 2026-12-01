/** Scroll and briefly highlight the rendered message behind a thread-summary point. */
export function jumpToMessageInContainer(root: HTMLElement, messageId: string): boolean {
  const target = Array.from(root.querySelectorAll<HTMLElement>("[data-message-id]")).find(
    (element) => element.dataset.messageId === messageId,
  );
  if (!target) return false;

  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  target.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
  target.setAttribute("data-summary-jump-target", "");
  window.setTimeout(() => {
    target.removeAttribute("data-summary-jump-target");
  }, 1600);
  return true;
}
