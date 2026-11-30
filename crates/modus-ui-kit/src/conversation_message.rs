//! Controlled chat message primitives matching `components/ui/c-message-3.tsx`
//! and `components/ui/c-message-3-utils/{message,bubble}.tsx`, plus the
//! `MessageWithHeader` leaf of `components/conversation/c-message-3.tsx`
//! (whose `bubble.tsx` is identical; only `MessageContent`/`MessageFooter`
//! classes differ in `conversation/message.tsx`).
//!
//! These are static layout leaves: they own the `data-slot`/`data-align`/
//! `data-variant`/`data-side` structure, the Tailwind class contracts, and the
//! author/time/status header, bubble, and footer composition. Arbitrary
//! extra attributes (`id`, `role`, `tabindex`, `aria-*`, `data-*`, `class`)
//! are spread onto the root element like React's `...props`.
//!
//! Host-bound limits: caller `class` strings are appended, not conflict-merged
//! like `cn`/tailwind-merge (the one merge the React `ConversationMessage`
//! relies on, the full-width bubble override, is precomputed here);
//! `BubbleContent asChild` (Radix `Slot`) has no Dioxus equivalent, so hosts
//! render their own element with [`BUBBLE_CONTENT_CLASS`]; and keyboard
//! activation policy (for example `MessageBlock` opening the editor on
//! Enter/Space only when the event target is the bubble itself) stays with
//! the feature, which receives the raw click/keydown events.

use dioxus::prelude::*;

use crate::joined_class;

/// Side a message (and its bubble) aligns to.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum MessageAlign {
    #[default]
    Start,
    End,
}

impl MessageAlign {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::End => "end",
        }
    }
}

/// `bubbleVariants` tone.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum BubbleVariant {
    #[default]
    Default,
    Secondary,
    Muted,
    Tinted,
    Outline,
    Ghost,
    Destructive,
}

impl BubbleVariant {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Secondary => "secondary",
            Self::Muted => "muted",
            Self::Tinted => "tinted",
            Self::Outline => "outline",
            Self::Ghost => "ghost",
            Self::Destructive => "destructive",
        }
    }

    pub fn class(self) -> &'static str {
        match self {
            Self::Default => {
                "*:data-[slot=bubble-content]:bg-primary *:data-[slot=bubble-content]:text-primary-foreground [&>[data-slot=bubble-content]:is(button,a):hover]:bg-primary/80"
            }
            Self::Secondary => {
                "*:data-[slot=bubble-content]:bg-secondary *:data-[slot=bubble-content]:text-secondary-foreground [&>[data-slot=bubble-content]:is(button,a):hover]:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)]"
            }
            Self::Muted => {
                "*:data-[slot=bubble-content]:bg-muted [&>[data-slot=bubble-content]:is(button,a):hover]:bg-[color-mix(in_oklch,var(--muted),var(--foreground)_5%)]"
            }
            Self::Tinted => {
                "*:data-[slot=bubble-content]:bg-[oklch(from_var(--primary)_0.93_calc(c*0.4)_h)] *:data-[slot=bubble-content]:text-foreground dark:*:data-[slot=bubble-content]:bg-[oklch(from_var(--primary)_0.3_calc(c*0.4)_h)] [&>[data-slot=bubble-content]:is(button,a):hover]:bg-[oklch(from_var(--primary)_0.88_calc(c*0.5)_h)] dark:[&>[data-slot=bubble-content]:is(button,a):hover]:bg-[oklch(from_var(--primary)_0.35_calc(c*0.5)_h)]"
            }
            Self::Outline => {
                "*:data-[slot=bubble-content]:border-border *:data-[slot=bubble-content]:bg-background [&>[data-slot=bubble-content]:is(button,a):hover]:bg-muted [&>[data-slot=bubble-content]:is(button,a):hover]:text-foreground dark:[&>[data-slot=bubble-content]:is(button,a):hover]:bg-input/30"
            }
            Self::Ghost => {
                "border-none *:data-[slot=bubble-content]:rounded-none *:data-[slot=bubble-content]:bg-transparent *:data-[slot=bubble-content]:p-0 [&>[data-slot=bubble-content]:is(button,a):hover]:bg-muted [&>[data-slot=bubble-content]:is(button,a):hover]:text-foreground dark:[&>[data-slot=bubble-content]:is(button,a):hover]:bg-muted/50"
            }
            Self::Destructive => {
                "*:data-[slot=bubble-content]:bg-destructive/10 *:data-[slot=bubble-content]:text-destructive dark:*:data-[slot=bubble-content]:bg-destructive/20 [&>[data-slot=bubble-content]:is(button,a):hover]:bg-destructive/20 dark:[&>[data-slot=bubble-content]:is(button,a):hover]:bg-destructive/30"
            }
        }
    }
}

