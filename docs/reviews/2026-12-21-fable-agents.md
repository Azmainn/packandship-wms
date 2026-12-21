# Review, claude/project-thread-xcxjr6, 2026-12-21

> **Note:** this review ran on **Opus 5.5**, not Fable 5.2. The `reviewer` agent could not be loaded by name in this session and Fable 5.2 had no usage credits on this account, so a general subagent on Opus followed `.claude/agents/reviewer.md` as a fallback. The author session is also Opus 5.5, so this is a same family review and lacks the cross model guarantee the new rule asks for.

**Reviewed by**: claude-opus-5-5 (fallback for the `reviewer` agent; author on claude-opus-5-5)
**Scope**: 6 files, branch vs main (merge base of `main` and `5c9226e`)
**Verdict**: Changes requested

## Summary
The change adds two project subagents (`spec-writer`, `reviewer`) pinned to `claude-fable-5-2` and sends the spec and review steps of the Autopilot loop to them, while the main session stays on Opus 5.5. The frontmatter is valid against the current Claude Code subagent docs. The pointers in CLAUDE.md, workflow.md and the two skill overrides agree with each other, and no "fresh Opus" wording is left in the live instructions. Two process gaps should be closed before merge: the two phase spec-writer loses its own state between calls, and the architect skill's owner panels (cross check, confirmation, ratification, scope link) are handed to "the main session" but no main session instruction picks them up. There is also no rule for what to do when Fable is unavailable, which is the exact situation this review ran in.

Frontmatter check against https://code.claude.com/docs/en/sub-agents:
- `name`, `description`: valid (required fields).
- `model: claude-fable-5-2`: valid ("a full model ID such as `claude-opus-5-5`" is accepted in frontmatter; only the per call `model` parameter is limited to aliases).
- `effort: high`: valid (`low`, `medium`, `high`, `xhigh`, `max`; levels depend on the model).
- `tools`: comma separated string is valid.
- `skills: [architect]`: valid; it preloads the full skill text. `architect` does not set `disable-model-invocation`, so the preload works.
- `AskUserQuestion` is removed from every subagent even when listed, so the spec-writer's "the main session asks for you" design is the correct one.
- Model order: per call `model` parameter, then frontmatter, then `CLAUDE_CODE_SUBAGENT_MODEL`, then the main model. `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` ignores frontmatter. The docs also say a model blocked by `availableModels` falls back, ending at the main conversation's model. That is a silent fallback to Opus (see the second Major).

## Major

### 🟠 spec-writer `phase: write` starts with no memory of `phase: questions`, `CLAUDE.md:20`, `.claude/agents/spec-writer.md:31`
**Problem**: Each Agent call starts a fresh context. Phase `write` is told to use "your RECOMMEND calls (with any the owner overruled)" and the resolved path, mode and operation, but a second invocation has none of that. CLAUDE.md step 0 says only "call it with `phase: write` and the answers".
**Why it matters**: The write phase will redo discovery and may reach different INFER and RECOMMEND calls, a different spec number or a different mode than the owner saw and approved. The owner's answers then attach to questions that changed under them. This breaks "spec decisions wait for the owner".
**Suggested fix**: In CLAUDE.md step 0 and in the spec-writer's phase `write` section, say the main session passes the whole phase `questions` return back (path, shape, mode, operation, the ASK list with the owner's answers, the RECOMMEND list with any overrides, conflicts). Tell the agent to treat that block as settled and not to re-derive it. Resuming the same agent is an alternative only if the client supports it; passing the block works everywhere.

