# EMP

A local workspace for coding agents and terminals on macOS. Organize projects and conversations, manage agent profiles, watch work in progress, preview local web apps and images beside chat, and take over a real terminal when needed. A background daemon keeps work running when the window closes.

[emp.orionterminal.app](https://emp.orionterminal.app)

## Features

- **Unified agent workspace:** Chat with coding-agent harnesses (pi, Hermes, Claude Code, Codex, Antigravity, Gemini, Cursor) and plain shells from one interface, with per-model reasoning effort and full terminal takeover.
- **Spotlight pins & Saved threads:** Pin active threads to the frosted window rail and bookmark threads in a responsive Saved grid.
- **Notes** (⌘⇧N) autosaves nested Markdown notes and checklists. Attach a note to a message or grant Suki read access to individual notes. Each subnote has its own sharing setting.
- **Writing with Suki** turns typed thoughts or Mac dictation (⌘⇧M) into a draft or task list. Review and edit the suggestion before applying it, or undo the change.
- **Shared memory, handoffs & comparisons:** Project-scoped preferences, approved reusable skills (`SKILL.md`), cross-agent handoffs and reviews, observed turn checks, and side-by-side worktree comparisons (see [design/HARNESS.md](design/HARNESS.md)).
- **Live preview beside chat:** Open local dev servers, web pages, PDFs, or images beside the conversation with desktop/phone viewport fitting and macOS snapshot capture.
- **Mac dictation & opt-in prompt coach:** On-device macOS speech recognition that stays active across app switches, plus optional prompt review (see [design/prompt-coach.md](design/prompt-coach.md)).
- **Phone access:** Responsive mobile layout and Tailscale-only pairing served directly by `empd`.
- **[Devices and EMP Link](apps/device-link/README.md)** let you switch between Mac and Windows chats over Tailscale. Pair a phone directly with the PC to reach its chats while the Mac is asleep.
- **[EMP Screen](crates/emp-screen/README.md)** shows a Windows window or display on your Mac. Browser sharing is view-only. Mouse and keyboard control requires separate approval on the PC for each session.

## Development

Requires Node.js 22+, npm, and Rust 1.95+. The native desktop app targets macOS and requires the Xcode command line tools.

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:5174/?mock` for the interface with synthetic demo data and no daemon connection.

To work with a separate development daemon:

```sh
EMP_DATA_DIR=/tmp/emp-dev cargo run -p empd -- serve
```

Use an isolated data directory when experimenting. Running a daemon enables its local session importers; it does not require sending prompts to an agent.

### Optional Windows companions

Build [EMP Link](apps/device-link/README.md#build-and-test) with Go 1.24 or newer. The [Windows preview](https://github.com/NokiaDemonn/emp/tree/windows-port) supports browsing indexed chats. Starting agent turns requires a Windows build with agent support.

Build [EMP Screen](crates/emp-screen/README.md#build-on-macos) on macOS with Rust, Swift, the macOS SDK and Go 1.26 or newer. Its build script bundles the Windows control helper with the Mac viewer. Screen sharing works independently of chat pairing.

## Checks

```sh
npm run check
cargo test --workspace
cargo clippy --workspace --all-targets
```

## Structure

- `crates/empd`: background daemon, harness drivers, terminals, scheduling, memory, and RPC.
- `crates/emp-core`: SQLite store and application data.
- `crates/emp-import`: read-only session importers.
- `crates/emp-protocol` and `packages/protocol`: shared Rust and TypeScript protocol.
- `packages/client`: transport-independent client and mock server.
- `packages/ui`: React workspace.
- `apps/desktop`: Tauri desktop host and browser development host.
- `apps/device-link` pairs Windows EMP with Mac and phone clients.
- `crates/emp-screen` contains the Mac viewer, receiver and browser sharing page.
- `apps/screen-control` contains the Windows helper for approved control sessions.

## License

[Apache License 2.0](LICENSE). Bundled font notices and terms are in [packages/ui/FONTS-LICENSE.txt](packages/ui/FONTS-LICENSE.txt).
