// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ContextItem, QueuedPromptItem } from "../../../../shared/contracts";
import { ComposerDock } from "./ComposerDock";
import { ComposerRail, ComposerRailReviewButton } from "./ComposerRail";
import { ContextToken } from "./ContextToken";
import { type QueuedPromptRow, queuedPromptRows } from "./composerChromeModel";
import { QueuedPromptStrip } from "./QueuedPromptStrip";

type Fixture = {
  version: number;
  classes: Record<string, string>;
  contextTokenCases: Array<{
    name: string;
    item: unknown;
    expected: { label: string; detail?: string; color?: string; removeLabel: string };
  }>;
  queueCases: Array<{
    name: string;
    items: QueuedPromptItem[];
    expected: QueuedPromptRow[] | null;
  }>;
};

const fixture = JSON.parse(
  readFileSync("ui-contracts/composer/composer-chrome.cases.json", "utf8"),
) as Fixture;
const classes = fixture.classes;

function classOf(element: Element | null | undefined): string | null {
  return element?.getAttribute("class") ?? null;
}

afterEach(cleanup);

describe("composer chrome shared fixture", () => {
  it("uses the supported fixture version", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.contextTokenCases) {
    it(`context token: ${testCase.name}`, () => {
      const { container } = render(
        <ContextToken item={testCase.item as ContextItem} onRemove={() => {}} />,
      );
      const root = container.firstElementChild;
      expect(classOf(root)).toBe(classes.contextToken);
      const content = root?.firstElementChild as HTMLElement;
      expect(classOf(content)).toBe(classes.tokenContent);
      expect(content.style.color || undefined).toBe(testCase.expected.color);
      const [icon, label, detail] = Array.from(content.children);
      expect(classOf(icon)).toBe(classes.tokenIcon);
      expect(classOf(label)).toBe(classes.tokenLabel);
      expect(label?.textContent).toBe(testCase.expected.label);
      expect(detail?.textContent).toBe(testCase.expected.detail);
      if (detail) expect(classOf(detail)).toBe(classes.tokenDetail);
      const remove = screen.getByRole("button");
      expect(classOf(remove)).toBe(classes.contextTokenRemove);
      expect(remove.getAttribute("aria-label")).toBe(testCase.expected.removeLabel);
      expect(remove.getAttribute("title")).toBe(testCase.expected.removeLabel);
      expect(remove.getAttribute("type")).toBe("button");
      expect(classOf(remove.querySelector("svg"))).toBe(classes.contextTokenRemoveIcon);
    });
  }

  for (const testCase of fixture.queueCases) {
    it(`queue: ${testCase.name}`, () => {
      expect(queuedPromptRows(testCase.items)).toEqual(testCase.expected);
      const { container } = render(
        <QueuedPromptStrip items={testCase.items} onRemove={() => {}} />,
      );
      if (!testCase.expected) {
        expect(container.innerHTML).toBe("");
        return;
      }
      const section = container.querySelector("section");
      expect(section?.getAttribute("aria-label")).toBe("Queued messages");
      expect(section?.getAttribute("data-slot")).toBe("message-queue");
      expect(classOf(section)).toBe(classes.queue);
      const rows = Array.from(container.querySelectorAll("ol > li"));
      expect(rows).toHaveLength(testCase.expected.length);
      testCase.expected.forEach((expected, index) => {
        const row = rows[index] as HTMLElement;
        expect(classOf(row)).toBe(classes.queueRow);
        const [reorder, preview, ...rest] = Array.from(row.children);
        expect(classOf(reorder)).toBe(classes.queueReorder);
        expect(reorder?.getAttribute("aria-label")).toBe(expected.reorderLabel);
        expect(reorder?.hasAttribute("disabled")).toBe(true);
        const [listIcon, grip] = Array.from(reorder?.querySelectorAll("svg") ?? []);
        expect(classOf(listIcon)).toBe(classes.queueReorderIcon);
        expect(classOf(grip)).toBe(classes.queueReorderGrip);
        expect(classOf(preview)).toBe(classes.queuePreview);
        expect(preview?.textContent).toBe(expected.content);
        const attachments = rest.length === 2 ? rest[0] : undefined;
        expect(attachments?.textContent).toBe(expected.attachmentsLabel);
        if (attachments) expect(classOf(attachments)).toBe(classes.queueAttachments);
        const actions = rest.at(-1);
        expect(classOf(actions)).toBe(classes.queueActions);
        const [remove, more] = Array.from(actions?.querySelectorAll("button") ?? []);
        expect(remove?.getAttribute("aria-label")).toBe(expected.removeLabel);
        expect(more?.getAttribute("aria-label")).toBe(expected.moreActionsLabel);
        expect(more?.getAttribute("aria-haspopup")).toBe("menu");
        expect(more?.getAttribute("aria-expanded")).toBe("false");
        for (const button of [remove, more]) {
          expect(classOf(button)).toBe(classes.queueIconButton);
          expect(button?.getAttribute("data-slot")).toBe("button");
        }
        expect(classOf(remove?.querySelector("svg"))).toBe(classes.queueTrashIcon);
        expect(classOf(more?.querySelector("svg"))).toBe(classes.queueMoreIcon);
      });
    });
  }

  it("dock classes with and without rails", () => {
    const { container, rerender } = render(
      <ComposerDock rails={<div>Rail</div>}>
        <div>Prompt</div>
      </ComposerDock>,
    );
    const dock = screen.getByTestId("composer-dock");
    expect(classOf(dock)).toBe(classes.dock);
    expect(dock.getAttribute("data-ui-surface")).toBe("raised");
    const [rails, input] = Array.from(dock.children);
    expect(classOf(rails)).toBe(classes.dockRails);
    expect(classOf(rails?.firstElementChild)).toBe(classes.dockRailStack);
    expect(classOf(input)).toBe(classes.dockInput);
    rerender(
      <ComposerDock>
        <div>Prompt</div>
      </ComposerDock>,
    );
    expect(container.querySelector(`[class="${classes.dockRails}"]`)).toBeNull();
    expect(screen.getByTestId("composer-dock").children).toHaveLength(1);
  });

  it("rail classes across collapsed, expanded, trailing and body states", () => {
    const { container, rerender } = render(
      <ComposerRail
        expanded={false}
        label="Changes"
        onExpandedChange={() => {}}
        trailing={<ComposerRailReviewButton onClick={() => {}} />}
      >
        <div>Body</div>
      </ComposerRail>,
    );
    const rail = container.firstElementChild;
    expect(classOf(rail)).toBe(classes.rail);
    const row = rail?.firstElementChild;
    expect(classOf(row)).toBe(classes.railRow);
    const toggle = row?.firstElementChild;
    expect(classOf(toggle)).toBe(classes.railToggle);
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle?.getAttribute("tabindex")).toBe("-1");
    expect(classOf(toggle?.querySelector("svg"))).toBe(classes.railChevron);
    expect(toggle?.querySelector("svg")?.hasAttribute("data-open")).toBe(false);
    expect(classOf(toggle?.querySelector("span"))).toBe(classes.railLabel);
    const trailing = row?.children[1];
    expect(classOf(trailing)).toBe(classes.railTrailing);
    const review = trailing?.firstElementChild;
    expect(classOf(review)).toBe(classes.railReview);
    expect(review?.getAttribute("title")).toBe("Review the diff in the inspector");
    expect(container.querySelector("[data-collapsible-motion]")).toBeNull();

    rerender(
      <ComposerRail expanded label="Changes" onExpandedChange={() => {}}>
        <div>Body</div>
      </ComposerRail>,
    );
    expect(container.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("svg")?.getAttribute("data-open")).toBe("");
    const collapsible = container.querySelector("[data-collapsible-motion]");
    expect(classOf(collapsible)).toBe(classes.railCollapsible);
    expect(classOf(collapsible?.firstElementChild?.firstElementChild)).toBe(classes.railBody);
    expect(rail?.firstElementChild?.children).toHaveLength(1);

    rerender(<ComposerRail expanded label="Changes" onExpandedChange={() => {}} />);
    expect(container.querySelector("[data-collapsible-motion]")).toBeNull();
  });
});
