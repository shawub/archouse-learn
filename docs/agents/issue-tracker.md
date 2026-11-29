# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues on `shawub/archouse-learn`. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json title,state,body,comments,labels,author,createdAt`, without a `--jq` projection. Fetch all comments with `gh api --paginate --slurp 'repos/{owner}/{repo}/issues/<number>/comments?per_page=100' --jq '[.[][]]'` and use that complete array in place of the view's comments. Retain each comment's body, author (`user` in REST), and creation/update timestamps. Piped, `gh issue view --comments` prints the comments alone, without the body.
- **List issues**: `gh api --paginate --slurp 'repos/{owner}/{repo}/issues?state=open&per_page=100' --jq '[.[][] | select(.pull_request == null)]'`. Set the query's `state` and URL-encoded `labels` filters as needed. Keep full records, including `user`, `created_at`, labels, body, and dependency metadata. For each issue, obtain the full **Read an issue** result and all comment pages before triage classification. Consume every issue and comment page before filtering or deciding no issues match. Any failed request is an error, not exhaustion; do not use a partial listing.
- **List children** (implementation): use **List issues** to fetch all open issues and retain those whose `## Parent` section contains exactly the requested issue reference. Compare resolved repository and issue identity, not a substring (`#12` is not `#123`, and a reference elsewhere in the body is not a parent). Also fetch all pages of `gh api --paginate --slurp 'repos/{owner}/{repo}/issues/<number>/sub_issues?per_page=100' --jq '[.[][]]'` and retain open sub-issues. Combine and deduplicate by repository and issue number, preserving full records. Skip the native request only when sub-issues are known unavailable, not on an arbitrary request failure. Read each child's full body, state, and labels, then use **Resolve blockers**; a malformed or conflicting parent declaration is unknown, not a match.
- **Resolve blockers**: use the procedure below; missing dependency metadata never means zero.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "<name>"` or `--remove-label "<name>"`
- **Create a missing label**: `--label` / `--add-label` fails on a label the repo doesn't have yet. Create it first with `gh label create "<name>" --force`.
- **Close**: `gh issue close <number> --comment "..."`

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

## Pull requests as a triage surface

**PRs as a request surface: no.**

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the issue"

Run the **Read an issue** command above.

## Resolving implementation blockers

For every child, read its complete body and inspect any top-level `Blocked by:` line even when native dependencies exist. A valid nonnegative integer `issue_dependencies_summary.blocked_by` is the native count of open blockers: a positive count blocks the child. If the count is absent or invalid, fetch all pages with `gh api --paginate --slurp 'repos/{owner}/{repo}/issues/<number>/dependencies/blocked_by?per_page=100' --jq '[.[][]]'` and inspect each dependency's state. Only `closed` satisfies a dependency; missing or unknown state blocks eligibility.

When native dependencies are known unavailable, use the textual fallback instead. A failed native read alone does not establish unavailability; report it as unknown. Parse every reference in `Blocked by:` and read each issue, including closed issues, with **Read an issue** (use an explicit repository for cross-repository references). Every referenced issue must be confirmed closed. A missing line in a completely read fallback body declares no textual blockers; an empty/malformed line, unresolved reference, unreadable issue, or incomplete response is unknown, never zero. The child is eligible only when both its applicable native blockers and textual blockers are satisfied.

API reference: [GitHub issue dependencies](https://docs.github.com/en/rest/issues/issue-dependencies) and [sub-issues](https://docs.github.com/en/rest/issues/sub-issues).

## Wayfinding operations

Used by `/wayfinder`. The map and all decision tickets (research, grilling, prototype, task) live as local markdown in `.scratch/`. Only implementation tickets — created by `/to-tickets` from a completed spec — go to GitHub.

### File layout

Each effort lives under `.scratch/<effort-name>/`:

```
.scratch/<effort-name>/
  map.md                    ← the map
  decisions/
    01-<slug>.md            ← one file per ticket, numbered in creation order
    02-<slug>.md
  research/
    <slug>.md               ← research artifacts linked from decision files
  spec.md                   ← written by /to-spec when the map is done
```

### Map file format

```markdown
Type: wayfinder:map
Status: open | closed
Coordinator: <session-id>

## Destination
…

## Notes
…

## Decisions so far
- [<ticket title>](decisions/NN-slug.md): <one-sentence gist, ≤30 words>

## Added so far
…

## Not yet specified
…

## Out of scope
…
```

### Decision ticket file format

```markdown
Type: wayfinder:<research|grilling|prototype|task>
Status: open | resolved | closed
Closed: <date>             ← set on resolve or close

## Parent
[<effort name> map](../map.md)

Blocked by: decisions/NN-slug.md, decisions/NN-slug.md   ← omit if unblocked

## Question
<the decision this ticket resolves>

## Answer
<written on resolution>
```

### Operations

- **List maps**: `find .scratch -name "map.md" | sort`. Read each file's `Type`, `Status`, and `## Destination`.
- **Map**: create `.scratch/<effort-name>/map.md` using the map file format above. `Status: open`. Record the coordinator session ID in the frontmatter.
- **Child ticket**: create `.scratch/<effort-name>/decisions/NN-<slug>.md` (pad NN to two digits, increment from the highest existing number). Use the decision ticket file format above.
- **Blocking**: a `Blocked by:` line in the ticket frontmatter listing relative paths to blocking ticket files. A ticket is unblocked when every listed file has `Status: resolved` or `Status: closed`.
- **Frontier query**: read all decision files under the effort's `decisions/` directory. Keep files with `Status: open`, no unresolved `Blocked by:` entries, and no `Claimed by:` line without a matching later `Claim released:` line. First in numeric order wins.
- **Claim**: the coordinator appends `Claimed by: <worker-session-id>` to the ticket file and reads it back before granting. An unreleased claim reserves the ticket.
- **Release**: only after the prior worker is confirmed stopped, the coordinator appends `Claim released: <worker-session-id>` to the ticket file.
- **Resolve**: write the answer into `## Answer`, set `Status: resolved` and `Closed: <date>`, then append a context pointer to the map's `## Decisions so far`.
- **Close (out of scope)**: set `Status: closed` and `Closed: <date>`, append a one-line entry to the map's `## Out of scope`. Do not add to `## Decisions so far`.

### Implementation tickets (from /to-tickets only)

`/to-tickets` raises GitHub issues for buildable implementation work derived from a completed spec. Use the GitHub conventions above for those issues. Wayfinder itself never creates GitHub issues.
