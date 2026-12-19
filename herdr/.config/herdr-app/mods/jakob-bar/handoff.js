// Session handoff: ask a Claude agent to write a compact handoff note outside the repo,
// then offer a fresh session that starts from it. Nothing runs without the user's click.
import { exec, hc, home, readTextFile } from "herdr";

export const HANDOFF_DIR = `${home()}/.local/state/jakob-herdr/handoff`;

export function handoffPrompt(path) {
  return [
    `Write a handoff note for a fresh Claude session to ${path} (create the folder if needed).`,
    "Markdown, at most 80 lines: goal; current state; what is done (files changed, commits);",
    "open tasks with the next concrete step; decisions and constraints the user gave (quote them);",
    "gotchas and dead ends; commands to verify. No secrets, tokens or credentials.",
    `Do nothing else. Then reply only: Handoff written: ${path}`,
  ].join(" ");
}

export function resumeTask(path) {
  return `Read the handoff note at ${path} and continue from there. ` +
    "First confirm your understanding in at most 5 bullets and ask before any destructive or outward-facing step.";
}

export class Handoffs {
  constructor() {
    this.pending = new Map(); // address -> { session, path, cwd, at, space }
    this.ready = null; // last finished handoff, target of `jakob-bar.resume`
  }

  // Returns { ok, message }.
  async request(agent, session, pid) {
    const rec = JSON.parse(await readTextFile(`${home()}/.local/state/jakob-herdr/sessions/${pid}.json`) ?? "null");
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const path = `${HANDOFF_DIR}/${stamp}-${session.slice(0, 8)}.md`;
    await exec("mkdir", ["-p", HANDOFF_DIR], { timeout: 3000 });
    // `hc send` waits for a person's unfinished draft and refuses blocked prompts.
    const r = await hc(["send", "--if", "idle", agent.address, handoffPrompt(path)]);
    if (r.code !== 0) return { ok: false, message: (r.stderr || r.stdout || "").trim().split("\n")[0] || "send refused" };
    this.pending.set(agent.address, { session, path, cwd: rec?.cwd ?? null, at: Date.now(), space: agent.space_name });
    return { ok: true, message: path };
  }

  // Call periodically; returns finished handoffs (note exists and agent no longer working).
  async poll(agentsByAddress) {
    const done = [];
    for (const [address, p] of this.pending) {
      const a = agentsByAddress.get(address);
      if (Date.now() - p.at > 30 * 60_000) { this.pending.delete(address); continue; }
      if (a?.status === "working") continue;
      const text = await readTextFile(p.path).catch(() => null);
      if (text) {
        this.pending.delete(address);
        this.ready = p;
        done.push(p);
      }
    }
    return done;
  }
}
