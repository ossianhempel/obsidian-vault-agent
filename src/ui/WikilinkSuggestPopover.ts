import { App, MarkdownView, TFile, setIcon } from "obsidian";
import {
  applyWikilinkSuggestion,
  findActiveWikilinkTrigger,
  rankHeadingSuggestions,
  rankWikilinkSuggestions,
  type ActiveWikilinkTrigger,
  type WikilinkCandidate,
  type WikilinkSuggestion,
} from "../context/wikilinks";

const MAX_SUGGESTIONS = 20;

function extractAliases(frontmatter: Record<string, unknown> | undefined): string[] {
  if (!frontmatter) return [];
  const raw: unknown = frontmatter.aliases ?? frontmatter.alias;
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === "string" || typeof item === "number" ? String(item).trim() : ""))
      .filter(Boolean);
  }
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function renderHighlightedText(
  container: HTMLElement,
  text: string,
  ranges: Array<[number, number]>,
): void {
  if (ranges.length === 0) {
    container.setText(text);
    return;
  }

  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) {
      container.appendText(text.slice(cursor, start));
    }
    container.createSpan({
      text: text.slice(start, end),
      cls: "vault-agent-suggest-match",
    });
    cursor = end;
  }
  if (cursor < text.length) {
    container.appendText(text.slice(cursor));
  }
}

function iconForSuggestion(kind: WikilinkSuggestion["kind"]): string {
  switch (kind) {
    case "file":
      return "file-text";
    case "alias":
      return "forward";
    case "heading":
      return "heading";
  }
}

function triggerQueryKey(trigger: ActiveWikilinkTrigger): string {
  return trigger.mode === "heading"
    ? `heading:${trigger.noteQuery}#${trigger.headingQuery}`
    : `file:${trigger.noteQuery}`;
}

export class WikilinkSuggestPopover {
  private readonly popoverEl: HTMLElement;
  private activeTrigger: ActiveWikilinkTrigger | null = null;
  private suggestions: WikilinkSuggestion[] = [];
  private selectedIndex = 0;
  private lastQueryKey = "";
  private dismissedTriggerStart: number | null = null;

  constructor(
    private readonly app: App,
    anchorEl: HTMLElement,
    private readonly inputEl: HTMLTextAreaElement,
    private readonly getSourcePath: () => string,
    private readonly onSelect: (file: TFile) => void,
  ) {
    this.popoverEl = anchorEl.createDiv({
      cls: "vault-agent-wikilink-suggest is-hidden",
      attr: { role: "listbox", "aria-label": "Link note suggestions" },
    });
  }