/// Edge a `BubbleReactions` badge hangs off.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum BubbleReactionsSide {
    Top,
    #[default]
    Bottom,
}

impl BubbleReactionsSide {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Bottom => "bottom",
        }
    }
}

pub const MESSAGE_GROUP_CLASS: &str = "flex min-w-0 flex-col gap-2";
pub const MESSAGE_CLASS: &str =
    "group/message relative flex w-full min-w-0 gap-2 text-sm data-[align=end]:flex-row-reverse";
pub const MESSAGE_AVATAR_CLASS: &str = "flex w-fit min-w-8 shrink-0 items-center justify-center self-end overflow-hidden rounded-full bg-muted group-has-data-[slot=message-footer]/message:-translate-y-8";
pub const MESSAGE_CONTENT_CLASS: &str = "flex w-full min-w-0 flex-col gap-2.5 wrap-break-word";
pub const MESSAGE_HEADER_CLASS: &str = "flex max-w-full min-w-0 items-center px-3 text-xs font-medium text-muted-foreground group-has-data-[variant=ghost]/message:px-0";
pub const MESSAGE_FOOTER_CLASS: &str = "flex max-w-full min-w-0 items-center px-3 text-xs font-medium text-muted-foreground group-has-data-[variant=ghost]/message:px-0 group-data-[align=end]/message:self-end group-data-[align=end]/message:justify-end";
pub const BUBBLE_GROUP_CLASS: &str = "flex min-w-0 flex-col gap-2";
pub const BUBBLE_CLASS: &str = "group/bubble relative flex w-fit max-w-[80%] min-w-0 flex-col gap-1 group-data-[align=end]/message:self-end data-[align=end]:self-end data-[variant=ghost]:max-w-full";
pub const BUBBLE_CONTENT_CLASS: &str = "w-fit max-w-full min-w-0 overflow-hidden rounded-xl border border-transparent px-3 py-2 text-sm leading-relaxed wrap-break-word group-data-[align=end]/bubble:self-end [button]:text-left [button,a]:transition-colors [button,a]:outline-none [button,a]:focus-visible:border-ring [button,a]:focus-visible:ring-3 [button,a]:focus-visible:ring-ring/50";
const BUBBLE_REACTIONS_CLASS: &str = "absolute z-10 flex w-fit shrink-0 items-center justify-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-sm ring-3 ring-card has-[button]:p-0";
const META_DOT_CLASS: &str = "bg-muted-foreground/40 size-1 shrink-0 rounded-full";

// `cn(bubbleVariants(...), "w-full max-w-full")` and
// `cn(BUBBLE_CONTENT_CLASS, "w-full overflow-visible")` as tailwind-merge
// resolves them for `ConversationMessage`.
const CONVERSATION_BUBBLE_CLASS: &str = "group/bubble relative flex min-w-0 flex-col gap-1 group-data-[align=end]/message:self-end data-[align=end]:self-end data-[variant=ghost]:max-w-full";
const CONVERSATION_BUBBLE_CONTENT_CLASS: &str = "max-w-full min-w-0 rounded-xl border border-transparent px-3 py-2 text-sm leading-relaxed wrap-break-word group-data-[align=end]/bubble:self-end [button]:text-left [button,a]:transition-colors [button,a]:outline-none [button,a]:focus-visible:border-ring [button,a]:focus-visible:ring-3 [button,a]:focus-visible:ring-ring/50 w-full overflow-visible";

fn class_with(base: &str, class: Option<&str>) -> String {
    joined_class([base, class.unwrap_or("")])
}

fn click_forwarder(handler: Option<EventHandler<MouseEvent>>) -> impl FnMut(MouseEvent) {
    move |event| {
        if let Some(handler) = handler {
            handler.call(event);
        }
    }
}

fn keydown_forwarder(handler: Option<EventHandler<KeyboardEvent>>) -> impl FnMut(KeyboardEvent) {
    move |event| {
        if let Some(handler) = handler {
            handler.call(event);
        }
    }
}

/// Vertical stack of messages (`MessageGroup`).
#[component]
pub fn MessageGroup(
    children: Element,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        div {
            "data-slot": "message-group",
            class: class_with(MESSAGE_GROUP_CLASS, class.as_deref()),
            ..attributes,
            {children}
        }
    }
}

/// Message row (`Message`); `align: End` reverses the row for outgoing messages.
#[component]
pub fn Message(
    children: Element,
    align: Option<MessageAlign>,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    let align = align.unwrap_or_default();
    rsx! {
        div {
            "data-slot": "message",
            "data-align": align.as_str(),
            class: class_with(MESSAGE_CLASS, class.as_deref()),
            ..attributes,
            {children}
        }
    }
}

