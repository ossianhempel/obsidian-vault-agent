import { describe, expect, it } from "vitest";
import {
  applyWikilinkSuggestion,
  extractWikilinks,
  findActiveWikilinkTrigger,
  rankHeadingSuggestions,
  rankWikilinkSuggestions,
  type WikilinkCandidate,
} from "../src/context/wikilinks";

describe("findActiveWikilinkTrigger", () => {
  it("detects an open [[ query at cursor", () => {
    const text = "Compare this with [[Deep";
    const trigger = findActiveWikilinkTrigger(text, text.length);
    expect(trigger).toEqual({
      mode: "file",
      start: 18,
      end: text.length,
      noteQuery: "Deep",
    });
  });

  it("triggers immediately on empty [[", () => {
    const text = "Check [[";
    const trigger = findActiveWikilinkTrigger(text, text.length);
    expect(trigger).not.toBeNull();
    expect(trigger?.mode).toBe("file");
    expect(trigger?.noteQuery).toBe("");
    expect(trigger?.start).toBe(6);
  });

  it("ignores closed links, newlines, aliases, escaped brackets, and non-collapsed selections", () => {
    expect(findActiveWikilinkTrigger("See [[Done]] and more", 21)).toBeNull();
    expect(findActiveWikilinkTrigger("See [[Note\nmore", 15)).toBeNull();
    expect(findActiveWikilinkTrigger("See [[Deep Work|alias", 21)).toBeNull();
    expect(findActiveWikilinkTrigger("Escaped \\[[Deep", 15)).toBeNull();
    expect(findActiveWikilinkTrigger("Compare [[Deep", 10, 14)).toBeNull();
  });

  it("consumes immediate closing ]] without swallowing a subsequent link", () => {
    const insideClosed = "See [[De]] later";
    const trigger1 = findActiveWikilinkTrigger(insideClosed, 8);
    expect(trigger1).toMatchObject({ start: 4, end: 10, noteQuery: "De" });

    const beforeAnother = "See [[De and [[Other]]";
    const trigger2 = findActiveWikilinkTrigger(beforeAnother, 8);
    expect(trigger2).toMatchObject({ start: 4, end: 8, noteQuery: "De" });
  });

  it("switches to heading mode after #", () => {
    const text = "Jump to [[Deep Work#Att";
    const trigger = findActiveWikilinkTrigger(text, text.length);
    expect(trigger).toMatchObject({
      mode: "heading",
      noteQuery: "Deep Work",
      headingQuery: "Att",
    });
  });
});

describe("extractWikilinks", () => {
  it("extracts standard, folder, heading, and aliased wikilinks", () => {
    const text =
      "Compare [[Deep Work]] with [[Books/Atomic Habits|Habits]] and [[Deep Work#Attention Residue]] plus [[#Local Heading]].";
    const links = extractWikilinks(text);

    expect(links).toHaveLength(4);
    expect(links[0]).toMatchObject({ target: "Deep Work", heading: undefined, alias: undefined });
    expect(links[1]).toMatchObject({
      target: "Books/Atomic Habits",
      heading: undefined,
      alias: "Habits",
    });
    expect(links[2]).toMatchObject({
      target: "Deep Work",
      subpath: "#Attention Residue",
      heading: "Attention Residue",
    });
    expect(links[3]).toMatchObject({
      target: "",
      subpath: "#Local Heading",
      heading: "Local Heading",
    });
  });

  it("skips escaped links and empty brackets", () => {
    const links = extractWikilinks("Ignore \\[[Escaped]] and [[]] but keep [[Valid]].");
    expect(links).toHaveLength(1);
    expect(links[0].target).toBe("Valid");
  });
});

