// Prompt Polish: an "enhance" button for Pi's editor, in a terminal (Pi's TUI) and in RPC mode.
// Each polish uses this session's live context and remembers the earlier polishes of the session.
// Settings: ~/.pi/agent/prompt-polish.json.
// Modified 2026-11-27 by wt159 — fork of tercumantanumut/pi-prompt-enhancer (Apache-2.0):
// Claude Code CLI engine replaced with Pi's model registry; Selene Retrieval removed.
import { uuidv7 } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BorderedLoader } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.ts";
import { Cancelled, polish, type PolishResult } from "./enhance.ts";
import type { ContextFile } from "./instructions.ts";
import { SYSTEM_LINE, cleanOutput } from "./prompt.ts";
import { LINEAGE_TYPE, type LineageRecord } from "./session.ts";
import { lostPastes, withLoader } from "./terminal.ts";

const MIN_CHARS = 3;
const POLISH_ANYWAY = "Polish anyway";

type Key = Parameters<ExtensionAPI["registerShortcut"]>[0];
type Model = NonNullable<ExtensionContext["model"]>;

export default function promptPolish(pi: ExtensionAPI) {
  const { config: cfg, warnings } = loadConfig();
  let contextFiles: ContextFile[] | null = null;
  let pendingImages: { mimeType: string }[] = [];
  let last: { draft: string; enhanced: string } | null = null;
  let busy = false;

  const help = [
    `${cfg.shortcut}: polish the draft in the editor (terminal).`,
    "/polish <draft>: polish that text (terminal and RPC; in RPC the result opens for editing, submit sends it).",
    `/polish undo (or ${cfg.undoShortcut}): bring back the draft from before the last polish.`,
    "Context used: this session's recent conversation, the files and commands the agent touched, earlier polishes,",
    "your AGENTS.md/CLAUDE.md, git state, and @file references.",
    `Model: ${cfg.model ?? "the session model (follows /model)"}. Settings: ~/.pi/agent/prompt-polish.json.`,
  ].join("\n");

  pi.on("session_start", async (_event, ctx) => {
    const records = ctx.sessionManager
      .getBranch()
      .filter((e: any) => e?.type === "custom" && e.customType === LINEAGE_TYPE && typeof e.data?.draft === "string");
    const rec = records.length ? (records[records.length - 1] as any).data : null;
    last = rec ? { draft: rec.draft, enhanced: rec.enhanced } : null;
    if (warnings.length && ctx.hasUI) ctx.ui.notify(`Prompt Polish settings: ${warnings.join("; ")}`, "warning");
  });

  // Pi's own context files, refreshed by every run (a shortcut has no other way to read them).
  pi.on("before_agent_start", async (event) => {
    const files = event.systemPromptOptions?.contextFiles;
    if (Array.isArray(files)) contextFiles = files.map((f) => ({ path: f.path, content: f.content }));
  });

  // Images attached to a `/polish` message (commands themselves receive text only).
  pi.on("input", async (event) => {
    if (/^\/polish(?:\s|$)/.test(event.text.trimStart())) pendingImages = (event.images ?? []).map((i) => ({ mimeType: i.mimeType }));
    return { action: "continue" };
  });

  function record(draft: string, r: PolishResult, sent: boolean | null) {
    const rec: LineageRecord = { draft, enhanced: r.prompt, sent, engine: r.engine, at: Date.now() };
    pi.appendEntry(LINEAGE_TYPE, rec);
    last = { draft, enhanced: r.prompt };
  }

  /** Fixed cfg.model ("provider/modelId"), or the session's current model. */
  function resolveModel(ctx: ExtensionContext): Model | { error: string } {
    if (cfg.model) {
      const slash = cfg.model.indexOf("/");
      const provider = cfg.model.slice(0, slash);
      const modelId = cfg.model.slice(slash + 1);
      const m = ctx.modelRegistry.find(provider, modelId);
      if (!m) return { error: `model ${cfg.model} not found; check ~/.pi/agent/prompt-polish.json` };
      if (!ctx.modelRegistry.hasConfiguredAuth(m)) return { error: `no auth for ${cfg.model}; run /login ${provider}` };
      return m;
    }
    if (!ctx.model) return { error: "no model selected; run /model" };
    if (!ctx.modelRegistry.hasConfiguredAuth(ctx.model))
      return { error: `no auth for ${ctx.model.provider}/${ctx.model.id}; run /login` };
    return ctx.model;
  }

  /** The model call, injected into polish() as its rewrite step. */
  function makeRewrite(ctx: ExtensionContext, model: Model): (input: string) => Promise<string> {
    return async (input: string) => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), cfg.timeoutSeconds * 1000);
      try {
        const resp = await ctx.modelRegistry.complete(
          model,
          {
            systemPrompt: SYSTEM_LINE,
            messages: [{ role: "user", content: [{ type: "text", text: input }], timestamp: Date.now() }],
          },
          { signal: ac.signal, sessionId: uuidv7(), cacheRetention: "none" },
        );
        if (resp.stopReason === "aborted") throw new Cancelled();
        if (resp.stopReason === "error") throw new Error(resp.errorMessage ?? "model call failed");
        const text = resp.content
          .filter((c): c is { type: "text"; text: string } => c.type === "text")
          .map((c) => c.text)
          .join("\n");
        const cleaned = cleanOutput(text);
        if (cleaned.length < MIN_CHARS) throw new Error("model returned an empty prompt");
        return cleaned;
      } finally {
        clearTimeout(timer);
      }
    };
  }

  async function run(ctx: ExtensionContext, draft: string, files: ContextFile[] | null): Promise<PolishResult | null> {
    const resolved = resolveModel(ctx);
    if ("error" in resolved) {
      await tell(ctx, `Polish needs a model: ${resolved.error}`, "error");
      return null;
    }
    const images = pendingImages;
    pendingImages = [];
    const req = {
      draft,
      cwd: ctx.cwd,
      entries: ctx.sessionManager.getBranch() as Record<string, any>[],
      contextFiles: files ?? contextFiles,
      sessionName: pi.getSessionName() ?? null,
      images,
      cfg,
      rewrite: makeRewrite(ctx, resolved),
    };
    const modelLabel = cfg.model ?? `${resolved.provider}/${resolved.id}`;
    if (ctx.mode !== "tui") return polish(req); // RPC drops progress UI; the dialog follows
    return withLoader(
      ctx.ui,
      (tui, theme, message) => new BorderedLoader(tui, theme, message),
      `Polishing with this session's context (${modelLabel}). Esc cancels.`,
      (signal) =>
        polish({ ...req, signal }).catch((e) => {
          if (e instanceof Cancelled) return null;
          throw e;
        }),
    );
  }

  /** Tells the user something in whichever surface is showing (RPC only renders dialogs). */
  async function tell(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error" = "info") {
    if (ctx.mode === "tui") ctx.ui.notify(message, level);
    else if (ctx.hasUI) await ctx.ui.select(message, ["OK"]);
  }

  async function guarded(ctx: ExtensionContext, fn: () => Promise<void>) {
    if (busy) return tell(ctx, "A polish is already running.", "warning");
    busy = true;
    try {
      await fn();
    } catch (e) {
      await tell(ctx, `Polish failed: ${(e as Error).message}. Your draft is unchanged.`, "error");
    } finally {
      busy = false;
    }
  }

  /**
   * A paste label still in the draft has lost its text (`lostPastes`), so the model, and the agent
   * after it, would get only the label. Asks first; the first option cancels.
   */
  async function pastesIntact(ctx: ExtensionContext, draft: string): Promise<boolean> {
    const lost = lostPastes(draft);
    if (!lost.length) return true;
    const labels = lost.length === 1 ? lost[0] : `${lost.slice(0, -1).join(", ")} and ${lost[lost.length - 1]}`;
    const choice = await ctx.ui.select(
      `Pi no longer has the text behind ${labels}, so the polisher and the agent would get only ${lost.length === 1 ? "that label" : "those labels"}.`,
      ["Cancel and paste it again", POLISH_ANYWAY],
    );
    return choice === POLISH_ANYWAY;
  }

  /** Terminal: replace the editor text in place. */
  async function polishInEditor(ctx: ExtensionContext, draft: string, fromEditor: boolean, files: ContextFile[] | null) {
    if (!(await pastesIntact(ctx, draft))) return;
    const r = await run(ctx, draft, files);
    if (!r) return ctx.ui.notify("Polish cancelled or unavailable; your draft is unchanged.", "info");
    if (fromEditor && ctx.ui.getEditorText().trim() !== draft) {
      record(draft, r, false);
      return ctx.ui.notify("The editor changed while polishing, so your text was kept. Polish again to use the new text.", "warning");
    }
    ctx.ui.setEditorText(r.prompt);
    record(draft, r, null);
    ctx.ui.notify(`Polished (${r.summary}). ${cfg.undoShortcut} or /polish undo brings back your draft.`, "info");
  }

  /** RPC: show the result for editing; submitting sends it to the agent. */
  async function polishInDialog(ctx: ExtensionContext, draft: string, files: ContextFile[] | null) {
    const r = await run(ctx, draft, files);
    if (!r) return;
    const edited = await ctx.ui.editor(
      `Polished prompt (${r.summary}). Edit it if needed, then submit to send it to the agent. Cancel sends nothing.`,
      r.prompt,
    );
    const text = typeof edited === "string" ? edited.trim() : "";
    const send = text.length >= MIN_CHARS;
    record(draft, r, send);
    if (send) pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
  }

  async function undo(ctx: ExtensionContext) {
    if (!last) return tell(ctx, "There is no polish to undo in this session.");
    if (ctx.mode === "tui") {
      ctx.ui.setEditorText(last.draft);
      return ctx.ui.notify("Your draft from before the last polish is back in the editor.", "info");
    }
    const edited = await ctx.ui.editor("Your draft from before the last polish. Submit to send it, cancel to keep nothing.", last.draft);
    const text = typeof edited === "string" ? edited.trim() : "";
    if (text.length >= MIN_CHARS) pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
  }

  pi.registerCommand("polish", {
    description: `Polish a draft prompt with this session's context (${cfg.shortcut} polishes the editor text)`,
    getArgumentCompletions: (prefix: string) =>
      ["undo", "help"].filter((s) => s.startsWith(prefix.trim())).map((s) => ({ value: s, label: s })),
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      if (!ctx.hasUI) return;
      const a = args.trim();
      if (a === "help") return tell(ctx, help);
      if (a === "undo") return undo(ctx);
      await guarded(ctx, async () => {
        let draft = a;
        if (draft.length < MIN_CHARS) {
          const typed = await ctx.ui.editor("Type or paste the draft to polish, then submit.", "");
          draft = typeof typed === "string" ? typed.trim() : "";
          if (draft.length < MIN_CHARS) return;
        }
        const files = ctx.getSystemPromptOptions().contextFiles ?? null;
        if (ctx.mode === "tui") await polishInEditor(ctx, draft, false, files);
        else await polishInDialog(ctx, draft, files);
      });
    },
  });

  pi.registerShortcut(cfg.shortcut as Key, {
    description: "Polish the prompt in the editor with this session's context",
    handler: async (ctx: ExtensionContext) => {
      if (ctx.mode !== "tui") return;
      const draft = ctx.ui.getEditorText().trim();
      if (draft.length < MIN_CHARS) {
        return ctx.ui.notify(`Type a draft of at least ${MIN_CHARS} characters, then press ${cfg.shortcut}.`, "info");
      }
      await guarded(ctx, () => polishInEditor(ctx, draft, true, null));
    },
  });

  pi.registerShortcut(cfg.undoShortcut as Key, {
    description: "Bring back the draft from before the last prompt polish",
    handler: async (ctx: ExtensionContext) => {
      if (ctx.mode === "tui") await undo(ctx);
    },
  });
}
