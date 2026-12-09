import { setIcon } from "obsidian";
import {
  applySkillSuggestion,
  findActiveSkillTrigger,
  rankSkillSuggestions,
  type ActiveSkillTrigger,
  type SkillEntry,
  type SkillSuggestion,
} from "../context/skills";
import { renderHighlightedText } from "./WikilinkSuggestPopover";

const MAX_SUGGESTIONS = 30;

/** Suggests skill names after `/` or `$` in the chat composer. */
export class SkillSuggestPopover {
  private readonly popoverEl: HTMLElement;
  private activeTrigger: ActiveSkillTrigger | null = null;
  private suggestions: SkillSuggestion[] = [];
  private selectedIndex = 0;
  private lastQuery = "";
  private dismissedTriggerStart: number | null = null;

  constructor(
    anchorEl: HTMLElement,
    private readonly inputEl: HTMLTextAreaElement,
    private readonly getSkills: () => SkillEntry[],
    private readonly onAccept: () => void,
  ) {
    this.popoverEl = anchorEl.createDiv({
      cls: "vault-agent-wikilink-suggest vault-agent-skill-suggest is-hidden",
      attr: { role: "listbox", "aria-label": "Skill suggestions" },
    });
  }

  public update(): void {
    const start = this.inputEl.selectionStart ?? 0;
    const end = this.inputEl.selectionEnd ?? start;
    const trigger = findActiveSkillTrigger(this.inputEl.value, start, end);

    if (!trigger) {
      this.dismissedTriggerStart = null;
      this.close();
      return;
    }
    if (this.dismissedTriggerStart === trigger.start) return;
    this.dismissedTriggerStart = null;

    const suggestions = rankSkillSuggestions(this.getSkills(), trigger.query, MAX_SUGGESTIONS);
    // A `/` or `$` with nothing matching is most likely ordinary text: stay out of the way.
    if (suggestions.length === 0) {
      this.close();
      return;
    }

    this.activeTrigger = trigger;
    if (trigger.query !== this.lastQuery || this.selectedIndex >= suggestions.length) {
      this.selectedIndex = 0;
    }
    this.lastQuery = trigger.query;
    this.suggestions = suggestions;
    this.render(trigger);
  }

  public isOpen(): boolean {
    return this.activeTrigger !== null;
  }

  public handleKeyDown(e: KeyboardEvent): boolean {
    if (!this.activeTrigger || e.isComposing) return false;

    if (e.key === "Escape") {
      e.preventDefault();
      this.dismissedTriggerStart = this.activeTrigger.start;
      this.close();
      return true;
    }

    const ctrlOnly = e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.key === "ArrowDown" || (ctrlOnly && e.key.toLowerCase() === "n")) {
      e.preventDefault();
      this.moveSelection(1);
      return true;
    }
    if (e.key === "ArrowUp" || (ctrlOnly && e.key.toLowerCase() === "p")) {
      e.preventDefault();
      this.moveSelection(-1);
      return true;
    }
    if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
      const selected = this.suggestions[this.selectedIndex];
      if (selected) {
        e.preventDefault();
        this.accept(selected, this.activeTrigger);
        return true;
      }
    }
    return false;
  }

  public close(): void {
    this.activeTrigger = null;
    this.suggestions = [];
    this.selectedIndex = 0;
    this.lastQuery = "";
    this.popoverEl.empty();
    this.popoverEl.addClass("is-hidden");
  }

  public destroy(): void {
    this.close();
    this.popoverEl.remove();
  }

  private moveSelection(delta: number): void {
    if (this.suggestions.length === 0) return;
    this.selectedIndex =
      (this.selectedIndex + delta + this.suggestions.length) % this.suggestions.length;
    this.updateSelectionHighlight();
  }

  private render(trigger: ActiveSkillTrigger): void {
    this.popoverEl.empty();
    this.popoverEl.removeClass("is-hidden");

    this.suggestions.forEach((item, index) => {
      const row = this.popoverEl.createDiv({
        cls: `vault-agent-suggest-item${index === this.selectedIndex ? " is-selected" : ""}`,
        attr: {
          role: "option",
          "aria-selected": index === this.selectedIndex ? "true" : "false",
          title: item.description,
        },
      });

      const iconEl = row.createSpan({ cls: "vault-agent-suggest-icon" });
      setIcon(iconEl, "sparkles");

      const content = row.createDiv({ cls: "vault-agent-suggest-content" });
      const titleEl = content.createDiv({ cls: "vault-agent-suggest-title" });
      renderHighlightedText(titleEl, item.name, item.matchRanges);

      const subtitle = item.description ? `${item.source} · ${item.description}` : item.source;
      content.createDiv({ cls: "vault-agent-suggest-subtitle", text: subtitle });

      row.addEventListener("mouseenter", () => {
        if (this.selectedIndex !== index) {
          this.selectedIndex = index;
          this.updateSelectionHighlight(false);
        }
      });
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.accept(item, trigger);
      });
    });

    this.scrollSelectedIntoView();
  }

  private updateSelectionHighlight(scroll = true): void {
    const items = this.popoverEl.querySelectorAll(".vault-agent-suggest-item");
    items.forEach((el, idx) => {
      const isSelected = idx === this.selectedIndex;
      el.toggleClass("is-selected", isSelected);
      el.setAttribute("aria-selected", isSelected ? "true" : "false");
    });
    if (scroll) this.scrollSelectedIntoView();
  }

  private scrollSelectedIntoView(): void {
    const selectedEl = this.popoverEl.querySelector(".vault-agent-suggest-item.is-selected");
    if (selectedEl && selectedEl.instanceOf(HTMLElement)) {
      selectedEl.scrollIntoView({ block: "nearest" });
    }
  }

  private accept(suggestion: SkillSuggestion, trigger: ActiveSkillTrigger): void {
    const next = applySkillSuggestion(this.inputEl.value, trigger, suggestion.invocation);
    this.inputEl.value = next.value;
    this.inputEl.focus();
    this.inputEl.setSelectionRange(next.cursorPos, next.cursorPos);
    this.close();
    this.onAccept();
  }
}