/// Round avatar slot that lifts above a sibling footer (`MessageAvatar`).
#[component]
pub fn MessageAvatar(
    children: Element,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        div {
            "data-slot": "message-avatar",
            class: class_with(MESSAGE_AVATAR_CLASS, class.as_deref()),
            ..attributes,
            {children}
        }
    }
}

/// Header/bubble/footer column (`MessageContent`).
#[component]
pub fn MessageContent(
    children: Element,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        div {
            "data-slot": "message-content",
            class: class_with(MESSAGE_CONTENT_CLASS, class.as_deref()),
            ..attributes,
            {children}
        }
    }
}

/// Author/meta line above the bubble (`MessageHeader`).
#[component]
pub fn MessageHeader(
    children: Element,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        div {
            "data-slot": "message-header",
            class: class_with(MESSAGE_HEADER_CLASS, class.as_deref()),
            ..attributes,
            {children}
        }
    }
}

/// Meta line below the bubble, end-aligned for outgoing messages (`MessageFooter`).
#[component]
pub fn MessageFooter(
    children: Element,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        div {
            "data-slot": "message-footer",
            class: class_with(MESSAGE_FOOTER_CLASS, class.as_deref()),
            ..attributes,
            {children}
        }
    }
}

/// Vertical stack of bubbles (`BubbleGroup`).
#[component]
pub fn BubbleGroup(
    children: Element,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        div {
            "data-slot": "bubble-group",
            class: class_with(BUBBLE_GROUP_CLASS, class.as_deref()),
            ..attributes,
            {children}
        }
    }
}

/// Bubble frame carrying tone and alignment (`Bubble`).
#[component]
pub fn Bubble(
    children: Element,
    variant: Option<BubbleVariant>,
    align: Option<MessageAlign>,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    let variant = variant.unwrap_or_default();
    let align = align.unwrap_or_default();
    rsx! {
        div {
            "data-slot": "bubble",
            "data-variant": variant.as_str(),
            "data-align": align.as_str(),
            class: joined_class([BUBBLE_CLASS, variant.class(), class.as_deref().unwrap_or("")]),
            ..attributes,
            {children}
        }
    }
}

/// Bubble surface (`BubbleContent`). `role`, `tabindex`, and `aria-label`
/// pass through as attributes; click/keydown events are forwarded raw.
#[component]
pub fn BubbleContent(
    children: Element,
    class: Option<String>,
    onclick: Option<EventHandler<MouseEvent>>,
    onkeydown: Option<EventHandler<KeyboardEvent>>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        div {
            "data-slot": "bubble-content",
            class: class_with(BUBBLE_CONTENT_CLASS, class.as_deref()),
            onclick: click_forwarder(onclick),
            onkeydown: keydown_forwarder(onkeydown),
            ..attributes,
            {children}
        }
    }
}

/// Reaction badge pinned to a bubble edge (`BubbleReactions`).
#[component]
pub fn BubbleReactions(
    children: Element,
    side: Option<BubbleReactionsSide>,
    align: Option<MessageAlign>,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    let side = side.unwrap_or_default();
    let align = align.unwrap_or(MessageAlign::End);
    let side_class = match side {
        BubbleReactionsSide::Top => "top-0 -translate-y-3/4",
        BubbleReactionsSide::Bottom => "bottom-0 translate-y-3/4",
    };
    let align_class = match align {
        MessageAlign::Start => "left-3",
        MessageAlign::End => "right-3",
    };
    rsx! {
        div {
            "data-slot": "bubble-reactions",
            "data-align": align.as_str(),
            "data-side": side.as_str(),
            class: joined_class([
                BUBBLE_REACTIONS_CLASS,
                side_class,
                align_class,
                class.as_deref().unwrap_or(""),
            ]),
            ..attributes,
            {children}
        }
    }
}

