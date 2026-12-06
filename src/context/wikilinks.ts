export type ActiveWikilinkTrigger =
  | {
      mode: "file";
      start: number;
      end: number;
      noteQuery: string;
    }
  | {
      mode: "heading";
      start: number;
      end: number;
      noteQuery: string;
      headingQuery: string;
    };

export interface ParsedWikilink {
  raw: string;
  target: string;
  subpath?: string;
  heading?: string;
  alias?: string;
  start: number;
  end: number;
}

export interface WikilinkCandidate {
  filePath: string;
  basename: string;
  folder: string;
  aliases: string[];
  mtime: number;
  isOpen?: boolean;
}

interface SuggestionBase {
  filePath: string;
  basename: string;
  displayTitle: string;
  subtitle: string;
  matchRanges: Array<[number, number]>;
  score: number;
}

export type WikilinkFileSuggestion =
  | (SuggestionBase & { kind: "file" })
  | (SuggestionBase & { kind: "alias"; alias: string });

export type WikilinkHeadingSuggestion = SuggestionBase & {
  kind: "heading";
  heading: string;
  level: number;
};

export type WikilinkSuggestion = WikilinkFileSuggestion | WikilinkHeadingSuggestion;

const WIKILINK_REGEX = /\[\[([^[\]\r\n]+)\]\]/g;

function isWordBoundaryChar(ch: string): boolean {
  return ch === " " || ch === "-" || ch === "_" || ch === "/" || ch === "." || ch === "(" || ch === ":";
}

function mergeRanges(indices: number[]): Array<[number, number]> {
  if (indices.length === 0) return [];
  const ranges: Array<[number, number]> = [];
  let start = indices[0];
  let prev = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const cur = indices[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push([start, prev + 1]);
      start = cur;
      prev = cur;
    }
  }
  ranges.push([start, prev + 1]);
  return ranges;
}

export function scoreFuzzyMatch(
  text: string,
  query: string,
): { score: number; ranges: Array<[number, number]> } | null {
  const q = query.trim();
  if (!q) return { score: 0, ranges: [] };

  const lowerText = text.toLowerCase();
  const lowerQuery = q.toLowerCase();

  const subIdx = lowerText.indexOf(lowerQuery);
  if (subIdx !== -1) {
    const lengthPenalty = Math.min(text.length, 200) * 0.05;
    let score: number;
    if (lowerText.length === lowerQuery.length) {
      score = 1000;
    } else if (subIdx === 0) {
      score = 800 - lengthPenalty;
    } else if (isWordBoundaryChar(lowerText[subIdx - 1])) {
      score = 650 - subIdx * 0.5 - lengthPenalty;
    } else {
      score = 500 - subIdx * 0.5 - lengthPenalty;
    }
    return { score, ranges: [[subIdx, subIdx + lowerQuery.length]] };
  }

  // Backward pass finds the rightmost valid index for every query char so
  // word-boundary preference can never strand remaining characters.
  const maxPos = new Array<number>(lowerQuery.length);
  let scanBack = lowerText.length - 1;
  for (let qi = lowerQuery.length - 1; qi >= 0; qi--) {
    const ch = lowerQuery[qi];
    while (scanBack >= 0 && lowerText[scanBack] !== ch) {
      scanBack--;
    }
    if (scanBack < 0) return null;
    maxPos[qi] = scanBack;
    scanBack--;
  }

  const matchedIndices: number[] = [];
  let searchFrom = 0;
  let consecutive = 0;
  let boundaryHits = 0;
  let totalGaps = 0;

  for (let qi = 0; qi < lowerQuery.length; qi++) {
    const ch = lowerQuery[qi];
    const limit = maxPos[qi];
    let bestPos = -1;

    if (searchFrom <= limit && lowerText[searchFrom] === ch && qi > 0) {
      bestPos = searchFrom;
    } else {
      for (let ti = searchFrom; ti <= limit; ti++) {
        if (lowerText[ti] === ch) {
          if (bestPos === -1) bestPos = ti;
          if (ti === 0 || isWordBoundaryChar(lowerText[ti - 1])) {
            bestPos = ti;
            break;
          }
        }
      }
    }

    if (bestPos === -1) return null;

    if (matchedIndices.length > 0) {
      const prev = matchedIndices[matchedIndices.length - 1];
      if (bestPos === prev + 1) {
        consecutive++;
      } else {
        totalGaps += bestPos - prev - 1;
      }
    }
    if (bestPos === 0 || isWordBoundaryChar(lowerText[bestPos - 1])) {
      boundaryHits++;
    }

    matchedIndices.push(bestPos);
    searchFrom = bestPos + 1;
  }

  const score =
    150 +
    consecutive * 15 +
    boundaryHits * 20 -
    Math.min(totalGaps, 120) * 0.8 -
    Math.min(text.length, 200) * 0.05;

  return { score, ranges: mergeRanges(matchedIndices) };
}

