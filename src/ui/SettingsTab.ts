import { App, Notice, PluginSettingTab, Setting, requireApiVersion } from "obsidian";
import type {
  SettingControl,
  SettingDefinition,
  SettingDefinitionGroup,
  SettingDefinitionItem,
  SettingGroup,
} from "obsidian";
import { PROVIDER_META, PROVIDER_ORDER } from "../providers/catalog";
import type { AgentMode, ProviderId, VaultAgentSettings } from "../types";
import type VaultAgentPlugin from "../main";

type BooleanKey = {
  [K in keyof VaultAgentSettings]: VaultAgentSettings[K] extends boolean ? K : never;
}[keyof VaultAgentSettings];

const BINARY_OVERRIDES: Array<{ key: ProviderId | "obsidian"; label: string; placeholder: string }> = [
  { key: "claude", label: "Claude CLI path", placeholder: "~/.local/bin/claude" },
  { key: "codex", label: "Codex CLI path", placeholder: "~/.local/bin/codex" },
  { key: "antigravity", label: "Antigravity CLI path", placeholder: "~/.local/bin/agy" },
  { key: "copilot", label: "GitHub Copilot CLI path", placeholder: "/opt/homebrew/bin/copilot" },
  { key: "opencode", label: "OpenCode CLI path", placeholder: "~/.opencode/bin/opencode" },
  { key: "obsidian", label: "Obsidian CLI path", placeholder: "/opt/homebrew/bin/obsidian" },
];

const BINARY_PREFIX = "binary.";
const MODELS_PREFIX = "models.";
const MIN_ACTIVE_FILE_CHARS = 1000;

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/**
 * Settings are declared once in getSettingDefinitions(). Obsidian 1.13+ renders
 * and indexes them for settings search; display() renders the same definitions
 * on older versions (minAppVersion is below 1.13).
 */
