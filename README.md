# Change Lens for Orca

A plugin for the Orca desktop app. It shows what a branch changes in a codebase's *structure*, not its lines: which packages were added or upgraded, which public API appeared, which CI jobs moved.

The renders come from GitHub Next's [Projections CLI](https://github.com/githubnext/projections), and the panel hosts its viewer live, so you can pan, zoom and click through the change without leaving Orca. Agents in Orca get the CLI too, as an MCP server.

![The Change Lens panel showing a NuGet dependency graph with added, removed and upgraded packages](media/cover.png)

The screenshots are of [MW-GC/EventManager](https://github.com/MW-GC/EventManager), a public repository.

## What it shows

A **projection** is one structural view of a repository that the CLI knows how to extract: its NuGet dependencies, a project's public API, its GitHub Actions jobs. A **render** is one projection compared between two commits.

| Part | What is in it |
| --- | --- |
| Top row | What you are looking at: a projection, then a workspace, **vs** what its branch is compared with. In a narrow panel the row wraps. Changing the projection or the comparison shows that render, and makes it first when there is none. The projection list says how each one draws, a graph or a table; that comes from the projection, not from a setting. **↻** renders again, and lights up when the branch has moved on since. |
| Counts | Beside the Explore and Changes tabs, with the repository and commit range of the render on the right: how many entities the render added, removed and changed. **Links** counts the relationships (graph edges) that changed alongside them. |
| Explore | The Projections viewer itself. Its toolbar switches between a diff, side by side, an animation, and before/after; **Changes / All** hides or shows what did not change. Click anything for its details. |
| Changes | Every changed entity as a list: changed first, then added, then removed. Each has its version move or signature and the project or file it belongs to. Type to filter. |
| Comparison (after **vs**) | Where the branch left the default branch, the previous commit, a recent branch or tag, or a ref you type. |
| Workspace | It follows the workspace focused in Orca until you pick another, and lists every git workspace on this machine under **Ready to render** or **Not set up**. Switching workspace shows its newest render; it never starts one. |
| Set up | For a workspace with no projections: the ones the CLI proposes for it, as a checklist. **Adopt** writes the ticked ones into the checkout. **Set up**, beside the projection list, opens the same checklist later with the adopted ones marked. |
| Footer | The version of the Projections CLI. **Install** appears beside it when the CLI is missing, and **Update** when a newer one is out. |
| Status bar | The newest render's counts, such as `+204 −20 ~73`. |

In Explore, drag the left edge of the details pane to resize it; double-click the edge to put it back. **Browser ↗** opens the render as a standalone page in your browser.

![Explore on a public API projection: a table of declarations with the added ones in green](media/screenshot-api.png)

## How it works

The plugin has two parts:

- A **worker** (a Node process that Orca starts) runs `projections` and `git`, keeps the renders on disk, and hands them to the panel in pieces.
- A **panel** (an HTML frame) shows them. It has no network or file access; everything it shows comes from the worker.

```mermaid
flowchart LR
  R["Your checkout"] --> C["projections compare --trust"]
  C -->|"page, embeddable page, comparison JSON"| D["Renders folder"]
  D --> W["Worker: src/worker.ts"]
  W -->|"pieces of at most 1 MiB"| P["Panel: src/panel.js"]
  P -->|"srcdoc frame"| V["The Projections viewer"]
  W -->|"Browser ↗"| B["Your browser"]
```

**Set up** lists candidates with `projections explore --list` and adopts them with `projections adopt --bookmarks 0`. Neither runs the repository's code; the first build happens when you render.

A render compares `HEAD` with the comparison chosen after **vs**. The default, **Branch point**, is where the branch left the default branch (`git merge-base HEAD origin/HEAD`), or the previous commit when those are the same. The other choices are the previous commit, one of the newest eight branches or six tags, or any ref or SHA you type. A projection added on the branch has no definition at the older commit, so the render then applies the head commit's definition to both sides (`--definition head`).

The viewer in the panel is the CLI's embeddable export (`--pr-artifact`), not its standalone page. Orca's panel frames refuse the `blob:` frames the standalone page uses; the embeddable one frames its renderer with `srcdoc`, which they allow. The panel sends it Orca's colors through the CLI's [embedding bridge](https://github.com/githubnext/projections/blob/main/docs/contracts/embedding-bridge.md), so the viewer follows Orca's theme. A render made with CLI 0.9.0 has no bridge and follows the system's light or dark setting until you render it again.

Only the newest render of each repository and projection is kept, and at most six of those. A render is about 10 MB. They live under `%LOCALAPPDATA%\change-lens\runs` on Windows and `~/.cache/change-lens/runs` elsewhere.

## What you need

| What | Version |
| --- | --- |
| Orca | 1.4.291 or newer (developed on 1.4.314) |
| Projections CLI `projections` | 0.11.0 or newer, on your `PATH`. The panel can install it for you, or see its [install guide](https://github.com/githubnext/projections/blob/main/docs/agents/install.md) |
| GitHub CLI `gh` | Any version with `gh attestation verify`. Only the panel's **Install** and **Update** need it, to check the download |
| A local git checkout | Open as a workspace in Orca |

The plugin itself installs no packages.

## Install

**In Orca:** open **Settings → Plugins**, choose **Add plugin → From a Git URL…**, paste
`https://github.com/MWG-Logan/orca-change-lens` into **Repository URL** and click **Install**.
Orca shows what the plugin can access; click **Enable plugin** to turn it on.

**From a terminal:**

```sh
orca plugin install MWG-Logan/orca-change-lens
```

It stops to show what the plugin can access and prints the command to approve it; run that.

It asks for one thing: reading Orca's workspace list, to find the checkouts on this machine. It also adds the `projections` MCP server to your agents.

Open it from its panel in the right sidebar, or `orca plugin open mwg-logan.change-lens`. Then pick a workspace at the top of the panel. If it is not set up, choose **Set up** and adopt some; then pick a projection, and it renders.

## Update

When a new release is out, its row under **Settings → Plugins** says *update available*: click
**Update** on it. From a terminal:

```sh
orca plugin update mwg-logan.change-lens
```

## What it can and cannot do to your repositories

- **Rendering runs the repository's own code.** Picking a projection or a comparison that has no render yet starts one, and so does **↻**; switching workspace or opening the panel never does. A render calls `projections compare --trust`, which lets a projection's extractor restore and build the project at both commits. Only render repositories you would build.
- **Adopt writes to your checkout, and nothing else does.** It adds one `projection.json` per projection under `.github/projections`, as new uncommitted files, only in a workspace Orca lists and only when you press it. The plugin never commits or pushes; its `git` calls are `merge-base`, `rev-parse`, `for-each-ref` and `cat-file`. Everything else it writes goes in its renders folder, apart from the CLI itself (below).
- **On Windows, Adopt also edits what the CLI wrote for .NET projections.** It adds five standard variable names to the definition's `execution.environment`: `PROCESSOR_ARCHITECTURE`, `ProgramFiles`, `ProgramData`, `APPDATA`, `LOCALAPPDATA`. Without `APPDATA`, the CLI gives `dotnet` an empty settings folder instead of yours, and a repository with no `nuget.config` of its own fails to render with "Duplicate JSON object key" (seen on CLI 0.11.0 and 0.12.0). The names are harmless on other systems, where they are simply unset.
- **The MCP server runs without `--trust`.** Agents can list, inspect and compare projections, but the CLI will not run repository code or write repository files for them.
- **It runs as you.** Orca calls this kind of plugin a trusted worker: it is not sandboxed, and can read what you can read. It runs four programs: `projections`, `git`, your system's file opener for **Browser ↗**, and `gh` when you install or update the CLI. Read `src/worker.ts` before you approve it.
- **It makes network requests only to GitHub, and only about the CLI.** While the panel is open it asks at most every six hours which Projections release is the newest. It sends no token and nothing about you or your repositories. The embedded viewer's page forbids requests altogether.
- **Install and Update write one program, after you confirm.** The panel first says which file it will write. It then downloads the release, checks its checksum and its signature with `gh attestation verify`, and starts it once; if any of that fails, the CLI you had stays as it was. Update replaces the `projections` that is first on your `PATH`; Install uses `~/.local/bin`. The panel finds it there either way, but your agents only do when that folder is on your `PATH`. Agent sessions already open keep the old version until they restart.

## Known limits

- A workspace on a remote host is not listed: the worker cannot run the CLI there. Its renders made elsewhere can still be viewed.
- The first render of a repository restores and builds both commits, so it can take several minutes. Later ones are mostly cached by the CLI and take seconds.
- The `projections` MCP server only starts in an agent session whose folder is inside a git repository.
- Orca blocks the viewer's background layout worker. It lays out on the main thread instead, so a very large graph takes a moment to appear.
- The two sidebar fixes to the viewer (the wrapping title and the resizable details pane) hook the CLI's class names, last checked on 0.12.0. If a later CLI renames them, those stop applying and everything else carries on.
- A render always ends at the checked-out commit. The comparison moves the other end only.
- One render is kept per workspace and projection, so going back to a comparison you looked at earlier renders it again. A warm render takes seconds.
- A .NET definition adopted outside the panel (with `projections adopt` in a terminal) does not get the Windows variables. Add the five names above to its `execution.environment` by hand.

## What was tested

With Projections 0.11.0 and 0.12.0, in Edge with a stand-in for Orca's panel API, not yet in Orca itself: the viewer taking the panel's light and dark colors, following a change of theme, and keeping them when another render is shown; and the details pane's wrapping title and resizing.

On Windows 11, outside Orca: updating a scratch copy of the CLI from the real 0.12.0 release, checksum and signature included, and replacing a CLI that was running. In Edge with the same stand-in: the footer's button and its confirmation.

On Windows 11 with Orca 1.4.314, Projections 0.9.0 and Node 22.22:

- The tests and the typecheck.
- Rendering through the worker, end to end: the NuGet dependencies of a .NET solution.
- The panel in Orca: Explore drawing a dependency graph and a public API table, the details pane and its resizing, and the change list.
- The worker refusing run ids that are not plain names, and clearing what an interrupted render left behind.
- Comparing against a tag through the worker, and the worker refusing a ref that is not a commit or that reads as an option.
- Setup against a clone: listing candidates, adopting two, and the Windows variables landing in the .NET one. In Orca: the switcher's list and the setup checklist drawing for a real workspace.

Not tested yet:

- **Install** and **Update** pressed in Orca itself.
- macOS and Linux. **Browser ↗** uses `open` and `xdg-open` there, and neither has been run.
- An agent session using the MCP server's tools. The server starts and answers its handshake.
- Projections other than .NET ones.
- A failed render leaving the previous one in place.
- Pressing the panel's buttons (the three lists, ↻, Adopt, Select all): the captures used for testing cannot click, so each was driven through the worker instead.

## Working on it

```sh
orca plugin types .        # writes .orca/types, which the typecheck needs
npm install                # typescript and Node's types, for the typecheck only
npm run typecheck
orca plugin test .
```

To run your working copy in Orca, `orca plugin dev load .` (it prints an approval command the first time). There is no build step; Orca transpiles the sources as it loads them.

The worker's handlers can be called without the panel, which is also how an agent can drive it:

```sh
orca plugin dev request . lens.state
orca plugin dev request . lens.render --data '{"projection":"nuget-dependencies","path":"C:/src/my-repo"}'
orca plugin dev request . lens.render --data '{"projection":"nuget-dependencies","path":"C:/src/my-repo","against":"v1.2.0"}'
orca plugin dev request . lens.show --data '{"runId":"<id>","tab":"list"}'
orca plugin dev request . lens.setup --data '{"path":"C:/src/my-repo"}'    # opens the setup sheet
```

| File | What it does |
| --- | --- |
| `orca-plugin.json` | The manifest: the panel, the MCP server and the access it asks for |
| `src/worker.ts` | Runs the CLI, keeps and trims the renders, answers the panel |
| `src/changes.ts` | A comparison document to counts and list rows |
| `src/definitions.ts` | The Windows .NET variables added to an adopted definition |
| `src/protocol.ts` | What the panel and the worker say to each other |
| `src/panel.html`, `panel.css`, `panel.js` | The panel, and the two fixes it injects into the viewer |

## License

MIT. See [LICENSE](LICENSE).