  public update(): void {
    const start = this.inputEl.selectionStart ?? 0;
    const end = this.inputEl.selectionEnd ?? start;
    const trigger = findActiveWikilinkTrigger(this.inputEl.value, start, end);

    if (!trigger) {
      this.dismissedTriggerStart = null;
      this.close();
      return;
    }

    if (this.dismissedTriggerStart === trigger.start) {
      return;
    }
    this.dismissedTriggerStart = null;

    this.activeTrigger = trigger;
    const queryKey = triggerQueryKey(trigger);
    const queryChanged = queryKey !== this.lastQueryKey;
    this.lastQueryKey = queryKey;

    this.suggestions = this.computeSuggestions(trigger);
    if (queryChanged || this.selectedIndex >= this.suggestions.length) {
      this.selectedIndex = 0;
    }

    this.render(trigger);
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
        this.acceptSuggestion(selected, this.activeTrigger);
        return true;
      }
    }

    return false;
  }

  public isOpen(): boolean {
    return this.activeTrigger !== null;
  }

  public close(): void {
    this.activeTrigger = null;
    this.suggestions = [];
    this.selectedIndex = 0;
    this.lastQueryKey = "";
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

  private computeSuggestions(trigger: ActiveWikilinkTrigger): WikilinkSuggestion[] {
    const sourcePath = this.getSourcePath();

    if (trigger.mode === "heading") {
      const targetFile = trigger.noteQuery.trim()
        ? this.app.metadataCache.getFirstLinkpathDest(trigger.noteQuery.trim(), sourcePath)
        : sourcePath
          ? this.app.vault.getAbstractFileByPath(sourcePath)
          : null;
      if (!(targetFile instanceof TFile) || targetFile.extension !== "md") {
        return [];
      }
      const cache = this.app.metadataCache.getFileCache(targetFile);
      const headings = (cache?.headings ?? []).map((h) => ({
        heading: h.heading,
        level: h.level,
      }));
      return rankHeadingSuggestions(
        targetFile.path,
        targetFile.basename,
        headings,
        trigger.headingQuery,
        MAX_SUGGESTIONS,
      );
    }

    const openPaths = new Set<string>();
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view instanceof MarkdownView && leaf.view.file) {
        openPaths.add(leaf.view.file.path);
      }
    }

    const candidates: WikilinkCandidate[] = this.app.vault.getMarkdownFiles().map((file) => {
      const cache = this.app.metadataCache.getFileCache(file);
      const folder = file.parent && file.parent.path !== "/" ? file.parent.path : "";
      return {
        filePath: file.path,
        basename: file.basename,
        folder,
        aliases: extractAliases(cache?.frontmatter),
        mtime: file.stat?.mtime ?? 0,
        isOpen: openPaths.has(file.path),
      };
    });

    return rankWikilinkSuggestions(candidates, trigger.noteQuery, MAX_SUGGESTIONS);
  }

  private render(trigger: ActiveWikilinkTrigger): void {
    this.popoverEl.empty();
    this.popoverEl.removeClass("is-hidden");

    if (this.suggestions.length === 0) {
      this.popoverEl.createDiv({
        cls: "vault-agent-suggest-empty",
        text: trigger.mode === "heading" ? "No matching headings" : "No matching notes",
      });
      return;
    }

    this.suggestions.forEach((item, index) => {
      const row = this.popoverEl.createDiv({
        cls: `vault-agent-suggest-item${index === this.selectedIndex ? " is-selected" : ""}`,
        attr: {
          role: "option",
          "aria-selected": index === this.selectedIndex ? "true" : "false",
        },
      });

      const iconEl = row.createSpan({ cls: "vault-agent-suggest-icon" });
      setIcon(iconEl, iconForSuggestion(item.kind));

      const content = row.createDiv({ cls: "vault-agent-suggest-content" });
      const titleEl = content.createDiv({ cls: "vault-agent-suggest-title" });
      renderHighlightedText(titleEl, item.displayTitle, item.matchRanges);

      if (item.subtitle) {
        content.createDiv({
          cls: "vault-agent-suggest-subtitle",
          text: item.subtitle,
        });
      }

      row.addEventListener("mouseenter", () => {
        if (this.selectedIndex !== index) {
          this.selectedIndex = index;
          this.updateSelectionHighlight(false);
        }
      });

      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.acceptSuggestion(item, trigger);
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
    if (scroll) {
      this.scrollSelectedIntoView();
    }
  }

  private scrollSelectedIntoView(): void {
    const selectedEl = this.popoverEl.querySelector(".vault-agent-suggest-item.is-selected");
    if (selectedEl && selectedEl.instanceOf(HTMLElement)) {
      selectedEl.scrollIntoView({ block: "nearest" });
    }
  }

  private acceptSuggestion(
    suggestion: WikilinkSuggestion,
    trigger: ActiveWikilinkTrigger,
  ): void {
    const abstractFile = this.app.vault.getAbstractFileByPath(suggestion.filePath);
    if (!(abstractFile instanceof TFile)) {
      this.close();
      return;
    }

    const sourcePath = this.getSourcePath();
    const linktext = this.app.metadataCache.fileToLinktext(abstractFile, sourcePath, true);
    let options: { heading?: string; alias?: string } | undefined;
    switch (suggestion.kind) {
      case "heading":
        options = { heading: suggestion.heading };
        break;
      case "alias":
        options = { alias: suggestion.alias };
        break;
      case "file":
        break;
    }

    const next = applyWikilinkSuggestion(this.inputEl.value, trigger, linktext, options);
    this.inputEl.value = next.value;
    this.inputEl.focus();
    this.inputEl.setSelectionRange(next.cursorPos, next.cursorPos);

    this.close();
    this.onSelect(abstractFile);
  }
}
