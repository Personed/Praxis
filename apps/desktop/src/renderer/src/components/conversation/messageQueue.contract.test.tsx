// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageWithHeader } from "./c-message-3";
import { MessageQueue, type QueuedMessage } from "./message-queue";
import {
  MESSAGE_QUEUE_EMPTY_LABEL,
  type MessageQueueRow,
  messageQueueRows,
  moveQueuedMessage,
} from "./messageQueueModel";

type Fixture = {
  version: number;
  classes: Record<string, string>;
  emptyLabel: string;
  rowCases: Array<{ name: string; items: QueuedMessage[]; expected: MessageQueueRow[] }>;
  moveCases: Array<{
    name: string;
    ids: string[];
    index: number;
    direction: number;
    expected: string[] | null;
  }>;
  withHeaderCases: Array<{
    name: string;
    props: { align?: "start" | "end"; author: string; time?: string; footer?: string; id?: string };
    children: string;
    html: string;
  }>;
};

const fixture = JSON.parse(
  readFileSync("ui-contracts/composer/message-queue.cases.json", "utf8"),
) as Fixture;
const classes = fixture.classes;

function classOf(element: Element | null | undefined): string | null {
  return element?.getAttribute("class") ?? null;
}

afterEach(cleanup);

describe("message queue shared fixture", () => {
  it("uses the supported fixture version and empty copy", () => {
    expect(fixture.version).toBe(1);
    expect(MESSAGE_QUEUE_EMPTY_LABEL).toBe(fixture.emptyLabel);
  });

  for (const testCase of fixture.moveCases) {
    it(`move: ${testCase.name}`, () => {
      expect(moveQueuedMessage(testCase.ids, testCase.index, testCase.direction)).toEqual(
        testCase.expected,
      );
    });
  }

  for (const testCase of fixture.rowCases) {
    it(`rows: ${testCase.name}`, () => {
      expect(messageQueueRows(testCase.items)).toEqual(testCase.expected);
      render(
        <MessageQueue
          items={testCase.items}
          onRemove={() => {}}
          onSendNow={() => {}}
          onMoveToTop={() => {}}
          onReorder={() => {}}
        />,
      );
      const section = screen.getByRole("region", { name: "Queued messages" });
      const empty = section.querySelector(":scope > p");
      if (!testCase.expected.length) {
        expect(classOf(empty)).toBe(classes.empty);
        expect(empty?.textContent).toBe(fixture.emptyLabel);
      } else {
        expect(empty).toBeNull();
      }
      const rows = Array.from(section.querySelectorAll("ol > li"));
      expect(rows).toHaveLength(testCase.expected.length);
      testCase.expected.forEach((expected, index) => {
        const row = rows[index] as HTMLElement;
        const reorder = row.querySelector("button");
        expect(reorder?.getAttribute("aria-label")).toBe(expected.reorderLabel);
        expect(reorder?.hasAttribute("disabled")).toBe(false);
        const [listIcon, grip] = Array.from(reorder?.querySelectorAll("svg") ?? []);
        expect(classOf(listIcon)).toBe(classes.reorderIconEnabled);
        expect(classOf(grip)).toBe(classes.reorderGripEnabled);
        expect(row.querySelector("p")?.textContent).toBe(expected.content);
        const attachments = row.querySelector(":scope > span");
        expect(attachments?.textContent ?? undefined).toBe(expected.attachmentsLabel);
        const [send, remove, more] = Array.from(
          row.querySelectorAll(":scope > div > button"),
        ) as HTMLButtonElement[];
        expect(classOf(send)).toBe(classes.sendNowButton);
        expect(send?.textContent).toBe(expected.sendLabel);
        expect(send?.disabled).toBe(expected.sending);
        expect(send?.hasAttribute("data-disabled")).toBe(expected.sending);
        expect(classOf(send?.querySelector("svg"))).toBe(classes.sendNowIcon);
        expect(remove?.getAttribute("aria-label")).toBe(expected.removeLabel);
        expect(more?.getAttribute("aria-label")).toBe(expected.moreActionsLabel);
      });
    });
  }

  it("keyboard reorder swaps with the neighbour and ignores edges", () => {
    const items: QueuedMessage[] = [
      { id: "a", content: "First" },
      { id: "b", content: "Second" },
    ];
    const onReorder = vi.fn();
    render(<MessageQueue items={items} onReorder={onReorder} />);
    fireEvent.keyDown(screen.getByLabelText("Reorder message: First"), { key: "ArrowUp" });
    expect(onReorder).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText("Reorder message: First"), { key: "ArrowDown" });
    expect(onReorder).toHaveBeenCalledWith([items[1], items[0]]);
  });

  it.each(fixture.withHeaderCases)("MessageWithHeader $name matches the fixture", (testCase) => {
    const { footer, ...props } = testCase.props;
    const html = renderToStaticMarkup(
      <MessageWithHeader {...props} footer={footer ? <span>{footer}</span> : undefined}>
        {testCase.children}
      </MessageWithHeader>,
    );
    expect(html).toBe(testCase.html);
  });

  it("MessageWithHeader keeps the conversation content/footer classes", () => {
    const { container } = render(
      <MessageWithHeader align="end" author="Ana" time="10:42" footer={<span>Seen</span>}>
        Hi
      </MessageWithHeader>,
    );
    expect(classOf(container.querySelector('[data-slot="message-content"]'))).toBe(
      classes.withHeaderMessageContent,
    );
    expect(classOf(container.querySelector('[data-slot="message-footer"]'))).toBe(
      classes.withHeaderMessageFooter,
    );
  });
});