### 🟠 No rule for an unavailable Fable, and the reviewer always claims Fable, `CLAUDE.md:18`, `.claude/agents/reviewer.md:31`, `docs/workflow.md:81`
**Problem**: The rule is "Fable for specs and reviews, never Sonnet or smaller", but nothing says what to do when Fable can't run (no credits, the model is blocked by `availableModels`, the agent isn't loaded). Per the docs, a model blocked by the allowlist falls back silently, ending at the main conversation's model (Opus). Then the review is same model as the author. Meanwhile `reviewer.md` tells the agent to "State in the tail line that the review ran on Fable 5.2", and the skill notes that a model can't reliably name itself. A fallback run would therefore still be labelled Fable. workflow.md covers `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` but not `availableModels`.
**Why it matters**: This session already hit the case: the agent could not be loaded and Fable had no credits. The main session had to improvise an Opus fallback. Without a written rule, the next session might skip the review, fall back to Sonnet, or report a same model review as an independent Fable one.
**Suggested fix**: Add one rule to CLAUDE.md "Models" (and mirror it in workflow.md): if a Fable agent can't run, stop and tell the owner, or run on Opus with a clear "ran on Opus, not Fable" header in the output file and the report. Pick one; the owner decides. In `reviewer.md`, replace the hardcoded "ran on Fable 5.2" tail line with "the model named in your frontmatter unless the delegation prompt says otherwise". Have the main session record the actual reviewer in the findings header. In workflow.md, add `availableModels` / `enforceAvailableModels` next to `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` as a cause of silent fallback.

