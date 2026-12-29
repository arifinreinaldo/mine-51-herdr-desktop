// Client-side settings shape + persistence wrapper (spec phase1.5 §9.4
// "Settings persistence"). Mirrors `src-tauri/src/settings.rs::Settings`
// field-for-field (camelCase on the wire both sides).

import { invoke } from "@tauri-apps/api/core";
import type { SuspendedAgent } from "./agentSuspend";

export type AgentSort = "priority" | "server_order";

export interface Settings {
  theme: string;
  workspaceFolders: Record<string, string>;
  workspaceColors: Record<string, number>;
  sidebarWidth: number;
  sidebarVisible: boolean;
  fontSize: number;
  agentSort: AgentSort;
  desktopNotifications: boolean;
  /** Phase 1.6 §4: the first-run wizard's trigger. */
  firstRunComplete: boolean;
  /** UX pass 1 spec §3 "Pinnable agent list": persists across restarts --
   * "the list reopens pinned at startup." */
  agentListPinned: boolean;
  /** Flutter run spec: `{project dir -> device id}`. */
  flutterDevices: Record<string, string>;
  /** `{project dir -> flavor}`, the last pick. */
  flutterFlavors: Record<string, string>;
  /** Git MVP spec §6.1: the Source Control section is open. */
  sourceControlOpen: boolean;
  /** Suspend / Resume: `{pane id -> suspended Claude record}`, reconciled on each snapshot (`appAgentSuspend.ts`). */
  suspendedAgents: Record<string, SuspendedAgent>;
  /** A tab rename types `/rename <name>` into the tab's idle Claude (`renameTab`, appAgentSuspend.ts). Off by default: the draft clear is not verified live. */
  syncTabNameToClaude: boolean;
  /** A transition into blocked alerts like a done: sound, card, and a "needs you" toast (`handleDoneTransitions`). */
  blockedAlerts: boolean;
  /** The last commands from the "/" menu of Chat: names only, `RECENT_MAX` or fewer. */
  recentCommands: string[];
}

export interface SettingsGetResponse {
  settings: Settings;
  corrupted: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "dark-modern",
  workspaceFolders: {},
  workspaceColors: {},
  sidebarWidth: 260,
  sidebarVisible: true,
  fontSize: 14,
  agentSort: "priority",
  desktopNotifications: true,
  firstRunComplete: false,
  agentListPinned: false,
  flutterDevices: {},
  flutterFlavors: {},
  sourceControlOpen: false,
  suspendedAgents: {},
  syncTabNameToClaude: false,
  blockedAlerts: true,
  recentCommands: [],
};

export async function loadSettings(): Promise<SettingsGetResponse> {
  return invoke<SettingsGetResponse>("settings_get");
}

export async function saveSettings(settings: Settings): Promise<void> {
  await invoke("settings_set", { settings });
}
