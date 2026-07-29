# Branchpoint

A local web app that wraps the user's installed Claude Code CLI: conversations render as a tree of branches, and highlighting any span of an assistant message forks the session at that message into a new branch with a quote anchor.

The spec is `docs/PRD.md`.
It is binding; where it says "decide yourself," decide and document the decision in the README.

## Delivery mode

Work happens on feature branches.
A branch merges to `main` only when the PRD's definition of done (section 14) holds: README complete, one-command dev start, and the three milestone acceptance behaviors verified by actually running them.
If the definition of done is not met, the branch stays unmerged and the reason is written down.

## Rules

- Never handle or store Anthropic API keys; the app rides the local CLI's existing auth.
- Treat `~/.claude/projects/*/*.jsonl` as read-only and internal-format: all parsing stays in one defensive module.
- No deployment, publishing, or paid services; this project is local-only in v1.
