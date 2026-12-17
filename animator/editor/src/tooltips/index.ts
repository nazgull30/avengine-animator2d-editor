import { describe } from "./content";
import { formatBinding, shortcutBindings, type ShortcutId } from "../shortcuts";
import "./tooltips.css";

const liveShortcuts: Record<string, ShortcutId> = {
  Help: "help",
  Undo: "undo",
  Redo: "redo",
  Play: "playPause",
  Pause: "playPause",
  "Previous frame": "frameBack",
  "Next frame": "frameForward",
};

function initialLanguage() {
  const current = document.documentElement.dataset.helpLanguage;
  if (current === "ru" || current === "en") return current;
  try {
    return localStorage.getItem("avengine.animator.help.language") === "ru"
      ? "ru"
      : "en";
  } catch {
    return "en";
  }
}

export function installTooltips(root: HTMLElement) {
  let language = initialLanguage();
  const tip = document.createElement("div");
  tip.className = "animatorHint";
  tip.id = "animator-button-hint";
  tip.setAttribute("role", "tooltip");
  // Manual popovers are non-modal and escape scrolling panes and dialog bounds.
  tip.popover = "manual";
  const heading = document.createElement("div");
  heading.lang = "en";
  const label = document.createElement("strong");
  const shortcut = document.createElement("kbd");
  const copy = document.createElement("div");
  heading.append(label, shortcut);
  tip.append(heading, copy);

  let active: HTMLButtonElement | undefined;
  let hovered: HTMLButtonElement | undefined;
  let savedTitle = "";
  let timer = 0;
  let leaveTimer = 0;
  let keyboard = true;
  const titles = new MutationObserver(() => {
    if (hovered?.title) suppress(hovered);
  });
  const observer = new MutationObserver(() => {
    if (active && !active.isConnected) hide();
    else if (active && tip.isConnected) show();
  });

  function suppress(button?: HTMLButtonElement) {
    // Leave the native title intact outside hover (including after dismissal
    // once the pointer exits). React may replace it in place, e.g. Play → Pause.
    if (
      hovered &&
      hovered !== button &&
      savedTitle &&
      !hovered.hasAttribute("title")
    ) {
      hovered.title = savedTitle;
    }
    if (button !== hovered) {
      titles.disconnect();
      savedTitle = "";
      if (button) titles.observe(button, { attributeFilter: ["title"] });
    }
    hovered = button;
    if (button?.title) {
      savedTitle = button.title;
      button.removeAttribute("title");
    }
  }

  function hide() {
    clearTimeout(timer);
    clearTimeout(leaveTimer);
    observer.disconnect();
    if (active && tip.isConnected) {
      const ids = active
        .getAttribute("aria-describedby")
        ?.split(/\s+/)
        .filter((id) => id !== tip.id);
      if (ids?.length) active.setAttribute("aria-describedby", ids.join(" "));
      else active.removeAttribute("aria-describedby");
    }
    tip.remove();
    active = undefined;
  }

  function dismiss() {
    // A panel can restore its own scroll offset just after a hover began.
    // Only a visible hint is stale by then: show() measures the button again
    // when the remaining delay expires, so a pending hint must stay pending.
    if (tip.isConnected) hide();
  }

  function show() {
    const button = active;
    if (!button?.isConnected || !button.getClientRects().length) return hide();
    const data = describe(
      button,
      button === hovered ? savedTitle : button.title,
    );
    if (!data) return hide();
    label.textContent = data.name;
    const live = liveShortcuts[data.name];
    shortcut.hidden = !(live || data.hint[2]);
    shortcut.textContent = live
      ? formatBinding(shortcutBindings()[live])
      : (data.hint[2] ?? "");
    copy.lang = language;
    copy.textContent = data.hint[language === "ru" ? 1 : 0];
    if (!tip.isConnected) {
      (button.closest("dialog[open]") ?? document.body).append(tip);
      tip.showPopover?.();
      button.setAttribute(
        "aria-describedby",
        [button.getAttribute("aria-describedby"), tip.id]
          .filter(Boolean)
          .join(" "),
      );
    }
    const rect = button.getBoundingClientRect();
    const margin = 8;
    const left = rect.left + (rect.width - tip.offsetWidth) / 2;
    const below = rect.bottom + margin;
    const top =
      below + tip.offsetHeight + margin <= innerHeight
        ? below
        : rect.top - tip.offsetHeight - margin;
    tip.style.left = `${Math.max(margin, Math.min(left, innerWidth - tip.offsetWidth - margin))}px`;
    tip.style.top = `${Math.max(margin, top)}px`;
  }

  function begin(button: HTMLButtonElement, focus: boolean) {
    hide();
    if (!describe(button, button.title || savedTitle)) return;
    if (!focus) suppress(button);
    active = button;
    observer.observe(button, {
      attributes: true,
      attributeFilter: ["title", "aria-label", "aria-pressed"],
      childList: true,
      characterData: true,
      subtree: true,
    });
    for (
      let parent = button.parentElement;
      parent && parent !== root;
      parent = parent.parentElement
    ) {
      observer.observe(parent, { childList: true });
    }
    timer = window.setTimeout(show, focus ? 100 : 420);
  }
  function buttonAt(target: EventTarget | null) {
    return target instanceof Element ? target.closest("button") : null;
  }
  function leave() {
    if (!tip.isConnected) hide();
    else leaveTimer = window.setTimeout(hide, 100);
  }
  tip.onpointerenter = () => clearTimeout(leaveTimer);
  tip.onpointerleave = leave;
  root.addEventListener("pointerover", (e) => {
    const button = buttonAt(e.target);
    if (
      !button ||
      e.pointerType === "touch" ||
      e.buttons ||
      button === buttonAt(e.relatedTarget)
    )
      return;
    begin(button, false);
  });
  root.addEventListener("pointerout", (e) => {
    const button = buttonAt(e.target);
    if (!button || button === buttonAt(e.relatedTarget)) return;
    if (button === hovered) suppress();
    if (button === active) leave();
  });
  root.addEventListener("focusin", (e) => {
    const button = buttonAt(e.target);
    if (button && keyboard) begin(button, true);
  });
  root.addEventListener("focusout", hide);
  root.addEventListener("close", hide, true);
  window.addEventListener(
    "pointerdown",
    () => {
      keyboard = false;
      hide();
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      keyboard = true;
      if (e.key === "Escape" && tip.isConnected) {
        e.preventDefault();
        e.stopPropagation();
      }
      hide();
    },
    true,
  );
  window.addEventListener("click", hide, true);
  window.addEventListener("scroll", dismiss, true);
  window.addEventListener("resize", dismiss);
  window.addEventListener("blur", hide);
  window.addEventListener("animator-help-language", (e) => {
    language = (e as CustomEvent).detail === "ru" ? "ru" : "en";
    if (tip.isConnected) show();
  });
}