### 🟠 Owner panels the spec-writer skips are not picked up by the main session, `.claude/agents/spec-writer.md:31-33`, `CLAUDE.md:20`
**Problem**: The spec-writer is told to "Skip the skill's interactive panels (cross check, confirmation): the main session handles them" and "Do not edit the scope rows; the main session does that". The architect skill's `internal/after-subagent.md` makes the cross check panel mandatory ("Always ASK; never run it, and never skip it, on the engineer's behalf"). It also requires a confirmation loop, status ratification (a standalone decision spec moves to `Accepted` on confirm) and scope linking. CLAUDE.md step 0 says only "Show the owner the spec and wait for their go". No instruction tells the main session to offer the cross check, to ratify a standalone spec's status, or to link the scope row. The SKILL.md override tells the main session not to run the skill, so it never reads `after-subagent.md`.
**Why it matters**: The cross check (the skill's guard against missing decisions at GA/Beta tiers) silently disappears. Standalone ADR style specs stay `Proposed` forever, and scope rows are never linked, which `/develop` and `/sync` rely on.
**Suggested fix**: In CLAUDE.md step 0 (or in the architect SKILL.md override), list what the main session does after phase `write`. It offers the cross check panel per the tier rule; if picked, it runs the cross check as a read only Fable call, which could be the spec-writer with a `phase: crosscheck`, or the reviewer. It runs the confirmation panel and loops on changes through the spec-writer. It sets status for standalone specs. It links the scope row. Have it read `internal/after-subagent.md` steps for these points, or copy them in.

## Minor

### 🟡 spec-writer has no `Agent` tool but the preloaded skill tells it to spawn helpers, `.claude/agents/spec-writer.md:5`
**Problem**: The architect skill says to offload reading to a `scout` subagent and web fetches to a `researcher` subagent (both `haiku`), and `internal/tool-discovery.md` runs the registry fetch in a `researcher`. The agent's `tools` leaves out `Agent`, which is right under "never Sonnet or a smaller model", but the agent file never says so.
**Why it matters**: The agent will meet instructions it can't follow and may stall or improvise.
**Suggested fix**: Add one line under "Rules for both phases": do all reading and web fetching yourself with Read, Grep, Glob, WebFetch and WebSearch; spawn no helpers.

### 🟡 No default when the spec-writer is called without a phase, `.claude/agents/spec-writer.md:3`
**Problem**: The description invites automatic delegation ("Use before /develop whenever ..."), but behavior is defined only for `phase: questions` and `phase: write`.
**Why it matters**: An automatic call with no phase may write a spec straight away with no owner answers.
**Suggested fix**: State that a call with no phase, or with an unknown phase, runs `questions`.

### 🟡 Step 0 sits inside "After building ... in the same session", `CLAUDE.md:15-20`
**Problem**: The loop intro says the steps run after building, in the same session. Step 0 (spec) runs before building, and workflow.md puts Decide in its own session with Build in a new one.
**Why it matters**: There are two readings of whether spec and build share a session. It is small, but this is the file every session follows to the letter.
**Suggested fix**: Reword the intro: step 0 runs before any build, in its own session if workflow.md says so; steps 1 to 7 run in one session.

### 🟡 "Never reopen a decision" blocks the skill's supersede and update operations, `.claude/agents/spec-writer.md:39`
**Problem**: The skill supports `update` and `supersede` of an existing spec, and the agent file even lists them as operations. The blanket "Never reopen a decision recorded in `docs/adr/`, a spec, or `CLAUDE.md`" contradicts that.
**Why it matters**: The agent may refuse a supersede the owner asked for.
**Suggested fix**: Add "unless the owner asked for an update or supersede of that spec or ADR".

### 🟡 reviewer defaults `TEST_SIGNAL` to `configured` for every change, `.claude/agents/reviewer.md:20`
**Problem**: For docs or config only changes (like this one), the default makes the reviewer raise "missing tests" findings unless the caller overrides it.
**Why it matters**: It adds noise findings that the loop must then "fix or record".
**Suggested fix**: Default to `configured`, but say: use `none-by-design` when the diff touches no code under `apps/` or `packages/`, or when the prompt says so.

## Nits
- ⚪ `docs/workflow.md:81`, "(`claude agents` lists background sessions, not these agents.)": the sub-agents page doesn't confirm a `claude agents` command; verify it or drop the aside.
- ⚪ `.claude/agents/reviewer.md:5`, "Read only on code" is enforced only by instruction: `Bash` and `Write` can still change files. This matches the skill's own design, so it is fine as is, but the description could say "by rule" so nobody relies on it as a sandbox.
- ⚪ `docs/scope/foundation.md:98`, "Review it (fresh Opus)" is a historical tick for a past review and is correct to leave. Noted only because the brief asked for leftover "fresh Opus" wording; none is left in live instructions.

## Strengths
- The frontmatter is valid against the current docs: the full model ID in `model`, `effort`, `tools` and `skills` all work. The design gets the two loader traps right: `AskUserQuestion` is stripped from subagents, and a per call `model` parameter overrides frontmatter. Every file says "pass no `model` override".
- The overrides in `architect/SKILL.md` and `check/modes/review.md` are short, dated and scoped to "this repo", and they leave the upstream skill text untouched, so `/sync` and skill upgrades stay clean.

## Test coverage
TEST_SIGNAL is `none-by-design` for this change (docs and agent config only, no app code), so there are no test findings. The real check is a load test: in a fresh session, confirm that both agents are listed. Once credits allow, spawn each one and confirm it runs on Fable. That check could not be done here.

## Resolution (author, 2026-12-21)
- Major 1 (state lost between spec-writer phases): fixed. CLAUDE.md step 0 passes the whole `questions` return plus the owner's answers into `phase: write`; spec-writer returns missing inputs as open questions instead of guessing.
- Major 2 (no rule when Fable can't run): fixed. CLAUDE.md and docs/workflow.md say to record it in the file and report, then fall back to a fresh Opus subagent with the same agent file; workflow.md names `availableModels`; reviewer reports the model id it actually ran on.
- Major 3 (owner panels dropped): fixed. CLAUDE.md step 0 and the architect override make the main session run `internal/after-subagent.md` (cross check offer, confirmation, status, scope link).
- Minors fixed: no `Agent` tool (do scout and research yourself), default phase `questions`, step 0 placement wording, "never reopen" now allows update, supersede and ratify, `TEST_SIGNAL` is `none-by-design` for docs only diffs. Nit fixed: the `claude agents` aside is removed.
- Still open: a run of both agents on real Fable 5.2 in a fresh session, once the account has Fable credits (the Max account).
