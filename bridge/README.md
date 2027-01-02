# Abundance local agent bridge

The bridge lets an AI agent running on your computer, such as Claude Code, inspect and edit the Abundance project open in your browser. It works with the live site and with the local dev server.

```
Claude Code ──MCP over stdio──▶ bridge (node bridge/index.js) ◀──WebSocket on 127.0.0.1── Abundance tab
```

The browser tab connects out to the bridge. The website never accepts connections, and a tab only connects after you turn the feature on and paste the bridge's pairing token.

## Several chats

Each chat starts its own bridge, and several chats can work in the same tabs at once:

```
chat A ── bridge A (its own port + 4455) ◀──┐
chat B ── bridge B (its own port)        ◀──┼── Abundance tab
chat C ── bridge C (its own port)        ◀──┘
```

- Every bridge listens on a free port of its own, and lists itself in `~/.abundance-bridge/bridges/` (one small file per bridge, removed when it stops).
- The shared port (4455, or `--port`) is the way in. Whichever bridge opens it first holds it; when that chat closes, another bridge opens it within a few seconds.
- A tab connects through the shared port, and each bridge tells it about the others (`bridge.peers`), so the tab connects to every chat. The chip shows how many chats are connected, and which one is running a tool.
- A tab connects to at most 32 chats. When another one starts, the tab drops the chat that joined longest ago (never one with a tool call running). A dropped chat joins again, as the newest, the next time it uses one of its Abundance tools.
- Edits from all chats run one at a time. A call waiting behind another chat's edit says so in its progress.
- `undo` takes back only the calling chat's own newest step. The tab has one undo history, so it refuses when the newest step is another chat's or the user's.
- When a tool's molecule argument is left out, it uses that chat's open molecule (the one it last opened with `open_molecule` or `select_atom`), so one chat moving the editor doesn't change where another chat's atoms go. When the user opens a molecule themselves, every chat follows them.
- Questions to the user (uploads, pull requests) wait in line, and say which chat asked when several are connected.
- `bridge_status` names this chat (`--label` sets the name; otherwise it's the chat's folder and the start of the bridge's ID) and the other chats on this computer.

Bridges from before this release hold the shared port alone and don't share it. A newer bridge in another chat can't reach tabs while an older one holds the port: its `bridge_status` says so. Restart the older chat, which updates its bridge, or call `take_over_bridge` in the newer one.

## Setup with Claude Code

1. Run `npm install` in this repository.
2. Start Claude Code in the repository. It reads `.mcp.json` and offers to enable the `abundance` MCP server. Accept it.
3. Get the pairing token. Either ask the agent to call `bridge_status`, or run:

   ```bash
   npm run bridge:token
   ```

4. Open your project in the Abundance editor in Chrome or Firefox and open **Connect an AI agent**: the sparkle button at the end of the column of menus on the left. You can also add `#agent` to the end of any Abundance address. The same settings are in Developer Settings (Ctrl+Shift+D, or Cmd+Shift+D on a Mac).
5. Paste the token, check the port, and turn on **Connect local AI agent**.

The sparkle button then shows the connection: a colored dot, with details when you point at it. A connected agent can change the project.

Without a copy of this repository, have the AI app install the published package. Ask it:

> Set up the Abundance MCP server in the AI app I'm using right now. It's the npm package @maslowcnc/abundance-bridge, a stdio server started with "npx -y @maslowcnc/abundance-bridge@latest". First check that Node.js 18 or newer is installed, and install it if it isn't. Then add the server to this app's MCP configuration under the name "abundance". Finally, tell me what I need to restart so the new tools load.

This works in any AI app that can run commands, such as Claude Code, Codex, GitHub Copilot in agent mode, and Cursor. The Connect an AI agent dialog shows the same prompt as its first step. See [packages/abundance-bridge](../packages/abundance-bridge/README.md) for setting it up by hand.

Exported files go to `~/Documents/Abundance Exports` unless `--out-dir` says otherwise. This repository's `.mcp.json` uses `abundance-output/`.

## Publishing the npm package

`packages/abundance-bridge` bundles `bridge/` and the `src/agent/` files it imports into one `dist/index.js`. npm dependencies stay external. Bump its version, then:

```bash
cd packages/abundance-bridge
npm publish
```

`prepack` rebuilds `dist/` first. Publish a new version whenever `PROTOCOL_VERSION` changes, because tabs on the live site refuse a bridge with a different protocol version.

## What the agent can do

| Permission | Tools |
|---|---|
| Always | `bridge_status`, `take_over_bridge`, `list_sessions`, `use_session`, `get_modeling_guide`, `get_code_atom_guide` |
| Read | `get_project`, `list_atoms`, `get_atom`, `list_atom_types`, `list_library_molecules`, `search_molecules`, `get_errors`, `wait_for_settle`, `get_state_report`, `get_worker_logs`, `get_bom`, `get_readme`, `check_geometry`, `check_interference`, `render_image`, `trace_reference`, `view_reference`, `locate_photo`, `photo_point`, `measure_scan`, `section_view`, `get_undo_history` |
| Read, and write a file to the output folder | `get_reference`, `export_geometry`, `get_gcode` |
| View | `select_atom`, `open_molecule` |
| Edit | `set_param`, `set_code`, `add_atom`, `add_github_molecule`, `import_file`, `connect`, `disconnect`, `delete_atoms`, `group_atoms`, `arrange_atoms`, `apply_edits`, `undo`, `save_project`, `open_pull_request` |

The tool list and schemas live in `src/agent/tools.js`, shared by the page and the bridge. The page-side implementations are in `src/agent/runtime.js`.

Atoms are addressed by path, such as `Wall-Anchor/Bolt/Rotate`, or by the unique ID any tool returns. When two atoms in a molecule share a name, the error lists their IDs.

Agents can't see the canvas, so atoms they add without an `x` and `y` are laid out when each edit finishes, with wires running left to right and as few crossings as possible (`src/js/atomLayout.js`, shared with the editor's Arrange Atoms command). A molecule made of the agent's atoms is laid out whole; in one the user arranged, only the agent's atoms are placed, and the user's move right only to make room. An atom the user drags is theirs from then on. `arrange_atoms` lays out a whole molecule when the user asks for it.