/// Composed chat message (`ConversationMessage` in `c-message-3.tsx`).
///
/// The header renders only with a non-empty `author`; it shows a decorative
/// dot plus `status` (which replaces the time) or the tabular `time`.
/// Outgoing (`End`) bubbles use the `default` tone, incoming ones `muted`.
/// `bubble_role`/`bubble_tabindex`/`bubble_label` and the bubble event
/// handlers mirror React's `bubbleProps` (for example the editable user
/// bubble in `MessageBlock`). Extra attributes go on the `Message` root.
#[component]
pub fn ConversationMessage(
    children: Element,
    align: Option<MessageAlign>,
    author: Option<String>,
    time: Option<String>,
    status: Option<Element>,
    footer: Option<Element>,
    class: Option<String>,
    bubble_role: Option<String>,
    bubble_tabindex: Option<i32>,
    bubble_label: Option<String>,
    on_bubble_click: Option<EventHandler<MouseEvent>>,
    on_bubble_keydown: Option<EventHandler<KeyboardEvent>>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    let align = align.unwrap_or_default();
    let variant = match align {
        MessageAlign::End => BubbleVariant::Default,
        MessageAlign::Start => BubbleVariant::Muted,
    };
    let author = author.filter(|author| !author.is_empty());
    let time = time.filter(|time| !time.is_empty());
    let meta = match (status, time) {
        (Some(status), _) => Some(status),
        (None, Some(time)) => Some(rsx! {
            span { class: "tabular-nums", "{time}" }
        }),
        (None, None) => None,
    };
    rsx! {
        div {
            "data-slot": "message",
            "data-align": align.as_str(),
            class: class_with(MESSAGE_CLASS, class.as_deref()),
            ..attributes,
            div { "data-slot": "message-content", class: MESSAGE_CONTENT_CLASS,
                if let Some(author) = author {
                    div {
                        "data-slot": "message-header",
                        class: joined_class([MESSAGE_HEADER_CLASS, "gap-1.5"]),
                        "{author}"
                        if let Some(meta) = meta {
                            span { "aria-hidden": "true", class: META_DOT_CLASS }
                            {meta}
                        }
                    }
                }
                div {
                    "data-slot": "bubble",
                    "data-variant": variant.as_str(),
                    "data-align": align.as_str(),
                    class: joined_class([CONVERSATION_BUBBLE_CLASS, variant.class(), "w-full max-w-full"]),
                    div {
                        "data-slot": "bubble-content",
                        class: CONVERSATION_BUBBLE_CONTENT_CLASS,
                        role: bubble_role,
                        tabindex: bubble_tabindex.map(|index| index.to_string()),
                        "aria-label": bubble_label,
                        onclick: click_forwarder(on_bubble_click),
                        onkeydown: keydown_forwarder(on_bubble_keydown),
                        {children}
                    }
                }
                if let Some(footer) = footer {
                    div { "data-slot": "message-footer", class: MESSAGE_FOOTER_CLASS, {footer} }
                }
            }
        }
    }
}

// `components/conversation/message.tsx` variants of `MessageContent` and
// `MessageFooter` used by `MessageWithHeader`.
const WITH_HEADER_MESSAGE_CONTENT_CLASS: &str = "flex w-full min-w-0 flex-col gap-2.5 wrap-break-word group-data-[align=end]/message:*:data-slot:self-end";
const WITH_HEADER_MESSAGE_FOOTER_CLASS: &str = "flex max-w-full min-w-0 items-center px-3 text-xs font-medium text-muted-foreground group-has-data-[variant=ghost]/message:px-0 group-data-[align=end]/message:justify-end";

/// Header-first message (`MessageWithHeader` in
/// `components/conversation/c-message-3.tsx`).
///
/// Always renders the author header (the dot and tabular time only with a
/// non-empty `time`) and a full-width `muted` bubble on both sides; the
/// footer renders only when provided. Extra attributes go on the root.
#[component]
pub fn MessageWithHeader(
    children: Element,
    author: String,
    align: Option<MessageAlign>,
    time: Option<String>,
    footer: Option<Element>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    let align = align.unwrap_or_default();
    let variant = BubbleVariant::Muted;
    let time = time.filter(|time| !time.is_empty());
    rsx! {
        div {
            "data-slot": "message",
            "data-align": align.as_str(),
            class: MESSAGE_CLASS,
            ..attributes,
            div { "data-slot": "message-content", class: WITH_HEADER_MESSAGE_CONTENT_CLASS,
                div {
                    "data-slot": "message-header",
                    class: joined_class([MESSAGE_HEADER_CLASS, "gap-1.5"]),
                    "{author}"
                    if let Some(time) = time {
                        span { "aria-hidden": "true", class: META_DOT_CLASS }
                        span { class: "tabular-nums", "{time}" }
                    }
                }
                div {
                    "data-slot": "bubble",
                    "data-variant": variant.as_str(),
                    "data-align": align.as_str(),
                    class: joined_class([CONVERSATION_BUBBLE_CLASS, variant.class(), "w-full max-w-full"]),
                    div {
                        "data-slot": "bubble-content",
                        class: CONVERSATION_BUBBLE_CONTENT_CLASS,
                        {children}
                    }
                }
                if let Some(footer) = footer {
                    div { "data-slot": "message-footer", class: WITH_HEADER_MESSAGE_FOOTER_CLASS, {footer} }
                }
            }
        }
    }
}
