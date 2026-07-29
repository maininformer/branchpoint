# Branchpoint — PRD & Design Doc (v1)

Audience: an implementing Claude agent. This document is your spec. Build v1 end-to-end, runnable locally, with no questions back to the user unless something is genuinely blocking. Where this doc says "decide yourself," use your judgment and document the decision in the README.

Owner: Emin (Senior AI Engineer). He will test the finished build when he returns; optimize for "clone, install, run, it works."

---

## 1. Problem

When working with Claude Code on real tasks, responses interleave multiple technical topics. A single paragraph can raise three distinct threads, each with its own jargon, and the model then asks questions spanning all of them at once. The user loses track of what each thread means, context bleeds across topics, and the linear chat transcript makes it impossible to recover.

The fix is structural, not prompt-level: give each topic its own branch with its own clean context, and give the user a visual map of the branches. This helps the human (clarity, memory) *and* the model (each branch's context window contains one topic, not a tangle).

## 2. Product summary

A local web app that wraps the user's existing Claude Code installation. Conversations render as a tree of branches. The core interaction:

1. User reads a Claude response.
2. User highlights any span of text in that response.
3. A context menu appears ("Ask about this").
4. User types a question → the app forks the session at that message, injecting the highlighted span as a quote anchor.
5. The fork becomes a new branch the user can continue independently. The parent branch is untouched.

Everything Claude Code already provides — skills, CLAUDE.md, MCP servers, permissions, the user's existing auth — must pass through unmodified. This app is a viewing/branching layer, not a new harness.

## 3. Goals / Non-goals

v1 goals
- Highlight-to-fork on any assistant message.
- Tree/outline view of all branches with auto-generated one-line titles.
- Continue any branch as a normal conversation.
- Runs entirely locally against the user's installed Claude Code CLI + login. No Anthropic API key handling in the app.
- Zero special-casing of skills/MCP — pure pass-through.

Explicit non-goals for v1 (do not build)
- Merging/connecting branches into new nodes (v2 — the DAG/context-assembly problem).
- Comment nodes on merged paths (v2).
- Multi-user, deployment, auth, mobile.
- Editing past messages or rewriting history.

## 4. Architecture
React frontend (Vite)  ⇄  Node/TS backend (Express or Fastify)
                              │
                              ▼
              @anthropic-ai/claude-agent-sdk (TypeScript)
                              │
                              ▼
                 local Claude Code CLI (user's install + auth)
                              │
                              ▼
        ~/.claude/projects/<encoded-cwd>/*.jsonl  (session transcripts)

Why TypeScript SDK: the TS V1 SDK supports resumeSessionAt (resume from a specific message UUID) plus session forking. The Python SDK does not support message-level resume points, and message-level forking is the core interaction. Verify the current option names against the installed SDK version at build time (check the SDK's types — names have shifted across versions; the CLI equivalents are `--resume <session-id> --resume-session-at <msg-uuid> --fork-session`). If the SDK option is broken in the installed version, shell out to the CLI directly for the fork operation — that's an acceptable fallback.

cwd pinning (critical): sessions are stored under ~/.claude/projects/<encoded-cwd>/. The backend must run every SDK call with a consistent, explicitly configured cwd per project, otherwise resume silently starts fresh sessions. Make the project cwd a first-class config field in the app.

## 5. Core concepts & data model

- Branch = one Claude Code session (a session ID). The root branch is the first session.
- Node = one message within a branch (identified by the message UUID from the session `.jsonl`).

- Fork = new branch created via resume-at-message + fork from a parent branch at a specific node.

The app's own state is just the tree metadata; the transcripts themselves live in Claude Code's .jsonl files and are read from there.
interface Project {
  id: string;
  name: string;
  cwd: string;            // pinned working directory
}

interface Branch {
  id: string;             // app-level id
  projectId: string;
  sessionId: string;      // Claude Code session id
  parentBranchId: string | null;
  forkPoint: {
    parentSessionId: string;
    messageUuid: string;      // node forked from
    highlightedSpan: string;  // exact text the user selected
  } | null;               // null for root branch
  title: string;          // auto-generated, editable
  createdAt: string;
}

Persist this in SQLite (better) or a JSON file (acceptable). Decide yourself; keep the storage layer behind a small interface.

Transcript reading: parse ~/.claude/projects/<encoded-cwd>/<session>.jsonl to render message history (roles, text content, message UUIDs). Treat the format defensively — it's an internal format, not a stable API. Parse line-by-line, tolerate unknown event types by skipping them, and isolate all parsing in one module so format drift is a one-file fix. Tool-use events can render collapsed ("ran 3 tool calls ▸") — full tool output rendering is a nice-to-have.

## 6. The fork prompt (quote anchor)

When the user highlights a span and asks a question, the first message of the new branch must anchor the model to the span. Template:
Regarding this part of your earlier response:

> {highlightedSpan}

{userQuestion}

Stay focused on this thread only. Do not bring in the other topics from the parent conversation unless I ask.

The last line matters — it's the whole point of forking.

## 7. Auto-titles and summaries

- On fork creation: derive the branch title from the highlighted span (truncate/clean it; a cheap heuristic is fine for v1 — no extra LLM call required).
- Each branch in the tree view shows: title, message count, last-activity time, and the first ~80 chars of the latest message.
- Nice-to-have (build only if time allows): a per-branch "glossary" side panel — one extra SDK call that asks the branch's session to define its technical terms in one line each, pinned in the UI.

## 8. UI spec

Layout: left sidebar = branch tree, main pane = active branch conversation.

- Branch tree: indented tree (not a canvas — defer canvas to v2). Each item shows title + metadata per §7. Click to open. Visual affordance showing where each branch forked from (e.g., a small "from: {parent title}" line).
- Conversation pane: standard chat rendering, streaming responses, markdown + code blocks with syntax highlighting. Input box at bottom.
- Highlight interaction: on text selection inside an assistant message, show a floating "Ask about this ⑂" button near the selection (floating button, not right-click — right-click fights the browser menu; this is a deliberate deviation from the original sketch, keep it). Clicking opens a small inline composer pre-filled with the quoted span; user types the question; submit creates the fork and navigates to the new branch.
- Fork markers: in the parent conversation, show a subtle marker on messages that have forks hanging off them, listing the child branches.
- Keep the visual design calm and quiet — this is a focus tool. No dashboard clutter.

## 9. Backend API (shape, adjust as needed)
GET  /projects                         list projects
POST /projects                         { name, cwd }
GET  /projects/:id/branches            tree metadata
GET  /branches/:id/messages            parsed transcript
POST /branches/:id/messages            { text } → stream response (SSE)
POST /branches/:id/fork                { messageUuid, highlightedSpan, question } → new branch, stream first response

Streaming: use SSE from backend to frontend; the SDK yields streamed messages — pipe them through.

## 10. Pass-through requirements

- Never set a system prompt, model override, or tool config unless the SDK requires a value — inherit whatever the user's Claude Code environment does (CLAUDE.md, skills like /q, MCP servers, permission settings).
- Slash commands typed by the user go through verbatim.
- Do not intercept or store API keys; the SDK uses the local CLI's existing auth.

## 11. Milestones (build in this order)

1. Skeleton: repo, backend + frontend scaffolding, project config with pinned cwd, start a root session, send/receive with streaming. *Acceptance: can hold a normal conversation.*
2. Transcript + tree: jsonl parsing, branch tree sidebar, reopen existing branches. *Acceptance: restart the app, history is all there.*
3. Fork: highlight → floating button → composer → fork via resume-at-message, quote-anchor prompt, auto-title, navigate to new branch, fork markers on parent. *Acceptance: fork mid-conversation, parent unchanged, child answers only about the span.*
4. Polish: collapsed tool-call rendering, editable titles, empty states, error surfaces (esp. cwd-mismatch and SDK failures shown clearly, not swallowed).
5. Stretch: glossary panel.

## 12. Risks & known sharp edges

- SDK fork options have had regressions across versions (e.g., fork failing with the session client in some releases). Pin the SDK version you verify against, note it in the README, and keep the direct-CLI fallback for forking.
- `.jsonl` format drift — mitigated by the isolated defensive parser (§5).
- cwd mismatch is the #1 silent failure mode — surface it loudly in the UI when a resume unexpectedly returns an empty/new session.
- Long branches + deep forks: forking copies history up to the fork point, so context cost grows with depth. Fine for v1; note it.

## 13. v2 parking lot (do not build, do document stubs for)

- Connect two branches → new node whose context = both paths with the shared ancestor prefix deduplicated; ordering and token budget TBD.
- Comment nodes on connected paths; LLM responds to the combined path.
- Canvas view with draggable nodes.

## 14. Definition of done

- README.md with: prerequisites (Node version, Claude Code installed + logged in), install, run, and a 60-second walkthrough of creating a fork.
- One-command dev start (e.g., npm run dev launching both processes).
- The three milestone-acceptance behaviors above verified by you before finishing, with a short note in the README on anything you deviated on and why.
