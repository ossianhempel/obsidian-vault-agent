# Changelog

## 0.1.3 - 2026-12-04

- Requires Obsidian 1.13.0 or later. Removed the settings fallback for older versions.

## 0.1.2 - 2026-12-04

- Settings use Obsidian's declarative settings API, so they show up in settings search on Obsidian 1.13 and later. Older versions render the same settings through a fallback.
- The CLI status list refreshes once CLI detection finishes.

## 0.1.1 - 2026-12-01

- Raise minimum Obsidian version to 1.7.2, where `Workspace.revealLeaf` returns a promise.
- Remove `!important` from styles; overrides now use selector specificity.

## 0.1.0 - 2026-11-24

- Initial release of Vault Agent for Obsidian desktop.
- Multi-provider sidebar chat supporting Claude Code, Codex, Antigravity, GitHub Copilot, and OpenCode CLIs with model and effort dropdowns.
- Automatic active-file context injection with toggle chip.
- Selection and regex/text pattern attachment with vault-relative file paths, line ranges, headings, and CodeMirror 6 visual editor highlights.
- Full Obsidian CLI vault-traversal guidance, automatic vault `AGENTS.md` injection, and Obsidian skill injection across all providers.
- Ask (read-only) and Agent (edit-enabled) execution modes.
