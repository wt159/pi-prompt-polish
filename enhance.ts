// One polish: gather every context source, build the request, run the rewrite, fall back
// when the model is unavailable, and report what grounded the result.
// Modified 2026-11-27 by wt159 — fork of tercumantanumut/pi-prompt-enhancer (Apache-2.0):
// Claude Code CLI engine replaced with Pi's model registry; Selene Retrieval removed.
import type { PolishConfig } from "./config.ts";
import { agentName, discoverContextFiles, instructionsSection, referencedFiles, type ContextFile } from "./instructions.ts";
import { buildRequest, heuristicPrompt } from "./prompt.ts";
import { digestBranch, type Section } from "./session.ts";
import { collectWorkspace, type Run } from "./workspace.ts";

export interface PolishRequest {
  draft: string;
  cwd: string;
  /** `ctx.sessionManager.getBranch()`. */
  entries: Record<string, any>[];
  /** Pi's own context files when known; discovered from disk otherwise. */
  contextFiles: ContextFile[] | null;
  sessionName: string | null;
  /** Images attached to the `/polish` input (described, not sent). */
  images: { mimeType: string }[];
  cfg: PolishConfig;
  signal?: AbortSignal;
  /** Model call injected by the entry point (ctx.modelRegistry.complete); required. */
  rewrite: (input: string) => Promise<string>;
  /** Test seam for git/orca probes. */
  exec?: Run;
}

export type EngineName = "model" | "heuristic";

export interface PolishResult {
  prompt: string;
  engine: EngineName;
  /** One line: what grounded the result. */
  summary: string;
  /** Per-source lines, including what was left out and why. */
  details: string[];
  request: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export class Cancelled extends Error {}

export async function polish(req: PolishRequest): Promise<PolishResult> {
  const { cfg, draft, cwd } = req;
  const files = req.contextFiles ?? discoverContextFiles(cwd);
  const instructions = instructionsSection(files, cfg.budgets.instructionsChars);
  const referenced = referencedFiles(draft, cwd, cfg.budgets.referencedFileChars);
  const ws = await collectWorkspace(cwd, req.exec);
  if (req.signal?.aborted) throw new Cancelled();
  const d = digestBranch(req.entries, cfg.budgets, ws.roots);

  const sections: Section[] = [d.conversation];
  if (d.summary) sections.push(d.summary);
  sections.push(d.workingSet, d.earlier, ws.section, referenced, instructions);
  const attachments = req.images.length
    ? `${plural(req.images.length, "image")} attached (${[...new Set(req.images.map((i) => i.mimeType))].join(", ")}); their content is not shown here`
    : null;
  const request = buildRequest({ draft, agent: agentName(files), sessionName: req.sessionName, sections, attachments });

  const details: string[] = [];
  const line = (label: string, s: Section | null, unit: string, extra = "") => {
    if (!s) return;
    details.push(`${label}: ${plural(s.items, unit)}${s.omitted ? ` (${s.omitted} left out by the size budget)` : ""}${extra}`);
  };
  line("conversation", d.conversation, "message");
  if (d.summary) details.push("session summary: included (the session was compacted)");
  line("working set", d.workingSet, "item");
  line("earlier polishes", d.earlier, "polish");
  line("instructions", instructions, "file", instructions.note.includes("shortened") ? " (shortened to fit)" : "");
  line("referenced files", referenced, "file");

  let engine: EngineName = "model";
  let prompt: string;
  try {
    prompt = await req.rewrite(request);
  } catch (e) {
    if (req.signal?.aborted || (e instanceof Cancelled)) throw new Cancelled();
    details.push(`model: ${(e as Error).message}`);
    engine = "heuristic";
    prompt = heuristicPrompt(draft, d.workingSet);
  }
  const parts = [plural(d.turns, "message"), plural(d.workingSet.items, "working-set item")];
  if (d.earlier.items) parts.push(plural(d.earlier.items, "earlier polish"));
  const via = engine === "model" ? (cfg.model ?? "session model") : "no model (heuristic fallback)";
  return { prompt, engine, summary: `${parts.join(" · ")} · ${via}`, details, request };
}
