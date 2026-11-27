// Settings: one JSON file next to Pi's own settings (`~/.pi/agent/prompt-polish.json`).
// Every field is optional; a missing or invalid value falls back to its default and is reported.
// Modified 2026-11-27 by wt159 — fork of tercumantanumut/pi-prompt-enhancer (Apache-2.0):
// Claude Code CLI engine replaced with Pi's model registry; Selene Retrieval removed.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Budgets {
  /** Recent conversation, newest kept first. */
  conversationChars: number;
  /** Cap for one message inside the conversation section. */
  messageChars: number;
  /** Files, commands and errors in the working set. */
  workingSetItems: number;
  /** Earlier polishes of this session. */
  earlierEnhancements: number;
  /** AGENTS.md / CLAUDE.md content. */
  instructionsChars: number;
  /** Files referenced with `@path` in the draft. */
  referencedFileChars: number;
}

export interface PolishConfig {
  /** Fixed model as "provider/modelId"; null follows the session's current model (ctx.model). */
  model: string | null;
  shortcut: string;
  undoShortcut: string;
  timeoutSeconds: number;
  budgets: Budgets;
}

export const DEFAULTS: PolishConfig = {
  model: null,
  shortcut: "alt+e",
  undoShortcut: "alt+shift+e",
  timeoutSeconds: 30,
  budgets: {
    conversationChars: 14_000,
    messageChars: 2_500,
    workingSetItems: 24,
    earlierEnhancements: 3,
    instructionsChars: 12_000,
    referencedFileChars: 6_000,
  },
};

export const CONFIG_PATH = join(homedir(), ".pi", "agent", "prompt-polish.json");

type Json = Record<string, unknown>;

function pick<T>(src: Json, key: string, def: T, ok: (v: unknown) => boolean, warnings: string[], where: string): T {
  if (!(key in src)) return def;
  const v = src[key];
  if (ok(v)) return v as T;
  warnings.push(`${where}${key} is invalid; using ${JSON.stringify(def)}`);
  return def;
}

const isPosInt = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v > 0;
const isStr = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const isStrOrNull = (v: unknown) => v === null || isStr(v);

/** `model`: null (follow ctx.model) or "provider/modelId". */
function pickModel(src: Json, def: string | null, warnings: string[]): string | null {
  if (!("model" in src)) return def;
  const v = src.model;
  if (v === null) return null;
  if (typeof v === "string" && v.includes("/") && v.indexOf("/") > 0 && v.indexOf("/") < v.length - 1) return v.trim();
  warnings.push(`model is invalid (expected "provider/modelId" or null); using ${def === null ? "the session model" : JSON.stringify(def)}`);
  return def;
}

/** Merges a parsed settings object over the defaults; invalid fields are reported, not fatal. */
export function resolveConfig(raw: unknown): { config: PolishConfig; warnings: string[] } {
  const warnings: string[] = [];
  const src: Json = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Json) : {};
  if (raw !== undefined && src !== raw) warnings.push("settings file is not a JSON object; using defaults");
  const b: Json = src.budgets && typeof src.budgets === "object" ? (src.budgets as Json) : {};
  const d = DEFAULTS;
  const budgets = {} as Budgets;
  for (const k of Object.keys(d.budgets) as (keyof Budgets)[]) {
    budgets[k] = pick(b, k, d.budgets[k], isPosInt, warnings, "budgets.");
  }
  return {
    warnings,
    config: {
      model: pickModel(src, d.model, warnings),
      shortcut: pick(src, "shortcut", d.shortcut, isStr, warnings, ""),
      undoShortcut: pick(src, "undoShortcut", d.undoShortcut, isStr, warnings, ""),
      timeoutSeconds: pick(src, "timeoutSeconds", d.timeoutSeconds, isPosInt, warnings, ""),
      budgets,
    },
  };
}

/** Reads `~/.pi/agent/prompt-polish.json` (BOM tolerated). A missing file is not a warning. */
export function loadConfig(path = CONFIG_PATH): { config: PolishConfig; warnings: string[] } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return resolveConfig(undefined);
  }
  try {
    return resolveConfig(JSON.parse(text.replace(/^﻿/, "")));
  } catch (e) {
    const r = resolveConfig(undefined);
    r.warnings.push(`could not parse ${path}: ${(e as Error).message}; using defaults`);
    return r;
  }
}
