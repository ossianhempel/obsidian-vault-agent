import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applySkillSuggestion,
  discoverSkills,
  findActiveSkillTrigger,
  parseCodexEnabledPlugins,
  parseSkillFrontmatter,
  rankSkillSuggestions,
  type SkillEntry,
} from "../src/context/skills";

describe("findActiveSkillTrigger", () => {
  it("detects / at the start of the message", () => {
    expect(findActiveSkillTrigger("/uns", 4)).toEqual({ start: 0, end: 4, query: "uns" });
  });

  it("detects $ after whitespace", () => {
    const text = "please $unsl";
    expect(findActiveSkillTrigger(text, text.length)).toEqual({ start: 7, end: 12, query: "unsl" });
  });

  it("opens on a bare trigger character", () => {
    expect(findActiveSkillTrigger("/", 1)?.query).toBe("");
  });

  it("ignores slashes inside words and paths", () => {
    expect(findActiveSkillTrigger("and/or", 6)).toBeNull();
    expect(findActiveSkillTrigger("Notes/x", 7)).toBeNull();
    expect(findActiveSkillTrigger("cost $5 or", 10)).toBeNull();
  });

  it("ignores a range selection", () => {
    expect(findActiveSkillTrigger("/uns", 1, 4)).toBeNull();
  });
});

describe("applySkillSuggestion", () => {
  it("replaces the typed query with the invocation and a space", () => {
    const value = "/uns tidy this";
    const trigger = findActiveSkillTrigger(value, 4)!;
    const next = applySkillSuggestion(value, trigger, "/ossian-stack:unslop");
    expect(next.value).toBe("/ossian-stack:unslop tidy this");
    expect(next.cursorPos).toBe("/ossian-stack:unslop ".length);
  });

  it("swallows the rest of a partly typed name after the cursor", () => {
    const value = "$unXXX";
    const trigger = findActiveSkillTrigger(value, 3)!;
    expect(applySkillSuggestion(value, trigger, "$unslop").value).toBe("$unslop ");
  });
});

describe("rankSkillSuggestions", () => {
  const skills: SkillEntry[] = [
    { name: "ossian-stack:unslop", invocation: "/ossian-stack:unslop", description: "", source: "ossian-stack" },
    { name: "ossian-stack:online-writing", invocation: "/ossian-stack:online-writing", description: "", source: "ossian-stack" },
    { name: "hex", invocation: "/hex", description: "", source: "personal" },
  ];

  it("ranks a prefix of the bare skill name first", () => {
    const ranked = rankSkillSuggestions(skills, "un", 10);
    expect(ranked[0].name).toBe("ossian-stack:unslop");
    expect(ranked[0].matchRanges).toEqual([[13, 15]]);
  });

  it("supports fuzzy matches and drops non-matches", () => {
    expect(rankSkillSuggestions(skills, "onwr", 10).map((s) => s.name)).toEqual([
      "ossian-stack:online-writing",
    ]);
  });

  it("returns everything for an empty query", () => {
    expect(rankSkillSuggestions(skills, "", 10)).toHaveLength(3);
  });
});

describe("parseSkillFrontmatter", () => {
  it("reads name and quoted or folded descriptions", () => {
    expect(parseSkillFrontmatter('---\nname: hex\ndescription: "Read Hex."\n---\nbody')).toEqual({
      name: "hex",
      description: "Read Hex.",
    });
    expect(parseSkillFrontmatter("---\nname: x\ndescription: >\n  one\n  two\n---")).toEqual({
      name: "x",
      description: "one two",
    });
  });
});

describe("parseCodexEnabledPlugins", () => {
  it("returns only enabled plugin sections", () => {
    const toml = [
      '[plugins."a@m1"]',
      "enabled = true",
      "",
      '[plugins."b@m2"]',
      "enabled = false",
      "",
      "[memories]",
      '[plugins."c@m3"]',
      "enabled = true",
    ].join("\n");
    expect(parseCodexEnabledPlugins(toml)).toEqual(["a@m1", "c@m3"]);
  });
});

describe("discoverSkills", () => {
  let home: string;
  let vault: string;
  const prevCodexHome = process.env.CODEX_HOME;

  function writeSkill(dir: string, name: string, description = "desc"): void {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(
      path.join(dir, name, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\n`,
    );
  }

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "skills-home-"));
    vault = fs.mkdtempSync(path.join(os.tmpdir(), "skills-vault-"));
    delete process.env.CODEX_HOME;

    writeSkill(path.join(home, ".claude", "skills"), "hex");
    writeSkill(path.join(home, ".claude", "skills", "_retired"), "old");
    writeSkill(path.join(vault, ".claude", "skills"), "readwise-cli");

    const claudeInstall = path.join(home, ".claude", "plugins", "cache", "mkt", "stack", "1.0.0");
    writeSkill(path.join(claudeInstall, "skills"), "unslop");
    fs.writeFileSync(
      path.join(home, ".claude", "settings.json"),
      JSON.stringify({ enabledPlugins: { "stack@mkt": true, "off@mkt": false } }),
    );
    fs.writeFileSync(
      path.join(home, ".claude", "plugins", "installed_plugins.json"),
      JSON.stringify({
        plugins: {
          "stack@mkt": [{ scope: "user", installPath: claudeInstall }],
          "off@mkt": [{ scope: "user", installPath: claudeInstall }],
        },
      }),
    );

    writeSkill(path.join(home, ".codex", "skills"), "chronicle");
    writeSkill(path.join(home, ".codex", "plugins", "cache", "mkt", "stack", "local", "skills"), "unslop");
    fs.writeFileSync(
      path.join(home, ".codex", "config.toml"),
      '[plugins."stack@mkt"]\nenabled = true\n',
    );
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(vault, { recursive: true, force: true });
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
  });

  it("lists vault, personal and enabled plugin skills for Claude with / invocations", () => {
    const skills = discoverSkills("claude", vault, home);
    expect(skills.map((s) => [s.name, s.invocation, s.source])).toEqual([
      ["hex", "/hex", "personal"],
      ["readwise-cli", "/readwise-cli", "vault"],
      ["stack:unslop", "/stack:unslop", "stack"],
    ]);
  });

  it("lists Codex skills with bare $ invocations", () => {
    const skills = discoverSkills("codex", vault, home);
    expect(skills.map((s) => [s.name, s.invocation])).toEqual([
      ["chronicle", "$chronicle"],
      ["stack:unslop", "$unslop"],
    ]);
  });
});
