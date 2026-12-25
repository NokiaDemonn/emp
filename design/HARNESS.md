# Shared agent features

EMP adds project preferences, reusable procedures, handoffs, checks and comparisons to its existing chat drivers. The agent you choose still supplies the model, account, tools and permissions. The same composer controls work with Codex, Claude, Pi, Hermes and Antigravity. Each driver can expose different evidence, image support and usage details.

## A five-minute walkthrough

1. Select a project on **New thread**. Type “In EMP, always tint frosted panels with the chosen highlight colour.” Send it. A small memory notice lets you undo the save.
2. Open another thread with a different agent in the same project. Ask about a frosted panel. Open the memory button in the composer to inspect what will be sent. Clear an item to leave it out. **Source** on a learned preference opens the original conversation and locates the instruction when available.
3. In an existing thread choose **Continue with another agent**. Pick **Continue** or **Independent review**. Choose the destination and passages. Add constraints, check the folder and permissions, then **Preview message → Create draft**. Sending that draft makes a separate conversation linked both ways.
4. In a project chat, open **Shared context → Project code**. Look up a symbol, a relative path and line such as `src/theme.ts:12`, or `src/theme.ts#panelTint`. Include a short excerpt. Typing an explicit reference like `@src/theme.ts:12` in the composer can select one directly. Review it before sending.
5. Open **Checks** after a turn. Inspect observed files, add comments to your draft and check how recently the agent actually tested its work. **Compare** can give two agents a common starting point. **Suki → Jobs** tracks the resulting attempts and questions.

## Preview beside chat

Click a website link in a reply to see it beside the conversation. Mac image files open over the conversation so the whole image fits. The **Preview** sidebar action and **⇧⌘P** toggle the panel. Enter a URL or port, choose a running server for this project, or use **Open file** on Mac. Preview shows the page the project serves. EMP does not start commands or send page content to the agent when you open it.

- For a local picture, click to zoom at a detail, drag to pan and click again to fit. Use **+**, **−** and **0** to zoom in, zoom out and fit. Click the percentage for 100%. Click the filename to edit the address. **Show chat alongside** docks the picture. Press **Esc** or click the backdrop to dismiss the expanded view.
- Drag the divider to resize. Double-click it to reset. Use **Expand preview** for more room. On small windows, closing Preview brings the conversation back.
- Choose **Fit to panel** for a responsive page, **Desktop** for a 1440 × 900 screen or **Phone** for a 390 × 844 screen. Switching sizes keeps the page running.
- Use **Capture preview** on Mac to freeze the visible area. Click the snapshot to mark a spot, then choose **Add to draft** to attach a PNG. Review the draft before sending. **Show snapshot** and **Show live** let you compare the two.
- ⌘-click a web link to use the default browser. ⌘-click a file link to reveal it in Finder or Shift-click to use the default app. Sign-in buttons still use the browser. The arrow in the toolbar also opens the current item externally.
- Each tab keeps a short list of items you opened. Leaving the tab releases the live viewer. Returning reloads the selected item. Closing Preview clears that tab’s list. Unattached snapshots stay in the current view only.

EMP for Mac opens pages in a separate temporary WebKit session. Local HTML can load static resources under its own website folder. Use a development server for live updates, application routes and APIs. **Reload** refreshes a local file. The image viewer reads local pictures up to 32 MiB through the bundled file checker. Use **Open in default app** for larger files. Preview also supports PDFs, media supported by WebKit and plain text. The browser version embeds sites that permit framing and has no direct access to Mac files or native capture.

## What follows a chat

Learning and recall start enabled. Turn them off separately in **Settings → Memory** or for individual messages in the composer. Selecting a project gives learning a destination. A folder name alone cannot identify a project. The daemon checks the selected directory against the conversation, including after a restart. A coordinator has to disambiguate duplicate project or agent names using the exact folder or ID.

- EMP looks locally for a short, explicit standing instruction typed by the owner. It ignores one-off experiments, pasted or generated drafts, old chats, agent responses and tool results as automatic learning sources. Detection is deliberately conservative and can miss paraphrases. Saving a thread is a bookmark only.
- **Add preference** lets the owner choose a scope. A personal note can follow you across projects, and an agent note follows that profile. Automatic learning is limited to the selected project.
- The preview shows the selected agent and up to five matching preferences or approved skills. It ranks entries locally with no extra model call. An explicit current instruction has priority. EMP omits versions already delivered to that conversation. A pending version or a detected direct conflict stays out until reviewed. The daemon checks scope, policy and exact revisions again at dispatch, including queued turns.
- Only selected context is appended to the request. It can reach the provider and remain in the native session. EMP separates that material from the owner message in titles and transcripts. Turning off recall or forgetting a preference prevents future inclusion by EMP. It cannot erase earlier messages already delivered elsewhere. Never put credentials or other secrets in a note or skill.
- **History → Review this version** lets you examine and restore earlier text. EMP keeps up to ten earlier versions within the current scope. Moving scope clears the old history. **Forget** deletes the stored item and its revision history.
- EMP does not silently recall preferences for background schedules or Suki's worker requests. Handing a conversation to another agent starts with an editable draft with automatic learning and recall skipped. The selected agent still sees anything you explicitly include.

