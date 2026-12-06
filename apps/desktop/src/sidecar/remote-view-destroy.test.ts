import { describe, expect, it, vi } from "vitest";

import { chromiumManager } from "./chromium";
import { RemoteWebContentsView } from "./remote-view";

describe("RemoteWebContentsView.destroy", () => {
  it("does not mark the view destroyed while container removal remains unconfirmed", async () => {
    const closeTarget = vi
      .spyOn(chromiumManager, "closeTarget")
      .mockRejectedValueOnce(new Error("ambiguous removal"))
      .mockResolvedValueOnce(undefined);
    const view = new RemoteWebContentsView();
    (view as unknown as { targetId: string | null }).targetId = "target-1";

    await expect(view.destroy()).rejects.toThrow("ambiguous removal");
    expect(view.isDestroyed()).toBe(false);

    await expect(view.destroy()).resolves.toBeUndefined();
    expect(view.isDestroyed()).toBe(true);
    expect(closeTarget).toHaveBeenCalledTimes(2);
    closeTarget.mockRestore();
  });
});
