// How far the agent may go alone. Pure code, so no prompt and no comment can change it.

export const MAX_LEVEL = { ai: 5, person: 3 };
export const MAX_TRIES = 2;
export const MAX_ROUNDS = 2;
export const MAX_PUSHES = 10;

// People's comments have their own level. Everything else (AI comments, the agent's own review, checks, conflicts) uses the other one.
export function levelOf(kind, settings) {
  const person = kind === "person";
  const level = person ? settings.levelPeople : settings.levelAi;
  return Number.isInteger(level) ? Math.max(1, Math.min(level, person ? MAX_LEVEL.person : MAX_LEVEL.ai)) : 1;
}

// These can run commands here or in your checks, or decide who must review. Changing them always needs you.
export function riskyFile(file) {
  const parts = String(file).split("/");
  return parts.some((p) => p.startsWith(".")) || /^(CODEOWNERS|Makefile|Dockerfile|Jenkinsfile|package\.json|.*\.(sh|bash|ps1|bat|cmd))$/i.test(parts.at(-1));
}

const risky = (edits = []) => edits.some((e) => riskyFile(e.file));

// What to do with one task: { go: "push" | "reply" | "rerun" | "option" } or { ask: kind of question }.
export function plan(task, level) {
  const person = task.kind === "person";
  if (task.tries >= MAX_TRIES) return { ask: "failed" };
  if (task.verdict === "discuss") {
    const pick = task.options?.[task.pick];
    return !person && level >= 5 && pick && !risky(pick.edits) && (task.rounds ?? 0) < MAX_ROUNDS ? { go: "option", option: task.pick } : { ask: "discuss" };
  }
  if ((task.rounds ?? 0) >= MAX_ROUNDS) return { ask: task.verdict === "reply" ? "reply" : "fix" };
  if (task.verdict === "reply") return !person && level >= 3 ? { go: "reply" } : { ask: "reply" };
  if (task.verdict === "rerun") return level >= 3 ? { go: "rerun" } : { ask: "rerun" };
  // A question by a person, or a comment by someone outside the repo, always comes to you.
  if (risky(task.edits) || (person && (!task.trusted || task.question))) return { ask: "fix" };
  if (level >= 3) return { go: "push" };
  return { ask: level === 2 ? "fixed" : "fix" };
}

// A person's thread is never resolved by the agent.
export const mayResolve = (kind, level) => kind === "ai" && level >= 4;