## Teach a reusable workflow

Open **Teach a skill** in a project. Start by writing instructions, choose **Start with the latest reply** when available, or import a plain `SKILL.md` while the editor is empty. Remove one-off details. Give the skill a trigger phrase, steps and a way to verify the result. Try a sample request. The preview tests the phrase match locally. It does not run the procedure or contact the model.

Choose **Save draft**, review the instructions, then **Approve skill**. Revisions need fresh approval. The previous approved version stays available during review. Use **Instructions → Export SKILL.md** to export an approved procedure. The portable format carries text without the original scope, source or approval. Import accepts a small Markdown subset with optional name and description metadata. It rejects extra metadata, executable blocks and embedded markup. Read imported instructions before approving or sharing them.

This is user-directed learning. Approval allows relevant instructions to be offered to the selected agent. It grants no extra tool access. EMP does not run a paid cross-model evaluation service or train the selected model.

## Handoffs and checks

A handoff starts with recent visible messages. Include earlier passages, an unsent request or an observed-check summary if useful. Raw tool logs, hidden reasoning and attachments are omitted. Read the editable message and remove private details before sending it to a different provider. A new conversation has its own native session. The prior conversation stays available. Review asks for findings without edits. Actual write restrictions depend on the chosen agent's permissions.

Project code lookup is a bounded local text search that favors declarations. It is not a language server. The daemon skips links, known private paths, unsupported files and the home directory as a project root. A broad search can stop after 5,000 paths, 32 MiB or the time limit. Use a precise path for a large project. Each turn can include three excerpts, each at most 4 KiB. EMP reopens the file and checks the content digest at dispatch. If the source changed, review it again before sending. A queued turn that cannot be sent remains available for inspection without being retried automatically.

**Checks** shows the newest ten reports per chat. A report records selected context and tool counts, observed path changes and results for recognized checks. A reply can finish with failing tests. A tool with no reliable result stays unknown. A stale label means the observed source state changed after a check. Timestamps and size metadata are bounded observations, so they can miss changes. They cannot establish who edited a file, guarantee coverage or replace a clean test run. Some drivers expose limited evidence.

A turn permits up to 64 KiB of added EMP context. Three consecutive identical explicit tool errors cause EMP to request a stop. A Suki turn can dispatch up to eight worker messages and rejects identical repeated requests. These limits cover work visible to EMP. A provider can run internal tools outside this accounting.

## Compare two approaches

Choose a project, open the memory button, and select **Compare → Try two approaches**. Verify the full project path, choose two profiles and enter one brief. **Start both** sends two separate requests and each agent can consume its normal allowance.

| Choice | Starting point | Result to inspect |
| --- | --- | --- |
| Code | The same confirmed Git commit in two separate detached worktrees | File changes, checks, an available local preview and exportable patch when complete |
| Two drafts | Two empty folders, with no copy of project files | Each agent's `DRAFT.md` and its conversation |

For code, work from a trusted repository root. Review the commit ID and the listed changes that will stay in your original directory. Commit any work that both attempts must see before starting and refresh the base. EMP rejects a changed revision and skips setup scripts. It rejects some private filenames, unsupported links and oversized trees. A filename check cannot guarantee that a commit is safe to share.

Each attempt has a separate folder under `Comparisons` in the EMP data directory. Preview port suggestions differ between attempts. An **Open local preview** link requires a detected server for the matching location. The agents still share the Mac and network. A worktree is no security boundary. Only give these jobs to profiles whose permissions you accept.

Choose a current completed result to record your preference. **Independent review** prepares another message for the selected folder. EMP leaves merging, applying a patch and removing old folders to the owner. Check the actual folder when a preview is partial. Displayed token counts describe available session context usage. A missing cost or check means the data was unavailable.

## Suki and recovery

Open **Suki → Jobs** for comparisons and work delegated through Suki. **Needs you** gathers questions and items to review. Open the worker chat to answer a question, including one that arrives during a follow-up. Inspect the attempt history, open the output, and mark reviewed when finished.

An assignment keeps its identity across retries. A retry starts a separate chat. For comparisons it creates a fresh folder from the original base. If an old attempt finishes late it cannot supersede the latest attempt. Restarting the daemon marks unfinished attempts interrupted. It never approves a request or resends a job by itself. The job record includes the owner's comparison brief or a link to the Suki worker, stage changes and concise approval outcomes. Private answer contents and worker prompts are not copied to the job record. They can still be part of a native conversation.

## Implementation notes

EMP's own SQLite database stores these additions. Append-only migrations 22–27 add memories, delivery receipts, conversation bindings, reports, preference history, native handoff links, skill metadata and jobs. Reports retain the last 40 entries per conversation. No migration writes to a harness session store.

The daemon validates the requested target before starting or resuming work. Sending, attachment of a live driver and terminal ownership transitions are serialized per thread. A queued message is revalidated before delivery. UI, daemon and protocol must come from the same build.

Run `cargo test --workspace --locked`, `cargo clippy --workspace --all-targets --locked`, and `npm run check`. The desktop shell has a separate Cargo manifest. Verify with isolated test homes, synthetic agent executables and a throwaway project before using a real profile.