`set_param` changes the same fields the properties panel shows, through the same handlers, so equations and atom-specific behavior work as they do for a person. Equation atoms rename themselves to their equation. When that happens the result reports the new name.

Exports, reference files, and G-code go to the bridge's output folder (`bridge_status` reports it as `output_dir`). `output_path` can name a file or subfolder inside it, but the bridge refuses paths outside it, follows no links out of it, and only replaces regular files. Those three tools are marked as not read-only, so MCP clients that skip approval for read-only tools still ask. Only the path and a summary go back to the model.

## Built-ins and library molecules first

The server instructions tell the agent to build with built-in atoms first, then shared GitHub molecules, and to write a Code atom only for what neither can do.

MCP clients cut server instructions short: Claude Code keeps about the first 4,000 characters. So `SERVER_INSTRUCTIONS` in `bridge/mcpServer.js` holds only the rules every session needs, and a test keeps it under 3,800 characters. The full workflow is `MODELING_GUIDE` in `bridge/modelingGuide.js`, which the agent reads with `get_modeling_guide`. Put new guidance there, or in the tool description where it applies.

The tools back the rules up, because agents otherwise reach for a Code atom when it's fewer tool calls than a chain of built-ins:

- `add_atom` is refused until the agent has called `get_modeling_guide` in that chat.
- A Code atom is refused until the agent has called `list_atom_types` and `list_library_molecules` (or `search_molecules`), and it needs a `reason`, which appears in the user's undo history.
- `set_code` is refused when the code only uses what built-in atoms do (boxes, cylinders, regular polygons, `translate`, `rotate`, `fuse`, `cut`, `intersect`). The error names the built-in atom for each call. Code that draws custom curves, lofts, revolves, or fillets, or reads a reference file's data, passes, with advice when it also piles up primitive features. The check is in `bridge/codeAtomLint.js`.
- `add_atom` takes `params` and `inputs`, so one call adds, sets up, and wires an atom, and built-ins cost no more tool calls than code.
- `get_project` reports how many Code atoms and built-in atoms the project has, with advice when code has taken the place of built-ins.
- `list_atom_types` describes every built-in atom with its inputs and defaults, read from the running app.
- `list_library_molecules` returns the curated library in `src/agent/moleculeLibrary.json`: the 20 most-used public molecules, with their inputs.
- `search_molecules` searches every public project, most used first, and `add_github_molecule` imports one as a read-only GitHub molecule.

Regenerate the library as usage changes, and add hand-written guidance for any molecule in `src/agent/moleculeLibrary.notes.json`:

```bash
npm run agent:library
```

## Safety model