export function findActiveWikilinkTrigger(
  text: string,
  selectionStart: number,
  selectionEnd = selectionStart,
): ActiveWikilinkTrigger | null {
  if (selectionStart !== selectionEnd || selectionStart < 2 || selectionStart > text.length) {
    return null;
  }

  let openStart = -1;
  for (let i = selectionStart - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "]" && i > 0 && text[i - 1] === "]") return null;
    if (ch === "[" && i > 0 && text[i - 1] === "[") {
      if (i >= 2 && text[i - 2] === "\\") return null;
      openStart = i - 1;
      break;
    }
  }

  if (openStart === -1) return null;

  const rawQuery = text.slice(openStart + 2, selectionStart);
  if (rawQuery.includes("|")) return null;

  let replaceEnd = selectionStart;
  for (let j = selectionStart; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\n" || ch === "\r" || ch === "[") break;
    if (ch === "]" && j + 1 < text.length && text[j + 1] === "]") {
      replaceEnd = j + 2;
      break;
    }
  }

  const hashIdx = rawQuery.indexOf("#");
  if (hashIdx !== -1) {
    return {
      mode: "heading",
      start: openStart,
      end: replaceEnd,
      noteQuery: rawQuery.slice(0, hashIdx),
      headingQuery: rawQuery.slice(hashIdx + 1),
    };
  }

  return {
    mode: "file",
    start: openStart,
    end: replaceEnd,
    noteQuery: rawQuery,
  };
}

export function extractWikilinks(text: string): ParsedWikilink[] {
  const results: ParsedWikilink[] = [];
  WIKILINK_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = WIKILINK_REGEX.exec(text)) !== null) {
    const start = match.index;
    if (start > 0 && text[start - 1] === "\\") continue;

    const inner = match[1];
    const pipeIdx = inner.indexOf("|");
    const linkPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() || undefined : undefined;

    const hashIdx = linkPart.indexOf("#");
    const target = (hashIdx >= 0 ? linkPart.slice(0, hashIdx) : linkPart).trim();
    const rawSubpath = hashIdx >= 0 ? linkPart.slice(hashIdx + 1).trim() : "";
    const subpath = rawSubpath ? `#${rawSubpath}` : undefined;
    const heading = rawSubpath && !rawSubpath.startsWith("^") ? rawSubpath : undefined;

    if (!target && !subpath) continue;

    results.push({
      raw: match[0],
      target,
      subpath,
      heading,
      alias,
      start,
      end: start + match[0].length,
    });
  }

  return results;
}

function compareCandidateRecency(
  a: Pick<WikilinkCandidate, "basename" | "mtime" | "isOpen">,
  b: Pick<WikilinkCandidate, "basename" | "mtime" | "isOpen">,
): number {
  const openDiff = Number(Boolean(b.isOpen)) - Number(Boolean(a.isOpen));
  if (openDiff !== 0) return openDiff;
  if (b.mtime !== a.mtime) return b.mtime - a.mtime;
  if (a.basename.length !== b.basename.length) return a.basename.length - b.basename.length;
  return a.basename.localeCompare(b.basename);
}

