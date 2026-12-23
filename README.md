# aio

Combined Pi extension with **recipes** (`--recipe`/`/recipe`), a **minimalist editor
frame**, structured **`ask_user_question`** dialogs, a **`/pick`** code picker,
**`/init`** AGENTS.md bootstrap, a **`/commit`** commit helper, **`/effort`** thinking control, generic **subagent delegation**,
**background shell tasks** (`background` tool, `/bg`),
configurable **`web_search`** and **`fetch_content`**, **`!` bash shortcuts**,
**Shift+Tab** permission modes, opt-in **`/style`** interaction styles, enhanced
built-in output with FFF-backed search, **rtk** shell-command rewriting, and
syntax-highlighted write/edit/patch diffs.

The questionnaire implementation is based on
[@juicesharp/rpiv-ask-user-question](https://www.npmjs.com/package/@juicesharp/rpiv-ask-user-question),
with effort and permission modes based on
[@pandi-coding-agent/pandi-effort](https://www.npmjs.com/package/@pandi-coding-agent/pandi-effort)
and
[@aprimediet/permission-modes](https://www.npmjs.com/package/@aprimediet/permission-modes).

## Install

From this directory:

```bash
pi install /Users/danielbooth/projects/home/pi
```

Or one-off:

```bash
pi -e /Users/danielbooth/projects/home/pi
```

Project-local (after trusting the project):

```bash
pi install -l /Users/danielbooth/projects/home/pi
```

Pi normally binds Shift+Tab to thinking-level cycling. To let `aio` own that
shortcut, add this to `~/.pi/agent/keybindings.json`:

```json
{
  "app.thinking.cycle": []
}
```

Then run `/reload` or restart Pi. Use `/effort` when you want to change the
thinking level.

## Desktop notifications — `/notify`

Enabled by default in parent TUI sessions. AIO notifies when:

- The agent **fully settles** and is ready for input, or stops with an unrecovered
  error. Recovered tool errors and intentional Escape/abort are silent.
- A question, file-mutation approval, shell approval (`bash` or `hypa_shell`), or
  other agent-driven dialog needs input.
- A goal completes or becomes blocked. Routine goal continuations and manual
  pause/cancel are silent.
- A background subagent run completes/fails, or a `/btw` answer/error arrives.
  Subagents notify once per group, not once per child or retry; their completion
  replaces the next generic idle alert.

On macOS, optional `terminal-notifier` on `PATH` provides native notifications
and click-to-activate for a recognized terminal bundle ID. If unavailable or
failing, AIO uses terminal notifications (OSC 777, or OSC 99 for Kitty), with tmux
passthrough framing. Terminal support, passthrough settings, and OS notification
permissions still govern delivery. Over SSH only the terminal fallback is used.
No executable is installed automatically. Don't also load `pi-notify`, or both
extensions may notify.

Notifications are suppressed while the terminal **app** is frontmost on macOS
(best effort; unknown/unavailable focus detection allows delivery). This is not
pane/tab awareness, and focus suppression is unavailable off macOS or over SSH.
`/notify test` bypasses **AIO's** suppression only: Ghostty can still suppress OSC
notifications while its surface is focused. Use `/notify test 5`, then switch to
another app before the test fires. The test reports the backend actually used;
"dispatched" means the native process/terminal accepted the attempt, not that
macOS displayed a banner. If nothing appears while unfocused, check System
Settings → Notifications for the terminal (or terminal-notifier), and Focus /
Do Not Disturb. Installing AIO does **not** install the optional native executable.
Bodies are generic by default; opt-in previews can expose model output or prompt
text on the desktop/lock screen. The subtitle contains the session name or
working-directory basename even with previews off.

```text
/notify                         Show settings and backend selection
/notify test                    Test dispatch, bypassing AIO's suppression
/notify test 5                  Test in 5 seconds; switch apps before it fires
/notify on                      Enable notifications
/notify off                     Disable notifications
/notify focus off               Notify even while the terminal app is focused
/notify min 5                   Require 5 seconds for normal completion alerts
/notify sound Ping              macOS system sound (default Glass); `off` disables it
/notify preview on              Include short text previews (off by default)
/notify events background off   Toggle core, goal, background, or critical
```

Notifications play the `Glass` sound by default. `terminal-notifier` plays the
sound natively. The terminal fallback plays `/System/Library/Sounds/<name>.aiff`
with `afplay` on local macOS, and rings the terminal bell otherwise.

Changes persist in `<agent-dir>/aio-notifications.settings.json` (test override:
`AIO_NOTIFY_SETTINGS_FILE`). Startup never creates a settings file. Notification
failures never block agent work; no desktop output is emitted in RPC, print/JSON,
or subagent children.

## Recipes — `--recipe <name>`, `/recipe`

A recipe is a named launch configuration: starting with
`pi --recipe work` applies a saved selection of model, thinking level, model
scope, MCP servers, and extensions in one shot. Recipes live with
the user, not the repo — the agent dir's `aio-recipes.json`.
Pi defaults to `~/.pi/agent`; `PI_CODING_AGENT_DIR` overrides it (for example,
`PI_CODING_AGENT_DIR=~/.config/pi` means `~/.config/pi/aio-recipes.json`).
Trusted projects may override or add recipes in `<project>/.pi/aio-recipes.json`:

```json
{
  "defaultRecipe": "home",
  "recipes": {
    "home": {
      "description": "Personal Claude/Codex subscriptions",
      "model": "anthropic/claude-5:high",
      "models": ["anthropic/*", "openai-codex/*"],
      "mcpServers": { "linear": { "url": "https://mcp.example.com/linear" } },
      "extensions": ["otty-integration", "npm:pi-web-access"]
    },
    "work": {
      "description": "Work subscriptions",
      "model": "openai-codex/gpt-5.2-codex:medium"
    }
  }
}
```

AIO reads these files; it writes one only when you run `/recipe add` or
`/recipe remove` and confirm the change (see [Editing the active
recipe](#editing-the-active-recipe--recipe-add-recipe-remove)).

Recipes support only `description`, `model`, `thinkingLevel`, `models`,
`mcpServers`, `extensions`, `blocklist`, `permissionMode`, `style`, and
`advisor`; other keys are ignored.

Key semantics:

- **`model` / `thinkingLevel`** — applied at session start. The model takes
  `provider/id` or a bare id; a trailing `:thinking` suffix (as in
  `anthropic/claude-5:high`) sets the thinking level unless `thinkingLevel`
  is also given.
- **`models`** — `--models` patterns scoping startup selection and Ctrl+P
  cycling (restart-scoped: applied by the relaunch bridge below).
- **`mcpServers`** — `registerMcpServer` configs, registered while the recipe
  is active. A server of the same name in `mcp.json` takes precedence, as
  always; switching recipes unregisters only servers this feature added.
- **`extensions`** — restart-scoped extension sources for the relaunch
  bridge. Bare names resolve against `~/.pi/agent/extensions/` (like
  `otty-integration`); `npm:`, `git:`, `builtin:`, and paths pass through;
  AIO itself always re-loads in the child.
- **`blocklist`** — extra [command blocklist](#command-blocklist) rules while
  the recipe is active, in the same shape as `aio-blocklist.json` (or a bare
  `entries` array). They are added to the global/project blocklist files and
  can never disable them. Session-scoped: `/recipe` switches replace them,
  `/recipe off` clears them, and subagent children inherit them. A committed
  `.pi-recipe` therefore gives a repo its own hard blocklist without anything
  in the home directory:

- **`advisor`** — the [advisor](#advisor) model. If the key is absent, the
  advisor is off. If you set a model, the advisor is always on while the
  recipe is active. Session-scoped: `/recipe` switches apply the new value,
  and subagent children inherit it.

  ```json
  {
    "defaultRecipe": "repo",
    "recipes": {
      "repo": {
        "blocklist": {
          "match": "command",
          "entries": [
            { "pattern": "^terraform\\s+apply\\b", "regex": true, "reason": "CI only" }
          ]
        }
      }
    }
  }
  ```

### Per-directory recipes — `.pi-recipe`

Commit a `.pi-recipe` (or `.pi-recipe.json`) to a repo to give everyone who
works in it the same recipe — or run `/recipe init` to create one. It uses the
same JSON shape as `aio-recipes.json` and is **self-contained**: its
`defaultRecipe` must be defined in its own `recipes`, never in anyone's
global config, so the file works the same for every clone:

```json
{
  "defaultRecipe": "repo",
  "recipes": {
    "repo": {
      "description": "Team defaults for this repo",
      "model": "anthropic/claude-5",
      "thinkingLevel": "high",
      "models": [],
      "mcpServers": {},
      "extensions": [],
      "blocklist": { "entries": [] }
    }
  }
}
```

- Its recipes override same-name global/project recipes in that folder, and
  its `defaultRecipe` wins over theirs. A `defaultRecipe` the file does not
  define is ignored with a warning (your own default, if any, applies).

- A plain `pi` started in that folder behaves like `pi --recipe <default>`,
  including the relaunch bridge for `extensions` and `models`. Only the launch
  directory is checked (no parent walk); with both files, `.pi-recipe` wins.
- `/new` starts a separate conversation and activates/pins the folder's
  currently trusted default again (model, thinking, MCP, and recipe status).
  It does not inherit the old branch's recipe/off marker. Existing launch
  extensions and model scope stay in effect; a different restart-scoped
  recipe still needs a relaunch. Global/project defaults remain startup-only,
  and an explicit launch `--recipe` keeps precedence.
- `pi --recipe other` beats the folder default, and `/recipe other` switches
  for the rest of that session. Resumes and forks (`-c`, `-r`, `--session`,
  `--session-id`, `--fork`, `/resume`) keep the session's own recipe.
  `--continue`, `--session <path|id>` (including local partial IDs), and
  `--session-id` reapply its model scope and extensions through the launch
  bridge. Native `--resume`/`-r` and TUI `/resume` use the exact selected
  session too: the TUI pauses for a one-time relaunch, without reopening the
  picker or replaying the old initial prompt. Model, thinking level, and MCP
  registrations restore with the recipe as well. An explicit `--models` or
  `-e` still wins; `/reload` keeps deliberate in-session scope changes.
  Switching to off or an unscoped recipe removes the previous recipe's
  injected scope/extensions and restores the original user launch policy.
  In-process RPC session switches cannot safely transfer an active protocol
  reader; they restore session-scoped keys and show a `pi --session …`
  restart hint when extensions/model scope need changing. CLI RPC resumes
  by file or ID are fully supported.
- Each version of the file must be trusted explicitly — trusting the folder
  in pi is not enough, and `--approve`/`defaultProjectTrust` do not count.
  The first interactive `pi` start with a new or **changed** file asks on the
  terminal before launch, showing what it would set (default, model, model
  scope, extensions, MCP servers):
  `[y] trust  [N] not now  [d] never (until it changes)`. Trusting it before
  launch means a restart-scoped default still relaunches straight away.
- Decisions are remembered in `<agent-dir>/aio-recipe-trust.json`, keyed by
  the file's path and pinned to a SHA-256 of its contents
  (`AIO_RECIPE_TRUST_FILE` overrides the path). "Not now" is not remembered;
  "never" is, until the file changes. `--no-approve` skips the file for one
  run without asking.
- RPC sessions ask through the session UI instead (startup is not blocked;
  a trusted default activates in-session). Print/JSON runs never ask: an
  untrusted file is skipped with a `stderr` line.
- `/recipe trust` trusts the current contents (overriding a "never") and
  starts the default if no recipe is active; `/recipe untrust` forgets the
  decision so the next start asks again.
- `/recipe init [name] [--from <recipe>]` creates `.pi-recipe` in the
  session folder and trusts it (you wrote it). It first asks what to start
  from: a **blank recipe** (current model and thinking level, `models` scoped
  to that one model, every other key present but empty) or **a copy of one of your home recipes**
  (`aio-recipes.json`) — its model, thinking level, scope, MCP servers,
  extensions, and blocklist are copied into the file, so it stays self-contained and
  never depends on your home config. `--from` picks the template without the
  picker. MCP configs are copied verbatim, so remove tokens before committing.
  Without a name it asks for one, suggesting the folder name. It never
  overwrites an existing file;
  edits you make afterwards are asked about once on the next start.

### Editing the active recipe — `/recipe add`, `/recipe remove`

`/recipe add <key>` adds to or changes the **active** recipe; `/recipe remove
<key>` removes one list entry or unsets the key. Without a key, a picker lists
the keys:

| Key | Writes | Picker |
| --- | --- | --- |
| `model` | `model` (keeps an existing `:thinking` suffix; also appends to a non-empty `models` list that does not cover it) | available models: current first, then `enabledModels` and the session scope; or type a spec |
| `scope` (`models`) | appends to `models` | same models list, or type a pattern |
| `thinking` | `thinkingLevel` | thinking levels |
| `advisor` | `advisor` (`provider/model[:reasoning]`; the object form keeps its limits) | model, then reasoning |
| `extension` | appends to `extensions` | global settings `packages`/`extensions`, or type a source |
| `mcp` | `mcpServers.<name>` | servers from your other recipes, or a new name plus URL/command line |
| `style`, `mode` | `style`, `permissionMode` (or an existing `mode`) | `/style` names, permission modes |

- The change goes to the file that defines the active recipe: the folder's
  `.pi-recipe`, the trusted project's `.pi/aio-recipes.json`, or your global
  `aio-recipes.json` (`AIO_RECIPES_FILE` when set). A dialog names the file
  and the change first; nothing is written if you decline.
- Only strict JSON is edited. A file that does not parse (for example, one
  with comments) is refused, never overwritten. Other recipes, keys, key
  order, and indentation are kept. The global file is backed up to
  `aio-recipes.json.bak` before each write. An edited `.pi-recipe` stays
  trusted (you approved the change).
- Project recipes cannot take `models`/`extensions`: the relaunch bridge never
  reads `.pi/aio-recipes.json`.
- Model, thinking, advisor, style, mode, and MCP apply immediately, like
  `/recipe <name>`. A `models`/`extensions` change restarts pi on the same
  session file in the TUI (when idle). RPC, a busy TUI, and PiG show the exact
  `pi --session …` (or `pig --session …`) restart command instead. A session
  without a saved file yet applies them on the next start.
- Requires a session UI (TUI or RPC). A recipe named `add` or `remove` still
  switches with `/recipe add`; `/recipe add <key>` edits.

### The relaunch bridge

Pi discovers the extension set before running extension factories and resolves
model scope before `session_start`; its extension API cannot replace either
in-session. When `pi --recipe work` selects a
restart-scoped recipe, AIO restarts pi once during extension loading — before
the TUI or session exist — with the recipe translated onto pi's own CLI flags
(`--models …`, `-ne -e <aio> -e <ext> …`; Pi's built-in `builtin:mcp`,
`builtin:codemode`, and `builtin:tool-search` are re-added because `-ne`
would drop them, unless your settings disable one with `-builtin:<name>`),
hands the recipe over via
`AIO_RECIPE_ACTIVE`, and exits with the child's exit code. You see at most a
one-line notice; the child never relaunches (`AIO_RECIPE_STAGE=1`). Guards,
in order: subagent children, staged relaunches, `pi` subcommands, and the
print-and-exit flags (`--help`, `--version`, `--export`, `--list-models`);
explicitly typed `-e`/`--models` flags win over recipe keys, and the bridge
sees the **global** recipes file plus a trusted `.pi-recipe` only —
`.pi/aio-recipes.json` recipes activate their session-scoped parts like
normal but never change a launch. If the restart
cannot run, AIO continues in-session and warns that the extension set and
model scope stayed unchanged. Compiled Bun binaries are restarted without
forwarding their virtual `/$bunfs/...` or `B:\\~BUN\\...` entry point; Node
and uncompiled Bun retain their real CLI script. Recipe-injected relative
extension paths resolve against the declaring recipe file's directory,
including when opening a session from another working directory; explicit
user `-e` paths retain Pi's CLI semantics.

### Checking a recipe's model scope

- `models` controls the scoped picker/cycling list; it is not a provider
  authentication boundary. Pi's separate All-models view can still expose
  the broader catalog.
- If a recipe startup's explicit `--models` scope matches **zero available
  models**, AIO reports an error and exits with status 1 before any prompt
  can run, rather than letting Pi interpret the empty scope as "all models".
  This check applies only at initial startup, not `/reload` after an intentional
  in-session scope change. Check that the provider extension
  loaded, credentials are available, and the exact model ID exists in its
  startup catalog. For Cursor, use `/login cursor` and `/cursor.models` with
  its extension loaded to refresh/inspect the catalog before retrying.
- `pi list` reports saved package configuration, not the effective extension
  set of a recipe launch. An installed-package update notice can also come
  from the original process before the relaunch.

The compiled-binary startup regression test is opt-in and uses isolated,
repository-local fixtures, no credentials, and no network or model calls:

```bash
AIO_RECIPES_SMOKE_PI="$(command -v pi)" npx tsx --test recipes/compiled-smoke.test.ts recipes/continue-smoke.test.ts recipes/resume-smoke.test.ts
```

The resume smoke suite also checks real TUI picker and `/resume` handoffs
through a local PTY (`python3` on macOS/Linux), plus extension loading,
thinking, disabled/offline MCP registration, and off/unscoped resets.

### Runtime inspection — `/recipe status`

Inside the launched session, run:

```text
/recipe status
/recipe status --json
```

This captures actual runtime state, not `pi list`'s saved package list:

- selected recipe and its config origin;
- current `provider/model`, API, thinking level, and resolved cycling scope;
- configured expectations alongside the runtime values, including model drift;
- actual extension CLI sources and whether discovery is disabled (`-ne`);
- source paths observed from registered extension commands/tools, registered
  provider IDs, and the tools currently declared to the model.

The report explicitly distinguishes launch configuration from observed
registrations. **It is not an exhaustive loaded-extension inventory:** Pi's
public API cannot enumerate passive extensions with no command/tool
registrations. Provider IDs are not plugin identities, and deferred/codemode
registered tools may remain callable without being declared directly.

No provider request, authentication refresh, config write, or recipe switch
is performed. A timestamped diagnostic entry is saved in the session, outside
model context. The TUI uses a width-safe framed report; RPC clients receive a
notification too. Print/JSON modes emit the report on `stderr` (JSON form is a
single `recipe-status: {…}` line) so protocol stdout stays intact.

`/recipe-status [--json]` is an unambiguous alternate spelling. A recipe
literally named `status` keeps its existing `/recipe status` switching
behavior; use `/recipe-status` to inspect it. Inspection verifies current
selection and registrations, **not whether a remote model can answer**.

### `/recipe` and selection rules

- `/recipe` opens a selector (names with descriptions, plus `off`);
  `/recipe work` switches mid-session (model, thinking, MCP;
  restart-scoped keys carry a “restart to fully apply” advisory);
  `/recipe off` clears the recipe and this feature's MCP servers,
  while the model keeps its current state.
- Selection precedence at session start: `--recipe` flag > bridged relaunch
  (`AIO_RECIPE_ACTIVE`) > the session's most recent saved recipe (resumes) >
  `defaultRecipe` (`.pi-recipe` > `.pi/aio-recipes.json` > global), which
  auto-activates only on a fresh `pi` start. A relaunch for a `.pi-recipe`
  default is marked `AIO_RECIPE_ORIGIN=directory` and keeps default priority.
- `/recipe init`, `/recipe trust`, and `/recipe untrust` manage the folder's
  `.pi-recipe`; `/recipe add` and `/recipe remove` edit the active recipe. A
  recipe literally named `init`, `trust`, `untrust`, `add`, or `remove` keeps
  switching, like `status`.
- The active recipe is pinned on the session branch, so forking and tree
  navigation follow the branch's own timeline; subagent children never
  activate a recipe. Legacy recipe instruction messages are stripped from
  resumed and forked context.
- Config errors fail open: unreadable files warn once on `stderr` and the
  session runs without a recipe. `AIO_RECIPES_FILE` replaces the global recipes
  file for tests and sandboxes.

## `ask_user_question` tool

The model can present one to four structured questions instead of guessing when
requirements are ambiguous. Each question supports two to four options and always
includes a free-text fallback.

Features include:

- Tabbed multi-question dialogs with a final review/submit tab
- Single- and multi-select questions
- Markdown previews beside options, with responsive stacked rendering
- Per-option notes and custom text answers
- Sticky dialog chrome, scrolling, and overflow indicators
- RPC/ACP fallback using native select/input dialogs when custom TUI rendering is unavailable
- Runtime validation for duplicate questions, duplicate/reserved labels, and size limits
- Automatic removal of the tool in non-interactive sessions
- A stable `rpiv:ask-user:prompt` event for notification integrations

Typical tool input:

```ts
{
  questions: [
    {
      question: "Which implementation should we use?",
      header: "Approach",
      options: [
        {
          label: "Simple (Recommended)",
          description: "Use the smallest implementation",
          preview: "interface Config {}",
        },
        {
          label: "Flexible",
          description: "Add extension points for future use",
        },
      ],
    },
  ],
}
```

Press **Ctrl+]** to hide or reopen an active questionnaire. Override or disable
this shortcut in `~/.config/rpiv-ask-user-question/config.json`:

```json
{
  "collapseKey": "alt+o"
}
```

Use `"collapseKey": "off"` to disable it. The same config supports custom
`guidance.promptSnippet` and `guidance.promptGuidelines` values.

The questionnaire UI is English by default. Install
`@juicesharp/rpiv-i18n` alongside `aio` to enable its supported localized UI.

## `/pick` command

Run `/pick` to select a fenced code block or a block quote from the latest
assistant response and copy its contents to the system clipboard. The
centered TUI overlay provides a rendered preview of the selected block.

- **Up/Down** or **j/k** — move between blocks
- **Page Up/Page Down** or **Ctrl+d/Ctrl+u** — jump through longer lists
- **g/G** — jump to the first or last block
- **Enter** — copy the selected block: code without its Markdown fences, quotes
  without their `>` markers
- **Escape/Ctrl+C/q** — close without copying

Quotes (for example a drafted message) are copied as plain text: soft-wrapped
source lines are joined into one line per paragraph, so the text reflows
wherever it is pasted, while paragraph breaks, hard line breaks, lists, and
nested quotes are kept. Only outermost quotes are listed; code inside a quote is
also listed on its own. The command only searches the latest assistant response
and ignores inline or indented code. Pi does not expose focusable renderers for existing assistant
transcript entries, so selection happens in the overlay rather than directly in
the transcript. Pi's existing Ctrl+X whole-message copy remains unchanged.

## `/commit` command

Run `/commit` to commit with an AI-suggested message. The command is for you
only: it registers no agent tool, so the agent cannot commit or push through
it. The session model only suggests the message, in one isolated call that
does not enter the conversation context.

1. If nothing is staged, `/commit` lists the changed files and asks before it
   runs `git add -A`. If some files are staged, only the staged changes are
   used.
2. The model reads the staged diff and recent commit subjects. It writes one
   `type(scope): description` message (Conventional Commits with a scope).
3. An overlay shows the message and the staged files.

Overlay keys:

- **c** — commit with the message
- **e** or **Enter** — edit the message
- **p** — commit and push. `/commit` first asks "Are you sure you want to
  commit and push?" and shows the push target.
- **r** — ask the model for a new message
- **Escape/q** — close without a commit

The commit contains exactly the staged state, so partial (hunk-level) staging
is kept and unstaged edits are not committed. Git hooks run as normal. A
subject that does not match `type(scope): description` is marked, but you can
still commit it. The push uses the upstream of the current branch. If the
branch has no upstream, `/commit` runs `git push -u` to `origin`, or to the
only remote. If the commit succeeds and the push fails, the commit stays and
`/commit` shows the push error. If the model is not available, the overlay
starts with a template message. `/commit` refuses to run during a merge,
cherry-pick, revert, or rebase.

`/commit` supports git only. In a Jujutsu (jj) repository, also a colocated
one with `.jj` next to `.git`, it shows a warning and stops before any git
command runs. jj has no staging area, and `git add`/`git commit` would bypass
jj. Use `jj describe` or `jj commit` there. The nearest `.jj` or `.git` folder
decides. Outside the TUI (RPC), the message opens in an
editor dialog, then you choose Commit, Commit and push, or Cancel.

## `/effort` command

Set model thinking effort:

```text
/effort off|minimal|low|medium|high|xhigh|max|ultracode
```

- Run `/effort` with no args to open a selector (TUI) or show current level.
- `ultracode` sets xhigh effort and enables the `dynamic_workflow` tool if available.
- Current effort appears in the status bar as `effort:<level>`.

## `/init` command

Analyze the codebase and create or update `AGENTS.md` for Pi and other coding agents:

```text
/init
/init force
/init dry-run
```

- Detects build systems, test frameworks, CI, and repo conventions from manifests and config files.
- Writes a concise root `AGENTS.md` with commands, stack, conventions, and gotchas agents cannot infer reliably.
- Propagates nested `AGENTS.md` files in monorepo subprojects when they need stack-specific guidance.
- `force` regenerates even when `AGENTS.md` already exists; `dry-run` shows the proposed content without writing files.
- Run `/reload` after writing so Pi loads the new context.

## Web search

AIO provides `web_search` and `fetch_content` through
[`browser-search/`](browser-search/README.md):

- `web_search` is opt-in and uses the Exa or SearXNG provider selected under
  `aio.browserSearch` in Pi settings.
- `fetch_content` uses Camofox with an optional CloakBrowser fallback and stays
  available even when search is disabled.
- Results are returned inline; there is no curator, response-id store, or
  `get_search_content` tool.

No search provider is selected by default. See the
[browser-search setup and configuration](browser-search/README.md) for Exa API
keys, the optional self-hosted stack, and pi-web-access coexistence.

## Subagent delegation

The `subagent` tool launches focused child Pi sessions for isolated work. It
supports single-agent and bounded parallel execution, fresh or forked context,
foreground or background runs, configurable concurrency, and basic
`list`/`status`/`stop` lifecycle control.

When `model` and `thinking` are omitted, each child inherits the model and
thinking level active in the parent session at launch time. Explicit per-run,
per-task, or agent-frontmatter values override that default.

Typical single run:

```ts
{
  agent: "reviewer",
  task: "Review the current diff for correctness. Do not modify files.",
  context: "fresh"
}
```

Parallel independent review:

```ts
{
  tasks: [
    { agent: "reviewer", task: "Review correctness and regressions. Do not edit files." },
    { agent: "reviewer", task: "Review tests and edge cases. Do not edit files." },
    { agent: "reviewer", task: "Review maintainability. Do not edit files." }
  ],
  context: "fresh",
  concurrency: 3,
  async: true
}
```

### Isolated worktrees for parallel edits

Set `isolation: "worktree"` when parallel children must edit files. Each
child then works in its own isolated copy, not in the parent checkout. The
nearest `.jj` or `.git` folder decides the kind of copy:

- In a Jujutsu (jj) repository, also a colocated one, each child gets a jj
  workspace. See [Jujutsu (jj) repositories](#jujutsu-jj-repositories).
- In any other git repository with at least one commit, each child gets a git
  worktree.

```ts
{
  tasks: [
    { agent: "worker", task: "Add tests for the parser in parser/." },
    { agent: "worker", task: "Add tests for the renderer in render/." }
  ],
  isolation: "worktree",
  concurrency: 2
}
```

- A git worktree starts at the parent's `HEAD` plus the parent's uncommitted
  tracked changes and untracked (not ignored) files. Ignored `node_modules`,
  `.venv`, and `venv` directories are symlinked from the parent, so they are
  shared, not isolated. Missing files of the project `.pi/` directory
  (for example a local `aio-blocklist.json`) are copied in.
- The child runs in the worktree directory that matches the parent's cwd. The
  workspace guard keeps its edit tools inside that directory. A child gets
  `--approve` or `--no-approve` to match the parent's project trust.
- After each child, its changes become a patch (`changes.patch` in the child's
  run directory) and the worktree is removed. When all children are done, the
  patches of completed children are applied to the parent checkout in task
  order (`git apply`, working tree only, never the index).
- A patch is kept on disk and NOT applied when the child failed or stopped,
  the run was stopped, the patch no longer applies (`conflict`, for example two
  siblings edited the same lines), the parent is in ask or plan mode, or the
  call set `applyChanges: false`. The result reports each child's workspace
  state, changed files, and patch path.
- Pressing `r` on a failed or stopped worktree child recreates its worktree at
  the same path and replays its unapplied partial patch before it continues.
- If AIO cannot capture a child's changes, it keeps the worktree on disk so
  that no edits are lost. The result gives the path and the command that
  removes it.

Other ignored files (for example `.env` or build output) are not in the
worktree, and changes to ignored paths are not returned. Worktree isolation does
not isolate shell side effects outside the worktree, such as installs into the
linked `node_modules`. A background (`async`) run applies its patches when it
ends, so do not edit the same files in the parent while it runs. If the parent
process exits during a run, the exit hook saves each live worktree's changes as
a patch and removes the worktree, so `r` can still resume the child.

### Jujutsu (jj) repositories

In a jj repository, `isolation: "worktree"` uses jj workspaces:

1. AIO makes a frozen copy of your working-copy commit (`@`). The copy has
   the same files as `@`, sits directly on the root commit, and has the
   description `aio-subagent-base …`. Nothing that you do in the parent
   rebases it: not later edits, and not `jj squash`, `jj describe @-`, or a
   rebase. In the child, `jj log` therefore shows no project history.
   If `@` has unresolved conflicts, the call fails: resolve them first.
2. AIO runs `jj workspace add --no-colocate` on top of that copy. The child
   edits its own working-copy commit. A colocated repository gets no extra git
   worktree.
3. After the child, AIO takes a snapshot of the child workspace (all new files,
   also with `snapshot.auto-track = "none()"` in your config). jj commit IDs
   are git commit IDs, so `git diff --binary` on jj's git store makes the
   patch. Binary files are kept.
4. AIO runs `jj workspace forget`, abandons the temporary commits, and deletes
   the folder. The patch is applied to your files with `git apply`. Your next
   jj command records the changes in `@`. If the child's working-copy commit
   has jj conflicts, the patch is not made and the workspace is kept.

The child is told that git commands do not work in its workspace. It must use
`jj status` and `jj diff` only, and must not change history. AIO runs `jj`
from `PATH` in the repository folder; set `AIO_JJ_BINARY` to use another
executable. If `jj` does not run, the call fails with a clear error and does
not fall back to git. Only jj repositories with the git backend are
supported. While a run is active, `jj log` shows the temporary commits.
Missing `.pi/` files that AIO copies into the child are never returned in the
patch. The child's git commands cannot reach a repository above its
workspace.

### Typed results

Set `outputSchema` (a JSON Schema object) to get validated, machine-readable
results instead of prose. Set it for the whole run or per task in `tasks[]`:

```ts
{
  tasks: [
    { agent: "reviewer", task: "Review parser/ for defects. Do not edit files." },
    { agent: "reviewer", task: "Review render/ for defects. Do not edit files." }
  ],
  outputSchema: {
    type: "object",
    properties: {
      verdict: { type: "string", enum: ["pass", "fail"] },
      findings: {
        type: "array",
        items: {
          type: "object",
          properties: { path: { type: "string" }, line: { type: "integer" }, issue: { type: "string" } },
          required: ["path", "issue"]
        }
      }
    },
    required: ["verdict", "findings"]
  }
}
```

The child gets a `submit_result` tool whose `result` argument uses the
schema, so Pi rejects a value that does not match it. The parent validates the
value again. A final message that is only JSON, or ends with a fenced JSON
block, is also accepted. If a child ends without a valid result, its session is
asked once more for the result (this reminder does not use up the crash-retry
budget); otherwise the child fails. The result text
shows the value as JSON, and `details.run.children[].result` holds it.

### Background runs

Background runs return an id immediately and publish their result back into the
originating session when complete:

```ts
{ action: "status" }
{ action: "status", id: "<run-id>" }
{ action: "stop", id: "<run-id>" }
```

### Inspecting running subagents

Run `/subagents` (or press **Alt+S**, Option+S on Mac) to open the live inspector overlay. The list
shows every child of every run in the session, including foreground and
background runs, parallel groups, and queued, running, failed, stopped, and
finished children. Press **Enter** on a child to open its live transcript:
thinking, responses, each tool call with its result, stderr logs, and
retry, compaction, and attempt notices. The view follows the tail as the child
works.

| Key | Action |
| --- | --- |
| `j`/`k`, `^u`/`^d`, PgUp/PgDn | Scroll (scrolling up stops following) |
| `g` / `G` | Jump to the top / jump to the bottom and follow |
| `tab` / `shift+tab` (`]`/`[`) | Next or previous child, across all runs |
| `o` | Expand or collapse tool arguments and full output, like ctrl+o |
| `t` | Show or hide thinking |
| `r` | Resume the selected failed/stopped child from its saved session (list or detail) |
| `esc` / `q` | Back to the list / close |

The detail header has a dedicated model row and effort pill, separate from
errors so a long quota message cannot hide the configuration. Effort is the
resolved launch setting; an unreported setting is labeled `default`.

After quota recovers, press **`r`** on a failed or stopped child to continue its
saved session with the original model, effort, agent configuration, working
directory, timeout, and extension launch policy. It asks the child to continue
without redoing completed work and does not rerun siblings. The continuation
appears as a new single-child background run, follows in the overlay, and sends
its result back to the parent. Closing the overlay does not stop it. The original result remains intact; if recovery
fails again, resume the latest continuation rather than its ancestor.

Reopening or reloading a parent session restores its latest 50 recorded runs
from the selected branch, including older subagent tool results and background
completion messages. New runs also save versioned, non-context checkpoints with
their original launch settings, so **`r` still works after reopening**. Older
runs without those settings remain inspectable but cannot safely resume with
an invented/current configuration. Nothing restarts automatically.

Resume requires an existing child session file and an exited child process;
if a recorded process is still alive, recovery is refused to avoid competing
writers. A missing file never silently becomes a fresh run. Resume does not
bypass quota limits or add pause/model-switch controls; wait for usage first.

Live transcripts are bounded and never enter model context. Only the 10 most
recent finished runs retain their live transcript in memory. Historical detail
views lazily read at most 1 MB from the saved child session, reconstructing a
bounded selected-branch transcript; only the currently inspected saved transcript
is cached. Missing files fall back to the recorded result/error. Streaming-only
notices and stderr cannot be recovered if they were not saved by Pi. A child's
session file, shown at the bottom of its transcript, holds its durable history.

AIO ships neutral `scout`, `planner`, `worker`, `reviewer`, `researcher`, and
`validator` agents. Override them or add agents with Markdown files in:

- User scope: `~/.pi/agent/agents/**/*.md`
- Project scope: `.pi/agents/**/*.md`
- Legacy project scope: `.agents/agents/**/*.md`

A minimal agent definition:

```md
---
name: security-reviewer
description: Reviews changes for concrete security defects
tools: read, grep, find, ls, bash
systemPromptMode: replace
inheritProjectContext: true
inheritSkills: false
---
Inspect the assigned change for concrete security defects. Report evidence with
file and line references. Do not modify files.
```

Supported frontmatter fields are `name`, `description`, `tools`, `model`,
`thinking`, `timeoutMs`, `systemPromptMode`, `inheritProjectContext`, and
`inheritSkills`.

Child runs have a hard time budget: the per-run `timeoutMs` parameter wins,
then the agent's frontmatter `timeoutMs`, then a 15-minute default. The
`researcher`, `reviewer`, and `validator` agents declare 30 minutes for
evidence-gathering work that queries live sources; pass `timeoutMs` (up to 6
hours) to extend an individual run beyond its agent default.
Trusted project definitions override user definitions, which override bundled
agents. Project agent files are ignored until Pi trusts the checkout.

Subagent children run in `auto` mode because they are headless and cannot
answer permission prompts, even when the parent is in default/ask/plan mode.
The parent's per-call approvals do not gate child mutations; delegate only
work you intend to authorize, and explicitly assign read-only tasks when
needed. Hard blocklists still apply in children. Child sessions never receive
the `subagent` tool, so nested delegation is unavailable.

AIO starts child sessions with the same agent that you started: Pi, PiG,
Pi-Bolt, or another Pi build. That agent does not have to be on `PATH`. AIO uses
`pi` on `PATH` only when it cannot start the current agent again, for example in
an SDK application. To use a different executable, set `AIO_SUBAGENT_PI_BINARY`.

This intentionally reduced runtime does not include chains, dynamic fanout,
agent-driven resume/steer, scheduling, acceptance gates, persistent agent
memory, or automatic model fallbacks. Without `isolation: "worktree"`, keep
parallel children read-only in a shared checkout and use one writer for
changes.

Do not load standalone `pi-subagents` alongside AIO because both packages
register a tool named `subagent`.

## Background shell tasks — `background` tool, `/bg`

The agent can run a shell command in the background and keep working. Use it
for dev servers, watchers, and slow builds or test runs.

```text
background({ action: "start", command: "npm run dev" })   → Started bg-1 (pid 4123)
background({ action: "output", id: "bg-1" })              → output since the last read
background({ action: "output", id: "bg-1", wait: 60 })    → wait up to 60s for exit
background({ action: "list" })
background({ action: "stop", id: "bg-1" })
```

- `start` accepts an optional `timeout` in seconds. A command that ends within
  0.5 s reports its result directly, like `bash`.
- When a task exits on its own, the agent gets a message with the exit code
  and the output tail. This message starts a new turn if the agent is idle.
- `start` uses the same gates as `bash`: the hard blocklist and the permission
  mode (approval in default mode, read-only commands only in ask/plan).
  rtk and hypa do not rewrite background commands, so output stays raw.
- Output stays in memory (512 KB per task, ANSI codes removed). Up to 10 tasks
  can run at the same time. Nothing is written to disk.
- All tasks stop when the session ends. Subagent children do not get the tool.
- A `⚙ N bg` pill shows the number of running tasks.
- `/bg` lists tasks and lets you show output or stop a task.
  `/bg output <id>` and `/bg stop <id|all>` do the same directly. If you stop
  a task, the agent learns about it at its next turn.

## Automatic session names

New sessions receive a short AI-generated title after their first successful
response, making them easier to identify in `pi --resume` and `/resume`.
One small, bounded background request uses the session's model and a text-only
snapshot of the first request and response. Naming never changes model context.
Existing sessions, forked/subagent sessions, and manually assigned names are
left alone; there is no bulk backfill. Use Pi's `/name` to choose your own title.
Naming is best-effort: failures, timeouts, or closing the session before the
request finishes leave it unnamed rather than interrupting your work.

The terminal title (and so the terminal tab) starts with the project:
`seeker · BMAD 3.6 build`. In a subfolder of a repository it shows
`repo/folder`, outside a repository `parent/folder`, and an unnamed session shows only the project.

## `!` bash shortcuts

Pi runs shell commands when your prompt starts with `!`:

```text
!ls -la
!git status
!!npm test
```

- `!command` — runs the command, shows output in the transcript, and sends it to the model
- `!!command` — runs the command and shows output, but excludes it from model context

Commands you explicitly type with `!` or `!!` are user-authorized and run via
Pi's native shell path in every permission mode. AIO does not evaluate them
against permission rules, the blocklist, or YAML hooks, and does not rewrite
them through RTK/Hypa. Agent-issued tool calls retain all their existing gates.
Other separately loaded extensions and Pi's own shell settings still apply.

While typing a `!` command, aio shows live feedback:

- Editor border switches to bash mode (green by default)
- Top border label: `! bash` or `!! hidden`
- Hint line below the editor with the parsed command preview
- Footer status: `!bash`

## Command blocklist

`aio` ships a hard blocklist for agent `bash` and `hypa_shell` calls: listed
commands never run, regardless of permission mode (even `auto`). Explicit user `!`/`!!`
commands bypass this gate. A blocked agent command fails with an error explaining
which rule matched — it cannot be approved, and the model is told about the
blocklist at the start of every turn so it does not waste attempts on it.

Config is JSON with union semantics (every source applies):

- Global: `~/.pi/agent/aio-blocklist.json`
- Project: `<project>/.pi/aio-blocklist.json`
- Recipe: the active recipe's `blocklist` key (see [Recipes](#recipes----recipe-name-recipe));
  a committed `.pi-recipe` keeps a repo's rules in the repo

```json
{
  "enabled": true,
  "entries": [
    "rm -rf /",
    { "pattern": "kubectl delete", "reason": "no cluster deletions" },
    { "pattern": "\\bgit push --force\\b", "regex": true, "reason": "no force push" },
    { "pattern": "^vault\\b", "regex": true, "match": "command", "reason": "no vault" }
  ]
}
```

- Plain string entries match as case-insensitive substrings of the command.
- Object entries take a `pattern`, an optional `regex: true` flag (the pattern
  is then compiled as a case-insensitive regular expression), and an optional
  `reason` shown in the block error.
- Each file's `enabled` flag (default `true`) gates only that file's entries;
  set it to `false` to disable a tier without deleting it.
- Matching is case-insensitive: `RM -RF /` hits a `rm -rf /` rule.
- Malformed JSON, entries, or regexes are skipped rather than fatal.

#### Match modes — `"match": "text" | "command"`

By default (`"text"`) a rule tests the **whole command text**, including
quoted arguments, `-m` messages, and heredoc bodies, so `rg -n 'vault' src`
or `jj describe -m 'never run npm run test:stack'` hit a `\bvault\b` or
`test:stack` rule. Opt into `"command"` to test only the commands the shell
would actually run. Set it per entry, or at the top level of a file (or
recipe `blocklist`) as the default for that file's entries; an entry's own
`match` wins, and any unknown value means `"text"`.

In command mode the command is split into segments on unquoted `;`, `&`,
`&&`, `||`, `|`, newlines, `( )`, `{ }`, `$( … )`, backticks and `<( … )`;
substitutions are segmented recursively. Quoted text, redirections, and
comments never start a segment. Heredoc bodies and here-strings are dropped
unless they feed a shell (`bash`, `sh`, `zsh`, `dash`, `fish`, `ksh`), and
`bash -c '…'`/`eval '…'` scripts are segmented too. A rule matches if it
matches either form of any segment:

- `full` — the segment from its start, with leading `VAR=value`
  assignments (and `export VAR=…`);
- `program` — from the real program name on, after stripping assignments
  and wrappers: `env`, `sudo`, `command`, `exec`, `time`, `nice`, `nohup`,
  `timeout DURATION`, `xargs`, `npx --yes`/`-y` (keeping `npx`), the
  `perl -e 'alarm N; exec @ARGV' <cmd>` timeout idiom, and
  `mise x|exec [flags] [tool@version…] -- <cmd>`. The script of
  `mise x -c '<script>'` is segmented like `bash -c`; other mise subcommands
  (`mise run`, `mise install`) stay `mise`.

Write command-mode patterns **anchored at the program**: `^vault\b`,
`^git\s+(commit|push)(?![\w-])`, `^(npx\s+)?playwright\b`,
`^(export\s+)?RR_TEST_RUNNER\s*=`. Quotes are removed before matching, so
`'vault' login` is still `vault login`. Unanchored patterns still work but
also match arguments within a segment. Expansions (`$VAR`) are not
evaluated, and other interpreters (`python -c`, `node -e`, `find -exec`)
are opaque arguments.

**Fail closed.** If the command cannot be segmented reliably, any active
command-mode rule blocks it outright, because nothing hidden in an unreadable
command is ever let through. That covers unbalanced quotes, an unterminated
`$(`/backtick/`${`, a heredoc whose terminator never appears, a shell that
reads its script from a pipe or redirect (`curl … | sh`, `bash < x.sh`),
`source`/`.` of a file, `env -S`, and a program name built from an expansion
(`$TOOL args`, `"$HOME"/bin/x`, `$(which x)`, backticks), since expansions
are never evaluated. Rewrite such a command so each step
is visible (for example, run the script's commands directly). A specific
`text`-rule hit is reported first when one exists.

Block errors for command-mode hits name the matched segment (up to 120
characters), so a false positive is obvious. The turn-start context lists each
rule's origin and mode.

The config is re-read on every check, so edits apply immediately — no reload
needed. Cursor host replay calls (`cursor-replay-*`) are exempt because they
only display work that already ran outside Pi's gate.

## Permission modes (Shift+Tab)

Cycle with **Shift+Tab**: default → ask → plan → auto → default

| Mode    | Edit/Write/Patch | Agent mutating bash | Reads |
| ------- | ---------------- | ------------------- | ----- |
| default | prompt           | prompt              | allow |
| ask     | disabled         | blocked             | allow |
| plan    | disabled         | blocked             | allow |
| auto    | auto-approve     | auto-approve        | allow |

Both `bash` and `hypa_shell` use these checks, including calls reached through
other tools. Python/Node scripts and commands outside the simple read-only
allowlist require per-call approval in default mode (and fail closed without
UI). Compound commands, pipes, redirections, substitutions, and execution-capable
wrappers also require approval rather than trusting a safe-looking prefix.
Git diff/log/show require approval because configured external-diff/textconv
helpers can execute code implicitly. Even quoted shell metacharacters take this conservative path. Ask/plan block
these commands; auto permits them. Explicit user `!`/`!!` commands are unchanged.

### Changes outside the working directory

`edit`, `write`, and `apply_patch` may change anything inside the session's
working directory and its subdirectories. A target anywhere else (an absolute
path, `../sibling`, `~/…`, or a symlink inside the project that points out of
it) needs **manual approval in every mode, including auto**. The approval
prompt is marked *outside the working directory* and offers:

- **Allow once** — this call only;
- **Allow this folder for the session** — this call, plus later changes under
  the target's folder until the session ends (`/new`, resume, or exit);
- **Block** — the agent gets an error naming the path.

In default mode this replaces the normal prompt, so you are asked once.
Without a UI to ask (print/JSON runs, subagent children) such changes are
blocked. Paths are resolved like Pi's file tools (`@` prefix, `~`, relative to
the cwd) and canonicalized through symlinks. Every `apply_patch` target,
including move destinations and unified-diff files, is checked. This guard
covers the file tools only: shell commands (`bash`, `hypa_shell`) follow the
mode rules above and the [command blocklist](#command-blocklist).

Ask mode is passive Q&A and exploration: it can inspect the codebase and answer
questions, but it cannot mutate state and does not start plan extraction or
execution flows. Plan mode has the same read-only boundary but instructs the
agent to produce a numbered implementation plan.

### Commands

- `/default`, `/ask`, `/plan`, `/auto` — switch mode directly
- `/mode [name]` — selector or direct switch

Auto mode only suppresses permission prompts; it does not submit follow-up messages
or continue the agent automatically.

For `cursor/*` models, Cursor's headless host tools execute outside Pi's
`tool_call` gate. The extension therefore enables pi-cursor-sdk's overlapping
built-in bridge and directs default-mode mutations through `pi__edit`,
`pi__write`, `pi__apply_patch`, and `pi__bash`, where the normal approval prompts
apply. If Cursor
uses a host mutation anyway, Pi cannot retroactively block it; the extension
shows a warning when the completed replay reaches Pi instead of presenting a
misleading after-the-fact approval dialog.

### Todo tool

During plan execution, the `todo` tool can manage the active plan steps:

- `list` — show all steps
- `toggle` — mark a step done or undone using `step`
- `create` — add a step using `text`, optionally at a 1-based `position`
- `rename` — replace a step's text using `step` and `text`
- `reorder` — move `step` to a 1-based `position`; all steps are renumbered
- `delete` — remove `step`; remaining steps are renumbered

### Flag

```bash
pi --permission-mode ask
pi --permission-mode plan
```

## Interaction styles (`/style`)

A style changes how the agent works with you; it never changes what tools may
do. Permission modes still own that, and any mode can be combined with any
style (for example plan + collaborate, or ask + tutor).

Styles are **off by default**. Every new session starts with `none`; there is no
flag, setting, or shortcut that enables one. Run `/style <name>` to turn a style
on for the current session. Resuming that session or moving around its tree
restores the style chosen on that branch. Subagents never inherit a style.

| Style       | What the agent does                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| none        | Default behavior: no extra interaction guidance                                                           |
| collaborate | Builds the work with you in small, reviewable increments: agrees on the approach first, makes one change per turn, then stops for your review. Surfaces decisions with 2-3 options and a recommendation via `ask_user_question` and uses your domain knowledge |
| tutor       | Teaches the current task in small steps, explains the reasoning with concrete examples, invites you to predict, explain, or try something, then pauses and gives feedback before continuing |
| concise     | Gives direct answers with minimal commentary: key decisions, blockers, results, and verification; expands when you ask for detail |
| ste         | Uses Simplified Technical English principles from ASD-STE100: short sentences, clear instructions, active voice, and consistent terms |

Tutor adapts to your familiarity and learning goals: explain a step → invite
your participation → wait for your attempt → discuss it and build on it. It
offers progressively more help when you are stuck, including the full answer
when needed, rather than testing you without teaching first. You can reason in
chat while the agent handles the tools, or agree to a small hands-on exercise.
It does not leave unfinished code or `TODO(human)` markers without your agreement,
force a quiz on every action, or add formulaic tip boxes and recaps. Say "just do
it" or "just answer" to skip participation for the current task.

In ask and plan mode, tutor keeps exercises in chat and never edits files or
plants markers. In plan mode, the final plan remains the stopping point.
Collaborate in plan mode co-designs the plan with you before emitting it, and
shapes it as reviewable increments.

Collaborate works iteratively. For non-trivial work, the agent first discusses
how to break down the problem and the order of the steps. Then it makes one
increment per turn, verifies it, and ends the turn. It reports what changed,
where, the verification result, and the proposed next increment. You review the
change and reply before it continues. The agent sizes each increment by context,
not a fixed line or file limit. Auto mode and default-mode edit approvals do not
remove these review stops. Say "continue through the rest" or "just do it" to
let it finish the remaining steps in one run.

Concise skips routine tool narration, filler, and repeated summaries—not required
clarifications, approvals, warnings, or checks. Plan mode still produces an
actionable numbered plan. Ask for more detail whenever you want it.

STE uses [ASD-STE100 Simplified Technical English](https://www.asd-ste100.org/)
writing principles for questions, updates, explanations, answers, and documentation.
It uses up to 20 words per instruction sentence and 25 per descriptive sentence,
one instruction per sentence, active voice, simple verbs, and consistent terms.
It avoids idioms and contractions. Code, commands, paths, identifiers, and quoted
text stay exact. Technical detail, warnings, approvals, checks, and required plan
formats remain intact.

This is writing guidance, not a compliance checker. Full ASD-STE100 compliance
also requires its controlled dictionary, approved meanings and parts of speech,
and technical-term rules. The style does not certify compliance.

The active style appears beside the mode: in the frame's top border
(`▶ Auto · ✎ Tutor`), in the legacy status line, or as a `style` footer status
when the status line is disabled.

- `/style` — selector
- `/style collaborate`, `/style tutor`, `/style concise`, `/style ste` — switch directly
- `/style none` (or `/style off`) — turn the style off

`mentor` is the former name: `/style mentor` remains an alias for `tutor`, and
saved mentor selections restore as tutor. Menus, completions, and new session
entries use `tutor`.

`humanised` is replaced by `ste`: `/style humanised` remains a compatibility
alias, and saved humanised selections restore as STE. Menus, completions, and
new session entries use `ste`; the display label is Simplified Technical English.

## Minimalist frame interface

`aio` ships its own proprietary minimalist editor frame (vendored from
[pi-zentui](https://github.com/lmilojevicc/pi-zentui), MIT — see
`frame/UPSTREAM.md`). It replaces Pi's editor with a labeled rounded frame
embedding live metadata — permission mode, session name, turn timer, cost,
model, thinking level, context percent, provider quota, git
branch/dirty/ahead/behind, and path — directly in the border, in Pi's own
theme colors. The frame wraps aio's queue/`!bash`
editor rather than replacing its behavior, so autocomplete, queue
interruption, and bash hints keep working, and pending queue rows render
inside the frame above its bottom border.

Quota appears automatically: the Codex 5-hour/weekly windows (`5h 88% | week
97%`) poll the native `openai-codex` usage endpoint whenever that route is
active — no configuration — and the generic `aio.statusLine.providerUsage`
providers supply other providers. Both occupy the same slot after the context
percent, and both disappear when their provider is not active.

There is no configuration surface: the frame's style is code-owned
(`frame/render.ts`). When a separately installed standalone Zentui already
owns the editor, aio detects it and stays out to avoid duplicate UI owners;
remove the standalone package from Pi settings when possible.

Aio's mode, effort, and provider-quota state render as extension statuses (or,
for quota, an above-editor widget) rather than duplicating what the frame
already embeds. The former bundled Zentui integration, its `/zentui`
command, and the zentui.json seeding contract are gone.

### Unified AIO visual system

AIO's own custom surfaces use the same theme-aware visual language instead of
looking like separate plugins:

- Mutation reviews use pinned accent-rail headers, colored diff rows, explicit
  allow-once/enable-auto/block tiers, sticky controls, and narrow-width fitting.
- Write/edit/patch cards and Bash/read/ls/find/grep output share branded headers,
  state glyphs, consistent metadata separators, and responsive summaries.
- Queue, goal, and subagent widgets render compact live dashboards with bounded
  rows and ANSI-aware width guarantees.
- `/pick` (code blocks and quotes) uses framed preview sections and selected-row treatment matching the
  editor; questionnaire tabs carry the same accent rail.
- `!bash` keeps command text in the editor only and publishes one compact status,
  eliminating the old repeated command echo below the editor.

The shared primitives live in `ui/chrome.ts` and use Pi semantic theme roles, so
custom themes remain authoritative.

## Legacy status line and provider quotas

The frame is the primary visual owner. Aio retains its former quiet single-row
footer as a compatibility fallback only when the frame is absent. Its layout
is:

```text
Plan · ⌂ pi-aio · ⎇ main · ◫ 42% · ⚡ effort:max · ◈ cursor:local · fast:on · ◇ cursor/composer-2.5
```

Configure it in Pi settings (`~/.pi/agent/settings.json` or project
`.pi/settings.json`):

```json
{
  "aio": {
    "statusLine": {
      "enabled": true,
      "segments": ["mode", "path", "git", "context", "effort", "statuses", "cursor", "quota", "model"],
      "path": "basename",
      "workingMessage": "minimal"
    }
  }
}
```

| Field | Purpose |
| ----- | ------- |
| `enabled` | Enables aio fallback/status data; the frame still owns visuals when present |
| `segments` | Ordered list: `mode`, `path`, `git`, `context`, `effort`, `statuses`, `cursor`, `quota`, `model`, `tokens`, `cost` |
| `path` | `basename`, `abbreviated`, or `full` |
| `workingMessage` | `minimal` (default), `verbose` (streaming stats), or `off` |
| `statusKeys` | Optional allowlist for extension status keys |
| `providerUsage` | Optional per-provider quota endpoint, auth, headers, refresh interval, and response mappings |

Quick toggles for the fallback/data layer:

- `/status-line` — enable/disable aio's legacy status data
- `/status-line minimal` or `/status-line verbose` — fallback working-message style

With the frame active, extension statuses (`!bash`, goals, hooks, etc.) render
in Zentui's statuses-only row below the editor when a standalone Zentui is
installed, or via the muted status row otherwise. Thinking effort and
permission mode are embedded in the frame's border metadata and are not
duplicated as footer statuses. Without the frame, the legacy footer keeps its
dedicated effort/Cursor segments and 70%/90% context coloring.

### Custom provider quota usage

The optional `providerUsage` block fetches a quota endpoint for the active
model provider. Provider keys must match the provider id shown in the model
segment. Response mappings are dot-separated JSON paths. Requests are cached,
have a bounded timeout, fail silently, and keep the last successful value on a
transient error. Header values support `$VAR` and `${VAR}` environment
references (but never shell commands). Set `auth: "pi-oauth"` to read the
bearer token from the OAuth credentials Pi stored during `/login`
(`<agentDir>/auth.json`, sent with the `anthropic-beta: oauth-2025-04-20`
header) instead of templating it from the environment — the token rotates, so
it is re-read per request. `authAccount` overrides the auth.json provider key,
which defaults to the provider key itself (so `anthropic-2` from pi-multi-pass
reads its own entry). Each provider may also set `refreshIntervalMs` to
override the global interval; subscription usage endpoints rate-limit
aggressively (Anthropic's 429s after a handful of requests), so give them a
slower cadence than the 60s default. Failed attempts back off for the same
interval instead of refetching on every lifecycle event.

For example, a custom provider named `synthetic` can use Synthetic's quota API,
showing both the request quota and the weekly credit window from one response:

```json
{
  "aio": {
    "statusLine": {
      "providerUsage": {
        "refreshIntervalMs": 60000,
        "timeoutMs": 5000,
        "providers": {
          "synthetic": {
            "endpoint": "https://api.synthetic.new/v2/quotas",
            "headers": {
              "Authorization": "Bearer ${SYNTHETIC_API_KEY}"
            },
            "windows": {
              "requests": {
                "label": "synthetic",
                "mapping": {
                  "used": "subscription.requests",
                  "limit": "subscription.limit",
                  "renewsAt": "subscription.renewsAt"
                }
              },
              "weekly": {
                "label": "wk",
                "mapping": {
                  "text": "weeklyTokenLimit.remainingCredits",
                  "renewsAt": "weeklyTokenLimit.nextRegenAt"
                }
              }
            }
          }
        }
      }
    }
  }
}
```

A Claude Pro/Max subscription authenticated through `/login anthropic` (and
`pi-anthropic-auth`) needs no environment variable at all — `auth: "pi-oauth"`
reads the stored OAuth token, and `usedPercent` maps the endpoint's
percent-used windows:

```json
{
  "aio": {
    "statusLine": {
      "providerUsage": {
        "providers": {
          "anthropic": {
            "endpoint": "https://api.anthropic.com/api/oauth/usage",
            "auth": "pi-oauth",
            "refreshIntervalMs": 300000,
            "windows": {
              "fiveHour": {
                "label": "5h",
                "mapping": {
                  "usedPercent": "five_hour.utilization",
                  "renewsAt": "five_hour.resets_at"
                }
              },
              "sevenDay": {
                "label": "7d",
                "mapping": {
                  "usedPercent": "seven_day.utilization",
                  "renewsAt": "seven_day.resets_at"
                }
              }
            }
          }
        }
      }
    }
  }
}
```

Each mapping may provide `used`, `limit`, `remaining`, `usedPercent`,
`renewsAt`, and/or `text`. When `used` and `limit` are available, aio computes
the remaining percentage; `usedPercent` inverts a percent-used value
(`remaining = 100 - usedPercent`, clamped to 0–100) for endpoints like
Anthropic's that only expose utilization. `text` can map a provider-formatted quota string (for example
`"$23.21"`) verbatim. With the frame active, quota embeds in the pill's top
border right after the context percent. In fallback mode it renders inside
one `quota` segment. Values are joined by `·` and color by the
window closest to exhaustion. A provider entry with a single top-level `mapping`
instead of `windows` keeps working as a one-window shorthand. Quota output is
omitted when the active provider has no configuration or nothing has been fetched
successfully.

To migrate off `pi-powerline-footer`, remove it from `packages` in Pi settings,
delete any `powerline` block, and reload extensions.

## Message queue

`aio` makes pi's message queue visible and actionable while the agent is
busy. Messages you type during a run are queued by pi as steering
(`enter` / `alt+enter`) or follow-up messages; aio mirrors that queue and
renders it as a numbered list below the input box:

```text
 QUEUE · 2 pending messages · Enter sends next
  1 · fix the parser off-by-one · steer
  2 · then run the full test suite · follow
```

With the frame active, the queue renders as framed rows inside the editor
frame, above its bottom border:

```text
├─ queue · 2 pending messages · Enter sends next ─────┤
│ 1 fix the parser off-by-one                steer │
│ 2 then run the full test suite             follow │
╰──────────────────────────────────────────────────╯
```

Steering entries are delivered after the current turn; follow-ups after the
run finishes. Long messages show a first-line preview; more than five pending
messages collapse into a `+N more` row.

Pressing `enter` while the input box is **empty** interrupts the current run
and, once the aborted run settles, sends the next pending message as a fresh
prompt — deterministically, never racing the abort unwind (the rest stay
queued with their original steer/follow-up semantics and are re-queued once
the new run starts). If the send fails to start a run, the pending messages
are restored to the editor exactly once, so nothing double-sends. Pi's
default behavior — `esc` to interrupt and dump the queue back into the
editor, `alt+↑` to edit the queue — still works untouched.

Commands:

- `/queue` or `/queue status` — show the pending queue
- `/queue off` — hide the widget and disable Enter-on-empty interrupt
- `/queue on` — re-enable

The queue editor extends the `!bash` hint editor, so bash-mode hints keep
working. The mirror tracks queue additions and deliveries via pi events; in
the rare cases it cannot (messages queued during compaction, or across an
extension reload) the widget simply hides and pi's built-in dim queue lines
above the editor remain the fallback.

## Goals (`/goal`)

Give the agent a goal, and it works on it until the goal is done.

```text
/goal add a dark mode toggle to the settings page
```

1. The agent reads the request. If an important detail is unclear, it asks
   you first with `ask_user_question`. If the request is clear, it does not ask.
2. The agent proposes a precise objective and its done criteria. You confirm
   the goal, and the agent starts the work.
3. When a turn ends, AIO tells the agent to continue. The agent keeps working
   without a prompt from you.
4. When the agent reports the goal as done, one independent review call checks
   the claim against the done criteria, the conversation, and `git status`. If
   the review rejects the claim, the agent gets the open points and continues.

The loop pauses when you press Esc, when the model stops with an error, after
50 automatic continuations, after 3 rejected reviews, or when the agent reports
that it is blocked and needs you.

| Command | Action |
|---|---|
| `/goal <text>` | Start a new goal (asks first if one is unfinished) |
| `/goal` or `/goal status` | Show the goal, its state, and the last review |
| `/goal pause` | Stop the loop |
| `/goal resume` | Start the loop again and reset the continuation count |
| `/goal cancel` or `/goal clear` | Drop the goal |

A goal belongs to its session. It is stored in the session file, so another
session in the same folder does not see it. When you open the session again,
the goal is paused until you run `/goal resume`. There are no settings files.

## By the way (`/btw`)

Quick aside questions while the agent is busy. Type `/btw` plus a question
and the session model answers it in one isolated background call — the main
run is never interrupted, queued, or steered, and nothing about the question
or answer enters the agent's LLM context. Pi executes extension commands
immediately even mid-flow, so it works the same whether the agent is
streaming or idle.

```text
/btw why is this input not aligned with the synthetic variable?
```

The answer surfaces on chrome-composed layers that match the rest of aio:

- A **card above the editor** — pending first (`↯ asking gpt-5 · 4s`, live),
  then the answered card with the question and the wrapped answer. It
  auto-hides after 60 seconds; asking again replaces it.
- A **one-line toast** when the answer lands — easy to catch while watching a
  stream scroll by.
- A permanent **`BY THE WAY` transcript box** with the question, the full
  answer, and its provenance. Custom entries never enter LLM context, so the
  main agent never sees it.

```text
╭─ BY THE WAY ───────────────────────────────╮
│ ✦ why is this input not aligned…?          │
│                                            │
│ The synthetic variable is built from the    │
│ older payload schema (v2); the input was    │
│ generated against v3.                      │
╰────────────────────────────────────────────╯
  · answered mid-flow · openai/gpt-5 · 1.2k tok · 3.4s
```

While the side call runs, the minimalist frame shows a transient
`↯ btw asking` pill in its border (falling back to a footer status without
the frame).

The side model gets bounded context — never the live transcript: a digest of
the recent flow (user/assistant text, tool-call one-liners, tool-result
tails; 40 newest messages within a 12k-char budget) plus a workspace snapshot
(root listing and the largest files by size, capped at 2,500 files), all
packed under a 28 KB prompt cap. That is enough for questions like
`/btw what is chunkiest in this repo` or
`/btw what is this config file even for` without tool access. If the context
cannot answer, the reply says what is missing instead of inventing details.

Failure semantics: a failed side call clears the card and toasts the error —
nothing is appended. Asking again replaces an in-flight question (last wins).
The side call runs on the session model with its own abort controller:
pressing `esc` to interrupt the main flow never cancels it; shutdown and
replacement do. There is no settings file and no sub-model pin.

Commands:

- `/btw <question>` — ask the side question
- `/btw` — usage plus in-flight state

## Advisor

The `advisor` tool lets the working model consult a stronger model for
strategic guidance. The advisor reads a curated transcript and returns a
verdict (`On track`, `Course-correct`, or `Not done yet`) and up to five
action items. It cannot call tools. The design comes from
[pi-advisor](https://github.com/RimuruW/pi-advisor) (MIT).

The active recipe controls the advisor. If the recipe has no `advisor` key,
the advisor is off. If the key names a model, the advisor is always on:

```json
{
  "recipes": {
    "work": {
      "model": "anthropic/claude-sonnet-4-5",
      "advisor": "anthropic/claude-opus-4-5:high"
    },
    "deep": {
      "advisor": {
        "model": "openai/gpt-5",
        "reasoning": "xhigh",
        "maxUsesPerRun": 3,
        "maxTokens": 16384,
        "maxContextMessages": 18
      }
    }
  }
}
```

- The string form is `provider/model[:reasoning]`. The reasoning level
  defaults to `high`. `false`, `"off"`, and `null` also mean off.
- The object form also sets limits. `maxUsesPerRun` (default 3) caps
  consultations per agent run. `maxTokens` (default 16384) caps the advisor
  output, thinking included. `maxContextMessages` (default 18) caps the
  transcript messages that the advisor reads.
- The working model decides when to call the advisor. Typical points are
  after the first exploration (`initial`), when stuck (`recovery`), and
  before it reports completion (`final-check`). Without a stage, the tool
  detects the stage from recent tool activity.
- The advisor sees user and assistant text, short summaries of recent tool
  results, the working model's system prompt (bounded), and the active tool
  list. It does not see full tool outputs or images.
- Subagent children inherit the parent's advisor through `AIO_ADVISOR`.
  AIO adds `advisor` to the agent's tool allowlist while it is on.

Commands (a session override of the recipe):

| Command | Effect |
| --- | --- |
| `/advisor` or `/advisor status` | Show the state, the model, the source, and the uses in this run |
| `/advisor on [provider/model[:reasoning]]` | Turn the advisor on for this session. Without a model, it uses the recipe model. A given model keeps the recipe limits. |
| `/advisor off` | Turn the advisor off for this session |
| `/advisor reset` | Remove the override and follow the recipe again |

The override is saved on the session branch, so a resumed session keeps it.
A `/recipe` switch or `/recipe off` removes the override. There is no
`/advisor ask`: use `/btw` for a manual side question to the session model.
`/recipe status` shows the configured advisor and whether the tool is on.

## Handoff (`/handoff`)

`/handoff` moves your work to a new, focused session. It does not compact
the current session. The session model writes a prompt for the next task
from the conversation. AIO shows it as a proposal, as plan mode does, and the
new session starts only when you confirm. The design comes from
[pi-handoff](https://github.com/jalbarrang/pi-handoff) (MIT).

```text
/handoff now implement this for teams as well
/handoff execute phase one of the plan
/handoff check other places that need this fix
```

1. Type `/handoff` and the goal for the new session. Without a goal, AIO
   asks for one.
2. If the folder has a `.pi-recipe` that is not trusted yet, answer the
   trust question.
3. Wait for the prompt. In the TUI, press `esc` to cancel.
4. Read the `HANDOFF PROPOSAL` card in the transcript. Then choose one item
   from the menu:
   - **Start the new session** — create the session with this prompt.
   - **Edit the prompt** — change the prompt in the editor dialog. A changed
     prompt shows as a new card revision.
   - **Refine with feedback** — tell the model what to change. The model
     writes a new revision. A failed refinement keeps the previous draft.
   - **Cancel** (or `esc`) — stop. The current session does not change.
5. Review the prompt in the editor of the new session, then press `Enter`.

- The prompt includes the context, the files, and the next task. It also
  includes a link to the previous session JSONL file. The next agent can
  use `read` or `rg` on this file to find a detail that the summary does not
  contain. An unsaved session has no link.
- After a compaction, the prompt uses the compaction summary and the newer
  messages. Hidden AIO instructions are not included. A very long history
  keeps its start and its newest part (60% of the model context window).
- The proposal cards are not part of the model context. The card also shows
  the recipe, model, and settings that the new session gets.
- The new session records the previous session as its parent. It keeps the
  model, the thinking level, the recipe (`off` included), the `/advisor`
  override, and the `/style`. The permission mode starts as in any new
  session.
- A trusted `.pi-recipe` default in the current folder is enforced in the
  new session. It replaces the old recipe and wins over a launch `--recipe`
  flag. The recipe values for model, thinking level, style, and advisor
  replace the old values. The old values carry over only for keys that the
  recipe does not set.
- A running pi cannot change its extension set or model scope. If the
  `.pi-recipe` recipe sets them and this launch did not start with that
  recipe, AIO shows a warning. After the first reply, restart with the
  `pi --session <file>` command in the warning.
- An untrusted, denied, or invalid `.pi-recipe` is not enforced. The card
  shows why, and the old settings carry over. `--no-approve` skips the file.
- A `HANDOFF` note at the top of the new session shows the goal, the source,
  and the enforced recipe. The note is not part of the model context.
- Run `/handoff` only when the agent is idle. A new session stops a running
  turn, so AIO refuses while the agent works.
- `/handoff` needs the TUI or an RPC host. RPC hosts get no loader. Use
  `/handoff` instead of a separately installed pi-handoff package, because
  both register the same command.

## Pretty built-in tools

`aio` replaces Pi's built-in `read`, `bash`, `ls`, `find`, and `grep` tool
definitions. Text reads, listings, file searches, and content searches execute
through RTK; Pi's native implementations are used only when RTK cannot execute
or when RTK cannot represent the result (for example, an inline image).

- **`read`** — RTK-backed text reads with collapsed line-count summaries and
  expanded line-numbered Shiki highlighting; image reads retain Pi's native
  inline image rendering.
- **`bash`** — colored `exit 0`/`exit 1` summaries, elapsed time, line counts,
  and expanded command output.
- **`ls`** — RTK-backed directory listings with Nerd Font icons and tree-oriented
  expanded output.
- **`find`** — RTK-backed file search with grouped results and native `fd`
  fallback only for patterns RTK cannot represent or when RTK cannot execute.
- **`grep`** — RTK-backed recursive content search with file grouping, line
  numbers, literal/extended-regex modes, highlighted matches, and context lines.
- **GNU grep guard** — bare `grep`/`egrep`/`fgrep` invocations in the `bash`
  tool are blocked with a nudge to use the `grep` tool or `rg -n`. Set
  `PRETTY_BASH_GREP_GUARD=0` to allow them.
- **`@file` completion** — FFF-ranked file suggestions while composing prompts.

Tool result bodies start collapsed. Press **Ctrl+O** (`app.tools.expand`) to toggle
full output. Pi also recognizes **Ctrl+Shift+O** for expanding all tool output in
supported builds.

FFF initializes for the current project at session start and stores its frecency
and history data under `<agent-dir>/aio/fff/`. Use these maintenance commands:

```text
/fff-health
/fff-rescan
```

All five enhanced tools are enabled by default. Configuration environment variables:

- `PRETTY_BASH_GREP_GUARD=0` — allow GNU grep in the `bash` tool (blocked by default).
- `PRETTY_DISABLE_TOOLS` — comma-separated optional renderers to leave untouched.
  RTK-covered `read`, `ls`, `find`, and `grep` cannot be disabled through this setting.
- `PRETTY_ENABLE_TOOLS` — explicitly enable optional tools if defaults change.
- `PRETTY_THEME` — Shiki theme; otherwise the active Pi theme or `github-dark`.
- `PRETTY_ICONS=none` — disable Nerd Font icons.
- `PRETTY_MAX_HL_CHARS`, `PRETTY_MAX_PREVIEW_LINES`, `PRETTY_CACHE_LIMIT` —
  highlighting and preview limits.
- `PRETTY_CONFIG_DIR` — directory containing `aio-pretty.json`.

Optional `<agent-dir>/aio-pretty.json` background configuration:

```json
{
  "background": {
    "tool": "#1e1e2e",
    "error": "#2a1e1e"
  }
}
```

Do not load standalone `@heyhuynhgiabuu/pi-pretty` alongside `aio`: both packages
own the same built-in tool names and would register duplicate FFF commands.

## rtk shell rewriting

`aio` enforces [rtk](https://github.com/rtk-ai/rtk) routing wherever RTK has a
representation. Agent `bash` inputs are offered to `rtk rewrite`; `read`, `ls`, `find`, and `grep` invoke their RTK subcommands
directly. Commands for which RTK has no equivalent run unchanged because routing
them is impossible.

- **Agent `bash` tool** — an asynchronous `tool_call` hook rewrites the command
  after permission checks and before execution. This works independently of the
  pretty bash renderer.
- **`!command` and `!!command`** — run unchanged through Pi's native shell path;
  Pi still keeps `!!` output out of model context.
- **Read-only built-ins** — text `read`, `ls`, `find`, and `grep` calls execute
  through RTK even if their names appear in `PRETTY_DISABLE_TOOLS`.
- **Impossible RTK cases** — images retain Pi's native image path, file mutation
  tools remain native, and unsupported or unavailable RTK commands fail open to
  the existing implementation.

For agent calls there is no disable toggle or `RTK_DISABLED=1` bypass. Bypass assignments at
shell-command boundaries are stripped before rewriting. If RTK is missing, not
executable, times out, or has no equivalent, aio falls back to normal behavior and
warns once when the binary is unavailable. Permission modes remain responsible
for command gating.

### `/rtk` command

- `/rtk status` or `/rtk` — show enforced routing state and the detected binary.

The footer shows no rtk status; `/rtk status` reports on demand.

### Prerequisites

[rtk](https://github.com/rtk-ai/rtk) must be installed and on your `PATH`. `rtk
init` is not required — aio calls `rtk rewrite` directly. aio degrades
gracefully without it.

Do not load standalone `@sherif-fanous/pi-rtk` alongside `aio`; both rewrite
shell commands and would double-rewrite the same command.

## Hypa context compression

`aio` also routes tool output through [Hypa](https://github.com/Hypabolic/Hypa),
a local, deterministic context runtime. It compliments rtk rather than competing
with it:

- **rtk precedence** — hypa's bash rewrite registers after rtk's and skips
  commands rtk already claimed (`rtk ...`). It engages only where rtk has no
  equivalent, GenericWrapping those commands (`hypa -c "…"`) so their output is
  compressed with deterministic reducers and recorded as recoverable evidence.
- **`hypa_*` tools** — `hypa_shell`, `hypa_read`, `hypa_grep`, `hypa_find`, and
  `hypa_ls` run shell/file tools directly through the Hypa CLI with compression,
  evidence recording, and 50KB/2000-line output caps (truncated full output is
  saved to a temp file). In the default additive mode they sit alongside aio's
  pretty built-in tools; `HYPA_PI_MODE=replace` disables each builtin only while
  its matching `hypa_*` replacement is active.
- **`hypa_read` images** — png/jpeg/gif/webp files are sniffed by magic bytes and
  attached as vision content; opaque binary gets a sized notice instead of
  mojibake.
- **Optional MCP proxy bridge** — with `HYPA_PI_ENABLE_MCP_PROXY=1`, one compact
  `hypa_mcp_proxy` tool discovers (`list`/`search`), inspects (`schema`),
  invokes, and auth-checks upstream MCP servers configured in Hypa instead of
  dumping every upstream tool into context. Servers already configured directly
  in Pi are deduplicated by default.
- **Diagnostics** — `/hypa` shows extension mode, binary resolution, MCP proxy
  settings, and the last rewrite status.
- **Fail-open** — rewrite parse, timeout, and process errors pass the original
  command through unchanged; `Deny` blocks the tool call; `Ask` confirms in UI
  mode and follows `HYPA_PI_ASK_NON_INTERACTIVE` (`deny`/`allow`) otherwise.

### Hypa configuration

Environment variables override values in the optional JSON config file
(`HYPA_PI_CONFIG`, default `~/.hypa-pi/config.json`; `none`/empty disables file
loading). JSON fields are camelCase: `mode`, `binary`, `rewriteTimeoutMs`,
`askNonInteractive`, `mcpProxyEnabled`, `mcpProxyTimeoutMs`, `piMcpConfigPath`.

| Variable | Default | Description |
| --- | --- | --- |
| `HYPA_BIN` | bundled `@hypabolic/hypa`, then `hypa` | Hypa executable or absolute path |
| `HYPA_PI_MODE` | `additive` | `replace` disables builtins while their `hypa_*` replacement is active |
| `HYPA_PI_REWRITE_TIMEOUT_MS` | `5000` | `hypa rewrite` timeout |
| `HYPA_PI_ASK_NON_INTERACTIVE` | `deny` | Ask fallback when `ctx.hasUI === false` |
| `HYPA_PI_ENABLE_MCP_PROXY` | `0` | Enable `hypa_mcp_proxy` discovery/invocation |
| `HYPA_PI_MCP_PROXY_TIMEOUT_MS` | `10000` | Per-call proxy timeout |
| `HYPA_PI_MCP_CONFIG` | `~/.pi/agent/mcp.json` | Pi MCP config used for dedup |

### Hypa prerequisites

aio bundles [`@hypabolic/hypa`](https://www.npmjs.com/package/@hypabolic/hypa) as
a dependency, so Node.js 18+ (or Bun) with Linux/macOS/Windows on x64/arm64 is
enough — the platform-native binary is selected automatically, with `bin.js` via
the host runtime as fallback. Installing aio also runs a best-effort
`hypa/scripts/postinstall.js` that creates a user-level `hypa` shim in
`~/.local/bin` when no `hypa` is already on `PATH` (set `HYPA_PI_SKIP_CLI_INSTALL=1`
to skip).

Do not load standalone `@hypabolic/pi-hypa` alongside `aio`; its tools, hooks,
and `/hypa` command are absorbed here. Upstream is FSL-1.1-ALv2 licensed — see
`hypa/LICENSE-FSL` and `hypa/UPSTREAM.md`.

## Syntax-highlighted diffs

`aio` also owns the `write`, `edit`, and `apply_patch` tools and renders mutations
as Shiki-highlighted terminal diffs:

- **`edit`** — adaptive side-by-side old/new view with unified fallback on narrow
  terminals.
- **`write`** — unified stacked diff for overwrites and highlighted previews for
  newly created files.
- **`apply_patch`** — atomic multi-file add/update/delete/move operations with
  per-file diff previews.
- **Word-level emphasis** — brighter backgrounds identify the changed characters
  within paired removed/added lines.
- **Stale-edit guard** — blocks `edit` calls when any `oldText` is no longer present,
  forcing the agent to re-read instead of retrying stale text.
- **Large-diff fallback** — preserves diff structure while skipping expensive syntax
  highlighting above the configured limit.

Diff colors derive from the active Pi theme by default. Customize presets, colors,
hunk separators, line numbers, wrapping, indicators, or disabled tools through
project/global `pi-diff.json` files and `DIFF_*`/`PI_DIFF_*` environment variables.
See [`diff-tools/CONFIG.md`](diff-tools/CONFIG.md) for the complete reference.

Do not load standalone `@heyhuynhgiabuu/pi-diff` alongside `aio`, because both
packages register `write`, `edit`, and `apply_patch`.

## YAML hooks

`aio` ships YAML-configured hooks: run bash around tool calls, block risky
commands, add same-turn prompt context, and post UI notifications,
confirmations, and status entries from one `hooks.yaml` file. The
implementation is ported from
[pi-yaml-hooks](https://github.com/KristjanPikhof/pi-yaml-hooks) (MIT — see
[`yaml-hooks/UPSTREAM.md`](yaml-hooks/UPSTREAM.md)); the YAML contract and all
`PI_YAML_HOOKS_*` names are retained, with the retired user-bash setting ignored.

Config is two-tier with global-first merge and project overrides by hook `id`:

- Global: `~/.pi/agent/hook/hooks.yaml`
- Project: `<project>/.pi/hook/hooks.yaml` (loads only after `/hooks-trust`)

```yaml
hooks:
  - id: idle-notify
    event: session.idle
    actions:
      - notify: "Agent is idle"
  - id: guard-bash
    event: tool.before.bash
    conditions:
      - matchesAnyPath: "**/*.sh"
    actions:
      - bash: "./scripts/check-command.sh"   # exit 2 blocks the tool
```

- **Events** — `user.prompt.submit`, `tool.before.*`/`tool.after.*` (exact
  names or `*` wildcard), `file.changed` (synthesized from `write`, `edit`,
  `apply_patch`, and mutation-shaped bash commands), `session.created`,
  `session.idle`, and `session.deleted`.
- **Actions** — `bash` (JSON context on stdin, `PI_*` env injected, exit 2
  blocks on `tool.before.*`), `tool` (sends a follow-up prompt into the
  current session), `notify`, `confirm` (blocks a pre-tool hook when
  rejected), and `setStatus`.
- **Conditions** — `matchesCodeFiles`, `matchesAnyPath`, and `matchesAllPaths`
  over project-relative globs; `scope: all|main|child` filters session
  lineage; `async: true` moves bash-only hooks onto background queues.
- **Overrides** — a project file can replace (`override: <id>`) or disable
  (`override: <id>` + `disable: true`) a global hook by `id`.
- **Blocking** — a `tool.before.*` bash hook that exits 2, a rejected
  `confirm`, or `action: stop` blocks the tool call. `user.prompt.submit`
  hooks are synchronous, bash-only, and fail-open: successful stdout becomes
  system context for the same turn, capped at 64 KiB.
- **Async** — `async: true` (or `{ group, concurrency }`) queues bash-only
  hooks off the dispatch loop; not allowed on `tool.before.*`,
  `user.prompt.submit`, or `session.idle`.

Slash commands:

```text
/hooks-status      # active files, hook counts, trust state, log path
/hooks-validate    # validation errors grouped by global/project/imported
/hooks-trust       # add the current repo/worktree anchor to the trust store
/hooks-reload      # reload extensions; edits also refresh lazily per event
/hooks-tail-log    # log path plus a ready-to-run tail -F command
```

Config files are watched by stat fingerprint; a valid edit applies on the
next matching event without a reload, and an invalid edit keeps the last
good hook set. Startup appends a short hook-awareness note to the system
prompt (disable with `PI_YAML_HOOKS_PROMPT_AWARENESS=0`). Structured
logs are opt-in via `PI_YAML_HOOKS_DEBUG=1` or `PI_YAML_HOOKS_LOG_LEVEL`.

Important limitations (matching upstream):

- `command:` actions are unsupported and rejected at load time.
- `tool:` sends a follow-up prompt into the current session; it does not
  execute a tool or target another session.
- `action: stop` only takes effect on `tool.before.*`.
- Prompt hooks receive the expanded text prompt only; they cannot rewrite or
  block the submitted prompt.
- Human `!`/`!!` commands are never intercepted. The legacy
  `PI_YAML_HOOKS_ENABLE_USER_BASH` variable is accepted but ignored; tool hooks
  apply to agent-issued calls only.

## tuicr review loop

`aio` ports [@joelazar/pi-tuicr](https://github.com/joelazar/pi-tuicr) v1.1.0
(MIT — see [`tuicr/UPSTREAM.md`](tuicr/UPSTREAM.md)): review the diff in the
external `tuicr` terminal TUI, then hand the review comments straight back to
pi — no retyping objections into the chat.

Run `/tuicr` (or press **ctrl+shift+r**) and pick what to review:

| Choice | tuicr invocation |
| --- | --- |
| Uncommitted changes | `tuicr -w` |
| Branch vs base (+ uncommitted) | `tuicr -r base..HEAD -w` |
| Branch vs base | `tuicr -r base..HEAD` |
| Last commit | `tuicr -r HEAD~1..HEAD` |
| Pick commits | `tuicr` (commit selector) |
| Every tracked file | `tuicr -A` |
| Custom revset... | `tuicr -r <your revset>` |
| Pull request... | `tuicr pr <target>` |

The base branch is detected from `origin/HEAD`, falling back to
`origin/main`, `origin/master`, `main`, `master`; when none verifies, the
branch entries are hidden.

Pi's TUI suspends, tuicr takes the terminal for the review session, and when
it exits every comment created during that session is collected, numbered,
and prefilled into the editor:

```text
I reviewed your changes. Please address these comments:

1. `src/auth.ts:42` [BUG] - this throws when the token is missing
2. `src/auth.ts:88` - rename this to something less generic
```

Read it over and press enter when you're happy. Comments that already
existed in tuicr before the run are ignored, so an old review never comes
back a second time. If tuicr is missing or exits non-zero, aio says so and
stops rather than prefilling a half-built prompt. TUI mode only; tuicr has
to be on your PATH (everything else degrades gracefully — the integration
is optional).

Note the division of labor: aio's syntax-highlighted transcript diffs (above)
render individual `write`/`edit`/`apply_patch` calls inline as they happen;
tuicr is the interactive changeset review where you leave the comments that
go back to the agent.

## Open in Neovim

`aio` opens files in Neovim in a new Otty pane beside this session — for
when you want an agent-touched file in your editor immediately.

```text
/nvim src/index.ts          open at the top
/nvim src/index.ts:42       open with the cursor on line 42
/nvim src/index.ts:42:7     line 42, column 7
/nvim -r src/index.ts:42    read-only view (nvim -R)
```

The launcher chain opens an Otty pane split anchored
to this session's pane (`$OTTY_PANE_ID`) → tmux window → Otty tab →
macOS Terminal.app → the printed command. Neovim owns the pane afterward
(the pane runs `exec nvim`, so it stays in the editor until `:q`), and the
pane title is `nvim <basename>[:line]` so several open files are tellable
apart in the tab bar.

`/nvim` opens the file. The integration is a user-driven surface only:
the agent has no tool to open editor panes, so files are opened when
you ask for them (`/nvim src/index.ts:42`, or `-r` for a read-only
view). `path:line` and `path:line:col` shorthand work.

## Layout

```text
.
├── index.ts                 # wires all aio features
├── advisor/                 # advisor tool + /advisor (based on pi-advisor)
├── handoff/                 # /handoff to a new focused session (based on pi-handoff)
├── ask-user-question/       # structured question tool + TUI/RPC implementations
├── copy-widget/             # /pick parser + TUI overlay
├── diff-tools/              # write/edit/apply_patch diff rendering
├── effort/                  # /effort command + status
├── goals/                   # /goal loop with one review call
├── tuicr/                   # /tuicr review loop (ported from pi-tuicr)
├── init/                    # /init AGENTS.md bootstrap
├── nvim/                    # open files in Neovim in a new otty pane
├── permission-modes/        # Shift+Tab modes + plan flow
├── queue/                   # message-queue widget + Enter-to-interrupt
├── status-line/             # provider quota + legacy footer fallback
├── styles/                  # opt-in /style interaction styles
├── ui/                      # shared responsive accent-rail chrome
├── frame/                   # proprietary minimalist editor frame (vendored)
├── pretty-tools/            # pretty built-ins + FFF search
├── rtk/                     # rtk shell rewriting (/rtk + bash spawn hook)
├── subagents/               # child-agent discovery, execution, and lifecycle
├── session-naming/          # background AI titles for new sessions
├── user-bash/               # !/!! editor hints; native shell execution
└── yaml-hooks/              # hooks.yaml automation (ported from pi-yaml-hooks)
```

## Notes

- Remove standalone `@juicesharp/rpiv-ask-user-question`,
  `@pandi-coding-agent/pandi-effort`, `@aprimediet/permission-modes`,
  `@heyhuynhgiabuu/pi-pretty`, `@heyhuynhgiabuu/pi-diff`, `pi-subagents`,
  `pi-zentui`, and `@sherif-fanous/pi-rtk`
  packages from settings when installing this combined package, to avoid
  duplicate tools, commands, and shortcuts.
- Effort and permission mode are embedded in the frame's border metadata;
  extension statuses (`!bash`, goals, hooks) render in the muted status
  row when active.
- The vendored questionnaire source remains covered by its original MIT license
  in [`ask-user-question/LICENSE`](ask-user-question/LICENSE).
- The pretty-tool implementation is based on `@heyhuynhgiabuu/pi-pretty` and
  retains its MIT license in [`pretty-tools/LICENSE`](pretty-tools/LICENSE).
- The diff implementation is based on `@heyhuynhgiabuu/pi-diff` v0.7.6 and
  retains its MIT license in [`diff-tools/LICENSE`](diff-tools/LICENSE).