- **Opt-in per browser.** A tab never touches localhost unless the user turned the bridge on in that browser.
- **Loopback only.** The bridge binds to 127.0.0.1 and accepts only the Abundance site and `http://localhost` origins. Add others with `--origin`.
- **Pairing token.** A tab must know the token stored in `~/.abundance-bridge/token`. Regenerate it with `node bridge/index.js --new-token`. With protocol version 2, the tab and the bridge each prove they know it, and neither sends it. A bridge taking over the port from another does the same. A tab connects to the other bridges listed by one it already trusts the same way: each still has to prove it has the token, and only on 127.0.0.1.
- **One undo step per agent change.** Every edit, and every batch from `apply_edits`, is a single entry labeled `AI:` in the user's undo history. A failed batch is rolled back. The agent's `undo` refuses to undo the user's own changes, or another chat's.
- **Saves go to the user's own repository.** Autosave keeps running while the agent edits, and `save_project` commits without asking, since every change is in the repository's history. `open_pull_request` only proposes changes to the original project; merging stays with its owner.
- **Uploads and pull requests ask first.** Before `import_file` uploads a file from this computer, and before `open_pull_request`, the page asks the user. Declining, closing the question, disconnecting, or waiting four minutes fails the call.
- **No arbitrary code in the page.** There is no tool that runs JavaScript in the tab. Code atoms run in the CAD worker as they do for users.
- **The GitHub token never leaves the page.**
- **Imported GitHub molecules are read-only** to the agent, since they belong to another repository.
- **Imports from GitHub stay where they are.** `import_file` with a `url` links an Import atom to a file in a public GitHub repository. Nothing is uploaded, and deleting the atom never deletes the file.
- **Imports from this computer are uploaded.** `import_file` with a `path` uploads the file to the project's GitHub repository. It reads only the file types Import atoms load, up to 50 MB, and refuses hidden files and files in hidden folders such as `~/.ssh`.
- **Files are written only to the output folder.** See above.
- **Project text is untrusted.** Names, READMEs, and code can come from other people's shared projects. Tool descriptions tell the model to treat them as data.

## Troubleshooting

- **"Can't reach the bridge"**: the bridge isn't running, or it's on a different port. Check `bridge_status`, then point at the sparkle button and press Retry.
- **"couldn't prove it has your pairing token"**: the program on that port has a different token, or isn't the Abundance bridge. Ask the agent for the token again (`bridge_status`), paste it, and press Retry. The tab stops retrying until then.
- **"doesn't use the current bridge handshake"**: the bridge is older than 0.2.0. Restart the AI app so `@latest` installs a new one, or update a pinned install.
- **Paired, but the token field is empty**: the page keeps the token only as a key it can't read back. Paste a token to replace it. Turning the connection off forgets it.
- **A chat can't reach the tab, and its `bridge_status` says another program holds the port**: an older bridge, from a chat that hasn't restarted since the update, holds the shared port and doesn't share it. Restart that chat, or ask the agent in the newer chat to call `take_over_bridge`; the older chat then loses its Abundance tools until it restarts. Bridges older than 0.1.3 can't hand over, and from 0.2.0 a bridge proves it has the token instead of sending it, so it can't take over from a bridge older than 0.2.0. In either case, close that chat or restart its MCP server.
- **A tab connects to only one chat**: it reaches the others through the bridges' list, which older bridges don't send. Restart the chats so every bridge is current. The tab's port must also match the bridges' `--port` (4455 unless set).
- **A new chat finds no tab while more than 32 are running**: bridges before 0.4.2, and pages from before that release, keep the chats they have instead of dropping the oldest. Close some chats, or restart them so their bridges are current, and reload the tab.
- **Safari**: Safari blocks secure sites from reaching programs on this computer. Use Chrome or Firefox.

## Tests

```bash
npm run test:bridge
npx vitest run --config=vitest.headless.config.ts tests/agent-runtime.test.js
npm start   # in another terminal, then:
npm run test:bridge:e2e
```

- `bridge/test/` runs in Node: the WebSocket hub, the MCP server through the SDK's in-memory client, the real bridge process over stdio, and the page's bridge client against the real hub.
- `tests/agent-runtime.test.js` runs in headless Chromium against a real atom graph.
- `bridge/e2e.mjs` opens a public project in headless Chromium, pairs through the settings UI, and drives it with an MCP client. Pass `--project owner/repo` or `--base URL` to change the target.

## Protocol

JSON-RPC 2.0 over the WebSocket, defined in `src/agent/protocol.js`. The page sends `bridge.hello` with its protocol version.

- In version 1 the hello carries the pairing token.
- In version 2 (`MUTUAL_AUTH_VERSION`) it carries a random nonce. The bridge answers with its own nonce and an HMAC-SHA256 proof of the token. The page checks that proof, then sends its own in `bridge.auth`, and only then does the bridge open the session. `proofMessage` defines what each side signs.

Bridges from 0.2.0 accept both versions while pages move to version 2. The page speaks only version 2. It sends its client ID, project, URL and focus only in `bridge.auth`, after the bridge's proof checks out, and ignores every other message until then. Once the handshake is done, the bridge sends `tool.call` requests. The page sends `session.update` when its project, focus, or edit mode changes, and `tool.progress` during long calls. Bump `PROTOCOL_VERSION` for any change an older page or bridge can't handle.