describe("rankWikilinkSuggestions & rankHeadingSuggestions", () => {
  const candidates: WikilinkCandidate[] = [
    {
      filePath: "Notes/Deep Work.md",
      basename: "Deep Work",
      folder: "Notes",
      aliases: ["Cal Newport Focus", "DW"],
      mtime: 200,
      isOpen: false,
    },
    {
      filePath: "Notes/Atomic Habits.md",
      basename: "Atomic Habits",
      folder: "Notes",
      aliases: ["Habit Loop"],
      mtime: 300,
      isOpen: true,
    },
    {
      filePath: "Projects/Deep Learning Notes.md",
      basename: "Deep Learning Notes",
      folder: "Projects",
      aliases: [],
      mtime: 100,
      isOpen: false,
    },
  ];

  it("prioritizes open and recent notes when query is empty", () => {
    const results = rankWikilinkSuggestions(candidates, "");
    expect(results.map((r) => r.basename)).toEqual([
      "Atomic Habits",
      "Deep Work",
      "Deep Learning Notes",
    ]);
  });

  it("ranks exact and prefix basename matches first and computes highlight ranges", () => {
    const results = rankWikilinkSuggestions(candidates, "deep");
    expect(results.map((r) => r.basename)).toEqual(["Deep Work", "Deep Learning Notes"]);
    expect(results[0].matchRanges).toEqual([[0, 4]]);
  });

  it("matches frontmatter aliases and folder paths", () => {
    const aliasResults = rankWikilinkSuggestions(candidates, "Cal Newport");
    expect(aliasResults).toHaveLength(1);
    expect(aliasResults[0]).toMatchObject({
      kind: "alias",
      filePath: "Notes/Deep Work.md",
      displayTitle: "Cal Newport Focus",
      alias: "Cal Newport Focus",
    });

    const folderResults = rankWikilinkSuggestions(candidates, "Projects/Deep");
    expect(folderResults).toHaveLength(1);
    expect(folderResults[0].filePath).toBe("Projects/Deep Learning Notes.md");
  });

  it("matches fuzzy subsequences across word boundaries without stranding later characters", () => {
    const results = rankWikilinkSuggestions(candidates, "dln");
    expect(results).toHaveLength(1);
    expect(results[0].basename).toBe("Deep Learning Notes");
    expect(results[0].matchRanges.length).toBeGreaterThan(0);

    const tricky: WikilinkCandidate[] = [
      {
        filePath: "Axnyl Notes.md",
        basename: "Axnyl Notes",
        folder: "",
        aliases: [],
        mtime: 100,
      },
      {
        filePath: "Annual Notes.md",
        basename: "Annual Notes",
        folder: "",
        aliases: [],
        mtime: 100,
      },
    ];
    const trickyResults = rankWikilinkSuggestions(tricky, "anl");
    expect(trickyResults.map((r) => r.basename)).toEqual(["Annual Notes", "Axnyl Notes"]);
  });

  it("ranks headings inside a note", () => {
    const headings = [
      { heading: "Overview", level: 1 },
      { heading: "Attention Residue", level: 2 },
      { heading: "Rules for Deep Work", level: 2 },
    ];
    const results = rankHeadingSuggestions("Notes/Deep Work.md", "Deep Work", headings, "res");
    expect(results[0]).toMatchObject({
      kind: "heading",
      heading: "Attention Residue",
      level: 2,
    });
    expect(results.map((r) => r.heading)).not.toContain("Overview");
  });
});

describe("applyWikilinkSuggestion", () => {
  it("replaces an open trigger cleanly and places cursor after closing brackets", () => {
    const text = "Compare [[Deep with current note";
    const trigger = findActiveWikilinkTrigger(text, 14)!;
    const next = applyWikilinkSuggestion(text, trigger, "Deep Work");
    expect(next.value).toBe("Compare [[Deep Work]] with current note");
    expect(next.cursorPos).toBe("Compare [[Deep Work]]".length);
  });

  it("supports headings, aliases, and avoids double closing brackets", () => {
    const text = "See [[Deep]] here";
    const trigger = findActiveWikilinkTrigger(text, 10)!;
    const withHeading = applyWikilinkSuggestion(text, trigger, "Deep Work", {
      heading: "Attention Residue",
    });
    expect(withHeading.value).toBe("See [[Deep Work#Attention Residue]] here");

    const withAlias = applyWikilinkSuggestion(text, trigger, "Deep Work", {
      alias: "DW",
    });
    expect(withAlias.value).toBe("See [[Deep Work|DW]] here");
  });
});
