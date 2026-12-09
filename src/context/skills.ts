import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ProviderId } from "../types";

/** A skill the selected provider CLI can load, as shown in the composer suggestions. */
export interface SkillEntry {
  /** Name the CLI knows the skill by, e.g. `ossian-stack:unslop` or `hex`. */
  name: string;
  /** Text inserted into the composer to call the skill, e.g. `/ossian-stack:unslop`. */
  invocation: string;
  description: string;
  /** Where the skill comes from: a plugin name, "personal" or "vault". */
  source: string;
}

export interface SkillSuggestion extends SkillEntry {
  matchRanges: Array<[number, number]>;
  score: number;
}

export interface ActiveSkillTrigger {
  /** Index of the trigger character (`/` or `$`). */
  start: number;
  /** Cursor index; the query is `value.slice(start + 1, end)`. */
  end: number;
  query: string;
}

const SKILL_QUERY_CHARS = /^[\w:.-]*$/;
/** Folders under a skills directory that hold no skills the CLI loads. */
const IGNORED_SKILL_DIRS = new Set(["_retired", "synced", "node_modules"]);

/**
 * Finds a `/query` or `$query` the user is typing at the cursor. The trigger character must
 * open the message or follow whitespace, so paths like `and/or` don't open suggestions.
 */
export function findActiveSkillTrigger(
  value: string,
  selectionStart: number,
  selectionEnd: number = selectionStart,
): ActiveSkillTrigger | null {
  if (selectionStart !== selectionEnd) return null;
  const before = value.slice(0, selectionStart);
  const match = /(^|\s)([/$])([\w:.-]*)$/.exec(before);
  if (!match) return null;
  const query = match[3];
  if (!SKILL_QUERY_CHARS.test(query)) return null;
  const start = selectionStart - query.length - 1;
  return { start, end: selectionStart, query };
}

export function applySkillSuggestion(
  value: string,
  trigger: ActiveSkillTrigger,
  invocation: string,
): { value: string; cursorPos: number } {
  const after = value.slice(trigger.end);
  // Swallow the rest of a partially typed name to the right of the cursor.
  const rest = after.replace(/^[\w:.-]*/, "");
  const spacer = rest.startsWith(" ") ? "" : " ";
  const next = `${value.slice(0, trigger.start)}${invocation}${spacer}${rest}`;
  return { value: next, cursorPos: trigger.start + invocation.length + 1 };
}

/** Subsequence match; returns matched indices or null. */
function fuzzyIndices(text: string, query: string): number[] | null {
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  const indices: number[] = [];
  let from = 0;
  for (const ch of q) {
    const idx = t.indexOf(ch, from);
    if (idx === -1) return null;
    indices.push(idx);
    from = idx + 1;
  }
  return indices;
}

function toRanges(indices: number[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const i of indices) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === i) last[1] = i + 1;
    else ranges.push([i, i + 1]);
  }
  return ranges;
}

function shortName(name: string): string {
  const idx = name.lastIndexOf(":");
  return idx === -1 ? name : name.slice(idx + 1);
}

export function rankSkillSuggestions(
  skills: SkillEntry[],
  query: string,
  limit: number,
): SkillSuggestion[] {
  const q = query.trim().toLowerCase();
  const results: SkillSuggestion[] = [];
  for (const skill of skills) {
    if (!q) {
      results.push({ ...skill, matchRanges: [], score: 0 });
      continue;
    }
    const lower = skill.name.toLowerCase();
    const short = shortName(lower);
    const shortOffset = lower.length - short.length;
    let score: number;
    let ranges: Array<[number, number]>;
    if (short.startsWith(q)) {
      score = 100 - short.length;
      ranges = [[shortOffset, shortOffset + q.length]];
    } else if (lower.startsWith(q)) {
      score = 90 - lower.length;
      ranges = [[0, q.length]];
    } else if (lower.includes(q)) {
      const idx = lower.indexOf(q);
      score = 60 - idx;
      ranges = [[idx, idx + q.length]];
    } else {
      const indices = fuzzyIndices(lower, q);
      if (!indices) continue;
      score = 20 - (indices[indices.length - 1] - indices[0]);
      ranges = toRanges(indices);
    }
    results.push({ ...skill, matchRanges: ranges, score });
  }
  results.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return results.slice(0, limit);
}

/** Reads `name` and `description` from a SKILL.md YAML frontmatter block. */
export function parseSkillFrontmatter(text: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return {};
  const out: { name?: string; description?: string } = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^(name|description):\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    let value = m[2].trim();
    if (value === "|" || value === ">" || value === "|-" || value === ">-") {
      const block: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) {
        block.push(lines[++i].trim());
      }
      value = block.join(" ");
    }
    value = value.replace(/^(['"])(.*)\1$/, "$2");
    out[m[1] as "name" | "description"] = value;
  }
  return out;
}

function readSkillDir(
  skillsDir: string,
  source: string,
  prefix: string,
): Array<{ name: string; description: string; source: string }> {
  const found: Array<{ name: string; description: string; source: string }> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || IGNORED_SKILL_DIRS.has(entry.name)) continue;
    const dir = path.join(skillsDir, entry.name);
    let isDir = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        isDir = fs.statSync(dir).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
    } catch {
      continue;
    }
    const fm = parseSkillFrontmatter(text);
    const base = fm.name?.trim() || entry.name;
    found.push({
      name: prefix ? `${prefix}:${base}` : base,
      description: fm.description ?? "",
      source,
    });
  }
  return found;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