export class VaultAgentSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: VaultAgentPlugin,
  ) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      this.statusGroup(),
      {
        type: "group",
        heading: "Defaults",
        items: [
          {
            name: "Default AI provider",
            desc: "Provider selected for new chat sessions.",
            control: { type: "dropdown", key: "defaultProvider", options: this.providerOptions() },
          },
          {
            name: "Default mode",
            desc: "Ask mode is read-only; Agent mode allows creating and modifying vault notes.",
            control: {
              type: "dropdown",
              key: "defaultMode",
              options: { ask: "Ask (read-only)", agent: "Agent (can edit notes)" },
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Automatic note and selection context",
        items: [
          {
            name: "Auto-attach active focused note",
            desc: "Automatically include the currently focused Markdown note whenever you send a message.",
            control: { type: "toggle", key: "autoAttachActiveFile" },
          },
          {
            name: "Include active note body inline",
            desc: "Send the focused note's text alongside its path, tags, and heading so the agent sees it immediately.",
            control: { type: "toggle", key: "includeActiveFileContent" },
          },
          {
            name: "Max inline active note length (chars)",
            desc: "Notes longer than this are truncated inline (the agent can still read the full file from disk).",
            control: {
              type: "number",
              key: "maxActiveFileChars",
              min: MIN_ACTIVE_FILE_CHARS,
              step: 1,
              validate: (value) =>
                Number.isInteger(value) && value >= MIN_ACTIVE_FILE_CHARS
                  ? undefined
                  : `Enter a whole number of at least ${MIN_ACTIVE_FILE_CHARS}.`,
            },
          },
          {
            name: "Highlight marked text snippets in editor",
            desc: "Visually highlight passages in your note while they are attached to the chat composer.",
            control: { type: "toggle", key: "highlightMarkedSnippets" },
          },
          {
            name: "Include Obsidian CLI vault-traversal guidance",
            desc: "Tell the agent how to use `obsidian search`, `obsidian backlinks`, `obsidian read`, `obsidian base:query`, etc. inside your vault.",
            control: { type: "toggle", key: "enableObsidianCliGuidance" },
          },
          {
            name: "Inject vault AGENTS.md / CLAUDE.md",
            desc: "Automatically inject your vault's own AGENTS.md rules into every provider (including Codex, Antigravity, Copilot, and OpenCode).",
            control: { type: "toggle", key: "injectVaultAgentsMd" },
          },
          {
            name: "Inject Obsidian skill (SKILL.md)",
            desc: "Auto-detect and inject your installed Obsidian SKILL.md into every provider session (with vault AGENTS.md and live Obsidian CLI taking precedence).",
            control: { type: "toggle", key: "injectObsidianSkill" },
          },
          {
            name: "Obsidian skill path override (optional)",
            desc: "Custom path to a SKILL.md file if not auto-detected.",
            control: {
              type: "text",
              key: "obsidianSkillPathOverride",
              placeholder: "~/.claude/plugins/marketplaces/ossian-stack/skills/obsidian/SKILL.md",
            },
          },
          {
            name: "Custom system instructions",
            desc: "Optional extra instructions appended to every session.",
            control: {
              type: "textarea",
              key: "customSystemPrompt",
              rows: 4,
              placeholder: "e.g. Always answer in concise bullet points and prefer Evergreen notes first.",
            },
          },
        ],
      },
      {
        type: "group",
        heading: "CLI binary path overrides (optional)",
        items: BINARY_OVERRIDES.map(
          (item): SettingDefinition => ({
            name: item.label,
            control: { type: "text", key: `${BINARY_PREFIX}${item.key}`, placeholder: item.placeholder },
          }),
        ),
      },
      {
        type: "group",
        heading: "Extra custom models (comma-separated)",
        items: PROVIDER_ORDER.map(
          (pid): SettingDefinition => ({
            name: `${PROVIDER_META[pid].displayName} custom models`,
            control: { type: "text", key: `${MODELS_PREFIX}${pid}`, placeholder: "model-a, model-b" },
          }),
        ),
      },
    ];
  }

  getControlValue(key: string): unknown {
    const settings = this.plugin.settings;
    if (key.startsWith(BINARY_PREFIX)) {
      const id = key.slice(BINARY_PREFIX.length) as ProviderId | "obsidian";
      return settings.binaryOverrides[id] ?? "";
    }
    if (key.startsWith(MODELS_PREFIX)) {
      const pid = key.slice(MODELS_PREFIX.length) as ProviderId;
      return (settings.customModelsByProvider[pid] ?? []).join(", ");
    }
    return settings[key as keyof VaultAgentSettings];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const settings = this.plugin.settings;

    if (key.startsWith(BINARY_PREFIX)) {
      const id = key.slice(BINARY_PREFIX.length) as ProviderId | "obsidian";
      const trimmed = asText(value).trim();
      if (trimmed) settings.binaryOverrides[id] = trimmed;
      else delete settings.binaryOverrides[id];
    } else if (key.startsWith(MODELS_PREFIX)) {
      const pid = key.slice(MODELS_PREFIX.length) as ProviderId;
      const list = asText(value)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length > 0) settings.customModelsByProvider[pid] = list;
      else delete settings.customModelsByProvider[pid];
    } else {
      switch (key) {
        case "defaultProvider":
          settings.defaultProvider = value as ProviderId;
          break;
        case "defaultMode":
          settings.defaultMode = value as AgentMode;
          break;
        case "maxActiveFileChars":
          settings.maxActiveFileChars = Number(value);
          break;
        case "obsidianSkillPathOverride":
          settings.obsidianSkillPathOverride = asText(value).trim();
          break;
        case "customSystemPrompt":
          settings.customSystemPrompt = asText(value);
          break;
        default:
          settings[key as BooleanKey] = Boolean(value);
      }
    }

    if (key === "injectVaultAgentsMd" || key === "injectObsidianSkill" || key === "obsidianSkillPathOverride") {
      this.plugin.refreshVaultKnowledge();
      this.refreshDefinitions();
    }
    await this.plugin.savePluginData();
    if (key === "autoAttachActiveFile") this.plugin.notifyViewsUpdated();
    if (key === "highlightMarkedSnippets") this.plugin.syncEditorHighlights();
  }

  /**
   * Re-read the definitions after state they show changes (detected CLIs, vault
   * context). Obsidian reads them once when the tab is added, before provider
   * detection has finished.
   */
  refreshDefinitions(): void {
    if (requireApiVersion("1.13.0")) this.update();
  }

  /** Fallback for Obsidian < 1.13, which has no declarative settings renderer. */
  display(): void {
    if (requireApiVersion("1.13.0")) {
      super.display();
      return;
    }
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("vault-agent-settings");
    for (const item of this.getSettingDefinitions()) {
      if ("type" in item && item.type === "page") continue;
      if ("type" in item) {
        this.renderLegacyGroup(item);
      } else {
        this.renderLegacyDefinition(item);
      }
    }
  }

  private statusGroup(): SettingDefinitionGroup {
    const vk = this.plugin.vaultKnowledge;
    const providerRows = PROVIDER_ORDER.map((pid) => {
      const info = this.plugin.providers[pid];
      return this.statusRow(
        info?.displayName ?? PROVIDER_META[pid].displayName,
        Boolean(info?.installed),
        info?.installed
          ? `${info.binaryPath} (${info.models.length} models)`
          : `${PROVIDER_META[pid].binaryName} not found in PATH`,
      );
    });

    return {
      type: "group",
      heading: "Detected local CLIs and vault context",
      cls: "vault-agent-status-card",
      items: [
        ...providerRows,
        this.statusRow(
          "Obsidian CLI",
          Boolean(this.plugin.obsidianCliPath),
          this.plugin.obsidianCliPath ?? "obsidian not found in PATH",
        ),
        this.statusRow(
          "Vault AGENTS.md",
          Boolean(vk.agentsDocPath),
          vk.agentsDocPath
            ? `${vk.agentsDocPath}${vk.vaultGuideFiles.length > 0 ? ` (+ ${vk.vaultGuideFiles.join(", ")})` : ""}`
            : "No AGENTS.md / CLAUDE.md in vault root",
        ),
        this.statusRow(
          "Obsidian skill",
          Boolean(vk.obsidianSkillPath),
          vk.obsidianSkillPath ?? "No obsidian SKILL.md auto-detected",
        ),
        {
          name: "Re-scan CLIs and models",
          desc: "Detect installed CLIs again and reload their model lists.",
          render: (setting) => {
            setting.addButton((btn) =>
              btn.setButtonText("Re-scan").onClick(() => {
                btn.setDisabled(true).setButtonText("Scanning…");
                void this.plugin.refreshProviders().then(() => {
                  new Notice("Refreshed CLI providers and model catalogs.");
                  this.rerender();
                });
              }),
            );
          },
        },
      ],
    };
  }

  private statusRow(name: string, ok: boolean, detail: string): SettingDefinition {
    return {
      name,
      desc: detail,
      render: (setting) => {
        setting.setName(name).setDesc(detail);
        setting.settingEl.addClass("vault-agent-cli-row");
        setting.descEl.addClass("vault-agent-cli-path");
        setting.controlEl.createSpan({
          cls: `vault-agent-dot ${ok ? "is-ok" : "is-missing"}`,
          attr: { "aria-label": ok ? "Detected" : "Not detected" },
        });
      },
    };
  }

  private providerOptions(): Record<string, string> {
    const options: Record<string, string> = {};
    for (const pid of PROVIDER_ORDER) {
      const suffix = this.plugin.providers[pid]?.installed ? "" : " (not detected)";
      options[pid] = `${PROVIDER_META[pid].displayName}${suffix}`;
    }
    return options;
  }

  private rerender(): void {
    this.refreshDefinitions();
    this.display();
  }

  private renderLegacyGroup(group: SettingDefinitionGroup): void {
    if (group.heading) new Setting(this.containerEl).setName(group.heading).setHeading();
    for (const item of group.items ?? []) {
      if ("type" in item) continue;
      this.renderLegacyDefinition(item);
    }
  }

  private renderLegacyDefinition(def: SettingDefinition): void {
    const setting = new Setting(this.containerEl).setName(def.name);
    if (def.desc) setting.setDesc(def.desc);

    if (def.render) {
      def.render(setting, undefined as unknown as SettingGroup);
    } else if (def.action) {
      const action = def.action;
      setting.addButton((btn) => btn.setButtonText(def.name).onClick(() => action(btn.buttonEl, 0)));
    } else if (def.control) {
      this.renderLegacyControl(setting, def.control);
    }
  }

  private renderLegacyControl(setting: Setting, control: SettingControl): void {
    const current = this.getControlValue(control.key) ?? control.defaultValue;
    const commit = async (value: unknown): Promise<void> => {
      const validate = control.validate as ((v: unknown) => string | void | Promise<string | void>) | undefined;
      const error = validate ? await validate(value) : undefined;
      if (error) return;
      await this.setControlValue(control.key, value);
    };

    switch (control.type) {
      case "toggle":
        setting.addToggle((t) => t.setValue(Boolean(current)).onChange(commit));
        break;
      case "dropdown":
        setting.addDropdown((dd) => dd.addOptions(control.options).setValue(asText(current)).onChange(commit));
        break;
      case "number":
        setting.addText((t) => {
          t.setValue(asText(current));
          if (control.placeholder) t.setPlaceholder(control.placeholder);
          t.onChange((val) => commit(Number.parseInt(val, 10)));
        });
        break;
      case "textarea":
        setting.addTextArea((area) => {
          area.setValue(asText(current)).onChange(commit);
          if (control.placeholder) area.setPlaceholder(control.placeholder);
          area.inputEl.rows = control.rows ?? 4;
          area.inputEl.addClass("vault-agent-textarea-full");
        });
        break;
      default:
        setting.addText((t) => {
          t.setValue(asText(current)).onChange(commit);
          if ("placeholder" in control && control.placeholder) t.setPlaceholder(control.placeholder);
        });
    }
  }
}
