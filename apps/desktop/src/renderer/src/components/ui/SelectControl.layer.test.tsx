// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { SelectControl } from "./SelectControl";

const options = [
  { label: "Claude", value: "claude" },
  { label: "OpenAI", value: "openai" },
];

function zIndexClass(element: Element | null): number | undefined {
  const match = element?.className.toString().match(/(?:^|\s)z-(?:\[(\d+)\]|(\d+))(?:\s|$)/);
  return match ? Number(match[1] ?? match[2]) : undefined;
}

function renderSelect() {
  render(
    <SelectControl
      ariaLabel="Thinking levels"
      onValueChange={() => undefined}
      options={options}
      value="claude"
    />,
  );
  return screen.getByRole("combobox", { name: "Thinking levels" });
}

describe("SelectControl popup layer", () => {
  afterEach(cleanup);

  // Settings provider dialogs render on a z-50 fixed viewport; a portaled popup
  // without its own layer paints underneath it and looks like it never opened.
  it("stacks the opened popup above z-50 dialogs on click", async () => {
    const user = userEvent.setup();
    await user.click(renderSelect());

    const listbox = await screen.findByRole("listbox");
    expect(screen.getByRole("option", { name: "OpenAI" })).toBeTruthy();
    expect(zIndexClass(listbox.parentElement)).toBeGreaterThan(50);
  });

  it("stacks the opened popup above z-50 dialogs from the keyboard", async () => {
    const user = userEvent.setup();
    renderSelect().focus();
    await user.keyboard("{Enter}");

    const listbox = await screen.findByRole("listbox");
    expect(zIndexClass(listbox.parentElement)).toBeGreaterThan(50);
  });
});