interface ClaudeInstall {
  scope?: string;
  projectPath?: string;
  installPath?: string;
}

/** Plugin skill directories Claude Code loads for `cwd`, keyed by plugin name. */
function claudePluginSkillDirs(home: string, cwd: string): Array<{ plugin: string; dir: string }> {
  const settings = readJson(path.join(home, ".claude", "settings.json")) as {
    enabledPlugins?: Record<string, boolean>;
  } | null;
  const enabled = settings?.enabledPlugins ?? {};
  const installed = readJson(path.join(home, ".claude", "plugins", "installed_plugins.json")) as {
    plugins?: Record<string, ClaudeInstall[]>;
  } | null;
  const dirs: Array<{ plugin: string; dir: string }> = [];
  for (const [id, installs] of Object.entries(installed?.plugins ?? {})) {
    if (!enabled[id] || !Array.isArray(installs)) continue;
    const install = installs.find(
      (i) => i.scope === "user" || (i.projectPath && path.resolve(i.projectPath) === path.resolve(cwd)),
    );
    if (!install?.installPath) continue;
    dirs.push({ plugin: id.split("@")[0], dir: path.join(install.installPath, "skills") });
  }
  return dirs;
}

/** Enabled `[plugins."name@marketplace"]` entries in Codex's config.toml. */
export function parseCodexEnabledPlugins(toml: string): string[] {
  const ids: string[] = [];
  const sectionRe = /^\[plugins\."([^"]+)"\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/gm;
  let m: RegExpExecArray | null;
  while ((m = sectionRe.exec(toml))) {
    if (/^\s*enabled\s*=\s*true\s*$/m.test(m[2])) ids.push(m[1]);
  }
  return ids;
}

function newestSubdir(dir: string): string | null {
  try {
    const subdirs = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => {
        const full = path.join(dir, e.name);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    return subdirs[0]?.full ?? null;
  } catch {
    return null;
  }
}

function codexPluginSkillDirs(home: string): Array<{ plugin: string; dir: string }> {
  const codexHome = process.env.CODEX_HOME || path.join(home, ".codex");
  let toml: string;
  try {
    toml = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8");
  } catch {
    return [];
  }
  const dirs: Array<{ plugin: string; dir: string }> = [];
  for (const id of parseCodexEnabledPlugins(toml)) {
    const [plugin, marketplace] = id.split("@");
    if (!plugin || !marketplace) continue;
    const version = newestSubdir(path.join(codexHome, "plugins", "cache", marketplace, plugin));
    if (version) dirs.push({ plugin, dir: path.join(version, "skills") });
  }
  return dirs;
}

/**
 * Lists the skills a provider CLI loads when started in `vaultRoot`: the vault's own skills,
 * personal skills and enabled plugin skills. Claude calls skills with `/name`; Codex with
 * `$name`. Other providers get the shared personal and vault skills with a `/` prefix.
 */
export function discoverSkills(
  provider: ProviderId,
  vaultRoot: string | null,
  home: string = os.homedir(),
): SkillEntry[] {
  const raw: Array<{ name: string; description: string; source: string }> = [];
  const vaultDirs = vaultRoot
    ? [path.join(vaultRoot, ".claude", "skills"), path.join(vaultRoot, ".agents", "skills")]
    : [];

  if (provider === "claude") {
    if (vaultRoot) raw.push(...readSkillDir(vaultDirs[0], "vault", ""));
    raw.push(...readSkillDir(path.join(home, ".claude", "skills"), "personal", ""));
    for (const { plugin, dir } of claudePluginSkillDirs(home, vaultRoot ?? "")) {
      raw.push(...readSkillDir(dir, plugin, plugin));
    }
  } else if (provider === "codex") {
    const codexHome = process.env.CODEX_HOME || path.join(home, ".codex");
    if (vaultRoot) raw.push(...readSkillDir(vaultDirs[1], "vault", ""));
    raw.push(...readSkillDir(path.join(home, ".agents", "skills"), "personal", ""));
    raw.push(...readSkillDir(path.join(codexHome, "skills"), "personal", ""));
    for (const { plugin, dir } of codexPluginSkillDirs(home)) {
      raw.push(...readSkillDir(dir, plugin, plugin));
    }
  } else {
    for (const dir of vaultDirs) raw.push(...readSkillDir(dir, "vault", ""));
    raw.push(...readSkillDir(path.join(home, ".claude", "skills"), "personal", ""));
    raw.push(...readSkillDir(path.join(home, ".agents", "skills"), "personal", ""));
  }

  const seen = new Set<string>();
  const skills: SkillEntry[] = [];
  for (const s of raw) {
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    // Codex mentions plugin skills by their bare name (`$unslop`), Claude by the namespaced one.
    const invocation = provider === "codex" ? `$${shortName(s.name)}` : `/${s.name}`;
    skills.push({ ...s, invocation });
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}
