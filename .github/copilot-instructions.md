# Abundance - Web-Based CAD Platform

Abundance is a web-based CAD program for cooperative design that inherits from programming languages rather than drawing programs. It's built with React, Vite, and the replicad CAD library, enabling collaborative 3D modeling with GitHub integration.

`CLAUDE.md` in the repository root holds the notes for AI agents that are kept most up to date. Where this file and `CLAUDE.md` disagree, follow `CLAUDE.md`.

## Quick Setup & Validation

```bash
# 1. Install dependencies
npm install

# 2. Build the application (allow a few minutes; do not cancel)
npm run build

# 3. Run the unit tests related to your change (headless Chromium)
npx vitest run --config=vitest.headless.config.ts <files>

# 4. Start the development server on port 4444
npm start

# 5. Run end-to-end tests (needs the dev server from step 4; do not cancel)
npm test
```

Builds and tests take longer than in a typical web application because of the 3D geometry computations. Give `npm run build` and `npm test` generous timeouts and let them finish.

## Development Environment Setup

### Prerequisites

- Node.js 20 (the version the GitHub Actions workflows use)
- npm

### Local Development vs Production

There is nothing to edit when switching between the two. `vite.config.js` sets `base: "/"`, and the environment files are split by Vite mode:

- `.env` - shared by every mode
- `.env.development` - added for the dev server (`npm start`)
- `.env.production` - added for builds (`npm run build`), including the GitHub Pages deploy

### Running the Application

```bash
npm start       # Vite dev server at http://localhost:4444, with hot reload
npm run build   # Builds to dist/ and copies index.html to 404.html for GitHub Pages routing
npm run serve   # Serves the built files from dist/
```

## Testing & Validation

### Unit Tests (Vitest)

Unit tests need a real browser for the OpenCascade WASM. The default Node config (`vitest.config.mjs`) can't load it.

```bash
# Headless: use this one
npx vitest run --config=vitest.headless.config.ts <files>

# The same tests in a visible browser window
npm run unit
```

- Many tests already fail on `main`. Compare failures before and after a change instead of expecting a green run.
- A full-suite run often crashes the browser partway through, reliably at `tests/gcode-incremental-visualization.test.js`. Run files individually when comparing.
- There is no watch script in `package.json`.

### Agent Bridge Tests

```bash
npm run test:bridge       # Node tests in bridge/
npx vitest run --config=vitest.headless.config.ts tests/agent-runtime.test.js
npm run test:bridge:e2e   # needs npm start running
```

### End-to-End Tests (Puppeteer)

```bash
# Requires the dev server to be running. Do not cancel.
npm test
```

**E2E Test Process:**

1. Starts a headless Chrome browser
2. Opens each project listed in `Puppet/projects_to_test.js` in Run Mode at `http://localhost:4444`
3. Writes screenshots to `Puppet/images/` (ignored by git)

## Project Structure & Key Locations

### Core Application Code

```
src/
├── App.jsx              # Main React application and routes
├── components/          # UI components (main-routes/ holds the pages)
├── contexts/            # React contexts (auth, app state, rendering, ...)
├── worker/              # CAD computation workers, in TypeScript (shapes.ts, actions.ts, interaction.ts, ...)
├── molecules/           # Atom and molecule classes (one file per atom type)
├── agent/               # In-browser side of the AI agent bridge
└── js/                  # Core application logic
```

### Testing Infrastructure

```
tests/                  # Unit tests (Vitest, run in a browser)
bridge/                 # Local AI agent bridge and its Node tests
Puppet/                 # End-to-end tests (Puppeteer)
├── index.js            # Main test runner
├── projects_to_test.js # List of projects to validate
└── images/             # Generated screenshots
```

### Build & Configuration

```
vite.config.js             # Vite build configuration
vitest.headless.config.ts  # Unit tests, headless browser
vitest.browser.config.ts   # Unit tests, visible browser (npm run unit)
vitest.bridge.config.mjs   # Agent bridge tests (Node)
package.json               # Dependencies and scripts
.env, .env.development, .env.production  # Environment variables, split by Vite mode
```

## GitHub Integration & Deployment

### CI/CD Workflows

- **`.github/workflows/Actions.yaml`** - GitHub Pages deployment
- **`.github/workflows/test.yaml`** - Puppeteer tests and performance metrics on PRs
- **`.github/workflows/agent-bridge.yaml`** - Agent bridge tests

### Deployment Process

1. Pushes to `main` branch trigger automatic deployment
2. Build process: `npm ci && npm run build`
3. Deploys to GitHub Pages at abundance.maslowcnc.com

## Key Dependencies & Technologies

### Core Technologies

- **React 18.2.0** - UI framework
- **Vite 5** - Build tool and dev server
- **replicad 1.2.0** - 3D CAD library (OpenCascade WASM)
- **three.js 0.161** - 3D rendering
- **@react-three/fiber** - React Three.js integration

### Authentication & Storage

- **GitHub OAuth** - handled in `src/contexts/AuthContext.jsx` and `src/components/main-routes/CallBack.jsx`
- **octokit / @octokit/rest** - GitHub API integration
- Projects stored as GitHub repositories

## Common Development Tasks

### Working with CAD Operations

**Location:** `src/worker/` directory contains core CAD functions:

- `shapes.ts` - Basic shape creation (circle, rectangle, polygon)
- `actions.ts` - Transformations (move, rotate, extrude)
- `interaction.ts` - Boolean operations (union, difference, intersection)

### Adding New Tests

**Unit Tests:** Add to `tests/` directory using Vitest framework
**E2E Tests:** Modify `Puppet/projects_to_test.js` to include new projects

### AI Agent Bridge

Guidance for agents that use a project through the bridge goes in the MCP server (`MODELING_GUIDE` in `bridge/modelingGuide.js`, `SERVER_INSTRUCTIONS` in `bridge/mcpServer.js`, tool descriptions in `src/agent/tools.js`), not in other repo files. Setup and the safety model are in `bridge/README.md`.

## Validation Checklist

Before committing changes:

- [ ] Run `npm run build` and wait for completion
- [ ] Run the unit test files related to the change with the headless config, and compare failures with `main`
- [ ] Start `npm start` and verify the application loads at http://localhost:4444
- [ ] Run `npm test` for e2e validation when the change can affect how projects load or render

## Known Issues & Workarounds

- OAuth integration requires GitHub configuration for full functionality
- Local development uses different OAuth client IDs than production
- Puppeteer tests require the development server to be running
- The build includes large WebAssembly files and a large main bundle; this is expected for a CAD application
- 3D rendering requires WebGL support in browser

## Coding Guidelines

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

### 0. Always Ask Before Making Changes

**Get explicit approval before implementing any changes.**

- If the user describes a problem or mentions an idea but doesn't explicitly ask for implementation, ask before changing code.
- State what you plan to do and wait for confirmation.
- Never make assumptions about what the user wants—clarify first.
- Only implement when the user has clearly requested it.

### 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

### 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

### 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:

- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:

- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

### 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:

- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:

```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