export function rankWikilinkSuggestions(
  candidates: WikilinkCandidate[],
  query: string,
  limit = 20,
): WikilinkFileSuggestion[] {
  const trimmed = query.trim();

  if (!trimmed) {
    return [...candidates]
      .sort(compareCandidateRecency)
      .slice(0, limit)
      .map((c) => ({
        kind: "file",
        filePath: c.filePath,
        basename: c.basename,
        displayTitle: c.basename,
        subtitle: c.folder,
        matchRanges: [],
        score: 0,
      }));
  }

  const hasSlash = trimmed.includes("/");
  const scored: Array<{ suggestion: WikilinkFileSuggestion; candidate: WikilinkCandidate }> = [];

  for (const c of candidates) {
    const baseMatch = scoreFuzzyMatch(c.basename, trimmed);
    const pathMatch = scoreFuzzyMatch(c.filePath.replace(/\.md$/i, ""), trimmed);

    const baseScore = baseMatch ? baseMatch.score : -Infinity;
    const pathScore = pathMatch ? pathMatch.score * (hasSlash ? 1.0 : 0.85) : -Infinity;
    const fileScore = Math.max(baseScore, pathScore);

    let bestAlias: string | null = null;
    let bestAliasMatch: { score: number; ranges: Array<[number, number]> } | null = null;
    for (const alias of c.aliases) {
      const m = scoreFuzzyMatch(alias, trimmed);
      if (m && (!bestAliasMatch || m.score > bestAliasMatch.score)) {
        bestAlias = alias;
        bestAliasMatch = m;
      }
    }

    const aliasScore = bestAliasMatch ? bestAliasMatch.score - 5 : -Infinity;
    if (fileScore === -Infinity && aliasScore === -Infinity) continue;

    const suggestion: WikilinkFileSuggestion =
      bestAlias && bestAliasMatch && aliasScore > fileScore
        ? {
            kind: "alias",
            filePath: c.filePath,
            basename: c.basename,
            displayTitle: bestAlias,
            subtitle: c.folder ? `${c.folder}/${c.basename}` : c.basename,
            alias: bestAlias,
            matchRanges: bestAliasMatch.ranges,
            score: aliasScore,
          }
        : {
            kind: "file",
            filePath: c.filePath,
            basename: c.basename,
            displayTitle: c.basename,
            subtitle: c.folder,
            matchRanges: baseMatch ? baseMatch.ranges : [],
            score: fileScore,
          };

    scored.push({ suggestion, candidate: c });
  }

  scored.sort((a, b) => {
    if (Math.abs(b.suggestion.score - a.suggestion.score) > 0.001) {
      return b.suggestion.score - a.suggestion.score;
    }
    return compareCandidateRecency(a.candidate, b.candidate);
  });

  return scored.slice(0, limit).map((entry) => entry.suggestion);
}

export function rankHeadingSuggestions(
  filePath: string,
  basename: string,
  headings: Array<{ heading: string; level: number }>,
  query: string,
  limit = 20,
): WikilinkHeadingSuggestion[] {
  const trimmed = query.trim();
  const results: WikilinkHeadingSuggestion[] = [];

  for (const h of headings) {
    const match = trimmed ? scoreFuzzyMatch(h.heading, trimmed) : { score: 0, ranges: [] };
    if (!match) continue;
    results.push({
      kind: "heading",
      filePath,
      basename,
      heading: h.heading,
      level: h.level,
      displayTitle: h.heading,
      subtitle: `${basename} · H${h.level}`,
      matchRanges: match.ranges,
      score: match.score,
    });
  }

  if (trimmed) {
    results.sort((a, b) => b.score - a.score || a.level - b.level);
  }

  return results.slice(0, limit);
}

export function applyWikilinkSuggestion(
  text: string,
  trigger: ActiveWikilinkTrigger,
  linktext: string,
  options?: { heading?: string; alias?: string },
): { value: string; cursorPos: number } {
  const headingPart = options?.heading ? `#${options.heading}` : "";
  const aliasPart = options?.alias ? `|${options.alias}` : "";
  const inserted = `[[${linktext}${headingPart}${aliasPart}]]`;
  const value = text.slice(0, trigger.start) + inserted + text.slice(trigger.end);
  return { value, cursorPos: trigger.start + inserted.length };
}
