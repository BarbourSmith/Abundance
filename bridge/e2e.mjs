#!/usr/bin/env node
/**
 * End-to-end check of the local agent bridge against a running Abundance.
 *
 * Starts the real bridge (WebSocket hub + MCP server) in this process, opens a
 * public project in headless Chromium, pairs it through the Connect an AI
 * agent dialog, and drives it with an MCP client exactly as Claude Code would.
 *
 * Usage (with `npm start` running):
 *   node bridge/e2e.mjs [--base http://localhost:4444] [--project moatmaslow/Wall-Anchor] [--headed]
 *
 * Exits non-zero if any check fails. Makes no changes that outlive the page:
 * edits are undone and run mode never saves.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./mcpServer.js";
import { PageHub, newBridgeId } from "./pageHub.js";
import { BridgeRegistry } from "./registry.js";
import { generateToken } from "./token.js";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const BASE = flag(
  "--base",
  process.env.ABUNDANCE_BASE_URL || "http://localhost:4444",
);
const PROJECT = flag("--project", "moatmaslow/Wall-Anchor");
const HEADED = args.includes("--headed");

const results = [];
async function check(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`  ok   ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
}

const token = generateToken();
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "abundance-e2e-"));
// Bridges list themselves here, as in ~/.abundance-bridge/bridges, so the tab
// can find a second chat's bridge through the first
const bridgesDir = path.join(outDir, "bridges");
/** A bridge for one chat, listed with the others. */
function chatBridge(label) {
  const id = newBridgeId();
  return new PageHub({
    token,
    port: 0,
    bridgeVersion: "e2e",
    id,
    label,
    registry: new BridgeRegistry({ dir: bridgesDir, id, scanMs: 200 }),
  });
}
const hub = chatBridge("First chat");
const port = await hub.start();
const { server } = createMcpServer(hub, {
  outDir,
  tokenInfo: { token, file: null },
  version: "e2e",
});
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);
const client = new Client({ name: "abundance-e2e", version: "1.0.0" });
await client.connect(clientTransport);

async function call(name, argsObj = {}) {
  const result = await client.callTool(
    { name, arguments: argsObj },
    undefined,
    { timeout: 300_000 },
  );
  const text = result.content.find((c) => c.type === "text")?.text;
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    // plain text result
  }
  if (result.isError) {
    const err = new Error(`${name} failed: ${data?.message || text}`);
    err.payload = data;
    throw err;
  }
  return { data, content: result.content };
}

async function expectError(name, argsObj, errorName) {
  try {
    await call(name, argsObj);
  } catch (err) {
    assert.equal(
      err.payload?.error,
      errorName,
      `${name} should fail with ${errorName}, got ${err.message}`,
    );
    return err.payload;
  }
  throw new Error(`${name} should have failed with ${errorName}`);
}

const waitFor = async (predicate, timeoutMs, what) => {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs)
      throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
};

console.log(`Bridge on port ${port}; opening ${BASE}/run/${PROJECT}`);
const browser = await chromium.launch({ headless: !HEADED });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (err) => console.log(`  [page error] ${err.message}`));

// The page reads the project from GitHub without logging in, which GitHub
// limits to 60 requests an hour per IP address. CI runners share addresses, so
// that limit is often already spent. With a token the requests count against
// the token instead.
const GITHUB_API = "https://api.github.com/";
const githubToken = process.env.GITHUB_TOKEN;
if (githubToken) {
  await page.route(`${GITHUB_API}**`, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.continue();
    return route.continue({
      headers: { ...request.headers(), authorization: `Bearer ${githubToken}` },
    });
  });
}

// Requests to other servers that failed, so a project that doesn't load says why.
const failedRequests = [];
const noteFailedRequest = (line) => {
  failedRequests.push(line);
  console.log(`  [request failed] ${line}`);
};
page.on("response", (response) => {
  if (response.status() < 400 || response.url().startsWith(BASE)) return;
  const rateLimited =
    response.url().startsWith(GITHUB_API) &&
    response.headers()["x-ratelimit-remaining"] === "0";
  noteFailedRequest(
    `${response.status()} ${response.url()}` +
      (rateLimited ? " (GitHub rate limit used up)" : ""),
  );
});
page.on("requestfailed", (request) => {
  const reason = request.failure()?.errorText;
  // A page reload aborts whatever was still loading, which isn't a failure.
  if (request.url().startsWith(BASE) || reason === "net::ERR_ABORTED") return;
  noteFailedRequest(`${reason} ${request.url()}`);
});

const PROJECT_DID_NOT_LOAD = Symbol("project did not load");

try {
  await page.goto(`${BASE}/run/${PROJECT}`);

  // Every later check needs the project, so stop here if it didn't load
  // instead of letting each of them time out.
  await check("loads the project", async () => {
    try {
      await page
        .getByRole("button", { name: "Share this project" })
        .waitFor({ timeout: 60_000 });
    } catch {
      throw new Error(
        `${PROJECT} did not load within 60 seconds. ` +
          (failedRequests.length
            ? `Failed requests:\n         ${failedRequests.join("\n         ")}`
            : "No requests to other servers failed."),
      );
    }
  });
  if (!results.at(-1).ok) throw PROJECT_DID_NOT_LOAD;

  // People connect agents from the editor, so run mode has no AI agent button.
  // These checks stay in run mode, which never saves, and open the dialog with
  // an #agent link, which works on every page.
  await check("shows no AI agent button in run mode", async () => {
    assert.equal(
      await page.getByRole("button", { name: "Connect an AI agent" }).count(),
      0,
    );
  });

  const dialog = () =>
    page.getByRole("dialog", { name: "Connect an AI agent" });
  const openDialog = async () => {
    await page.evaluate(() => {
      window.location.hash = "agent";
    });
    await dialog().waitFor({ timeout: 5000 });
  };

  await check("opens Connect an AI agent from an #agent link", async () => {
    await openDialog();
    assert.equal(await page.evaluate(() => window.location.hash), "");
    await dialog().getByRole("button", { name: "Done" }).click();
    await dialog().waitFor({ state: "detached", timeout: 5000 });
  });

  await check(
    "saves a pasted token even when the dialog is closed with Escape",
    async () => {
      await openDialog();
      await dialog().getByLabel("Pairing token").fill("abd-not-the-real-token");
      await page.keyboard.press("Escape");
      await dialog().waitFor({ state: "detached", timeout: 5000 });
      await openDialog();
      await dialog()
        .getByPlaceholder("Paired. Paste a new token to replace it.")
        .waitFor({ timeout: 5000 });
      // Kept as a key, never as text the page can read back
      const stored = await page.evaluate(() =>
        localStorage.getItem("abundance-agent-bridge"),
      );
      assert.ok(!stored || !stored.includes("abd-not-the-real-token"));
      await page.keyboard.press("Escape");
      await dialog().waitFor({ state: "detached", timeout: 5000 });
    },
  );

  await check("pairs through the Connect an AI agent dialog", async () => {
    await openDialog();
    await dialog().getByLabel("Pairing token").fill(token);
    await dialog().getByLabel("Port").fill(String(port));
    await dialog().getByLabel("Connect local AI agent").check();
    await waitFor(
      async () => hub.listSessions().length === 1,
      15_000,
      "the page to connect",
    );
    await dialog().getByRole("button", { name: "Done" }).click();
    const [owner, repo] = PROJECT.split("/");
    await waitFor(
      async () => hub.listSessions()[0]?.project?.repo === repo,
      60_000,
      "the project to be reported",
    );
    assert.equal(hub.listSessions()[0].project.owner, owner);
  });

  let firstGeometryAtom = null;

  await check("waits for the project to finish computing", async () => {
    const { data } = await call("wait_for_settle", { timeout_ms: 180_000 });
    assert.equal(data.settled, true, JSON.stringify(data));
    assert.ok(data.progress.total > 0);
  });

  await check("summarizes the project", async () => {
    const { data } = await call("get_project");
    assert.equal(`${data.project.owner}/${data.project.repo}`, PROJECT);
  });

  await check("lists atoms and describes one in detail", async () => {
    const { data } = await call("list_atoms");
    assert.ok(data.atoms.length > 0);
    const candidate = data.atoms.find(
      (a) => a.type !== "Output" && a.status === "ready" && a.feeds?.length,
    );
    assert.ok(candidate, "a ready atom with downstream connections");
    const { data: detail } = await call("get_atom", { atom: candidate.id });
    assert.equal(detail.id, candidate.id);
    assert.ok(Array.isArray(detail.params));
    if (detail.output?.bounding_box) firstGeometryAtom = candidate;
  });

  await check("renders a PNG of the project", async () => {
    const { content } = await call("render_image", { view: "iso", size: 400 });
    const image = content.find((c) => c.type === "image");
    assert.ok(image, "image content");
    const bytes = Buffer.from(image.data, "base64");
    assert.equal(bytes.subarray(1, 4).toString(), "PNG");
  });

  await check("exports STL to disk", async () => {
    const { data } = await call("export_geometry", { format: "STL" });
    assert.ok(fs.existsSync(data.path), data.path);
    assert.ok(data.bytes > 84, `STL is ${data.bytes} bytes`);
  });

  await check("refuses to add atoms before the modeling guide", async () => {
    await expectError("add_atom", { type: "Constant" }, "CONFLICT");
    const { data: guide } = await call("get_modeling_guide");
    assert.match(guide, /built-in/);
  });

  await check(
    "adds, edits, and wires atoms as one undo step, then undoes it",
    async () => {
      const before = (await call("list_atoms")).data.atoms.length;
      const { data } = await call("apply_edits", {
        description: "e2e check",
        edits: [
          {
            tool: "add_atom",
            arguments: { type: "Constant", name: "E2E_Width" },
          },
          {
            tool: "add_atom",
            arguments: { type: "Equation", ref: "E2E_Double" },
          },
          {
            tool: "set_param",
            arguments: {
              atom: "E2E_Double",
              param: "Current Equation",
              value: "x * 2",
            },
          },
          {
            tool: "connect",
            arguments: { from: "E2E_Width", to: "E2E_Double", input: "x" },
          },
        ],
      });
      assert.equal(data.applied, 4);
      const doubleId = data.results[1].result.id;
      await call("wait_for_settle", { timeout_ms: 60_000 });
      const { data: doubled } = await call("get_atom", { atom: doubleId });
      assert.equal(doubled.output?.value, 20, JSON.stringify(doubled.output));

      const { data: history } = await call("get_undo_history");
      assert.deepEqual(history.steps[0], {
        description: "AI: e2e check",
        by_agent: true,
        by_this_chat: true,
      });
      await call("undo");
      await call("wait_for_settle", { timeout_ms: 120_000 });
      const after = (await call("list_atoms")).data.atoms.length;
      assert.equal(after, before);
    },
  );

  await check("rolls back a batch that fails part way", async () => {
    const before = (await call("list_atoms")).data.atoms.length;
    await expectError(
      "apply_edits",
      {
        description: "should roll back",
        edits: [
          {
            tool: "add_atom",
            arguments: { type: "Constant", name: "E2E_Temp" },
          },
          {
            tool: "set_param",
            arguments: { atom: "E2E_Temp", param: "No such param", value: 1 },
          },
        ],
      },
      "NOT_FOUND",
    );
    assert.equal((await call("list_atoms")).data.atoms.length, before);
  });

  await check(
    "re-points a deferred Extract Tag, and a failed batch leaves it as it was",
    async () => {
      const before = (await call("list_atoms")).data.atoms.length;
      // A part tagged "e2e wood", picked out by an Extract Tag in a molecule
      // whose output nothing uses
      const { data: setup } = await call("apply_edits", {
        description: "e2e Extract Tag setup",
        edits: [
          { tool: "add_atom", arguments: { type: "Rectangle", ref: "E2E_R" } },
          {
            tool: "add_atom",
            arguments: {
              type: "Extrude",
              ref: "E2E_Board",
              inputs: { geometry: "E2E_R" },
            },
          },
          {
            tool: "add_atom",
            arguments: {
              type: "Tag",
              ref: "E2E_Tag",
              params: { "Add Tag": "e2e wood" },
              inputs: { geometry: "E2E_Board" },
            },
          },
          {
            tool: "add_atom",
            arguments: { type: "Molecule", name: "E2E_Sheets" },
          },
          {
            tool: "add_atom",
            arguments: {
              type: "Input",
              molecule: "E2E_Sheets",
              name: "Shapes",
              ref: "E2E_Shapes",
              params: { "Input Type": "geometry" },
            },
          },
          {
            tool: "connect",
            arguments: { from: "E2E_Tag", to: "E2E_Sheets", input: "Shapes" },
          },
          {
            tool: "add_atom",
            arguments: {
              type: "ExtractTag",
              molecule: "E2E_Sheets",
              inputs: { geometry: "E2E_Shapes" },
            },
          },
        ],
      });
      try {
        const id = (edit) => setup.results[edit].result.id;
        const [tag, sheets, extract] = [id(2), id(3), id(6)];
        await call("wait_for_settle", { timeout_ms: 120_000 });
        await call("set_param", {
          atom: extract,
          param: "e2e wood",
          value: true,
        });
        // Leaving the molecule defers the Extract Tag; then the tag is renamed
        await call("open_molecule", { molecule: sheets });
        await call("open_molecule", { molecule: "" });
        const { data: inside } = await call("list_atoms", { molecule: sheets });
        assert.equal(
          inside.atoms.find((a) => a.id === extract)?.status,
          "deferred",
          JSON.stringify(inside.atoms),
        );
        await call("set_param", {
          atom: tag,
          param: "Add Tag",
          value: "e2e cnc",
        });
        await call("wait_for_settle", { timeout_ms: 120_000 });
        const steps = (await call("get_undo_history")).data.steps;

        // Edits 1 to 3 re-point it, which needs its tags as they are now. Edit
        // 4 fails, so none of them stay.
        const failed = await expectError(
          "apply_edits",
          {
            description: "should roll back",
            edits: [
              {
                tool: "set_param",
                arguments: {
                  atom: extract,
                  param: "e2e wood (missing)",
                  value: false,
                },
              },
              {
                tool: "set_param",
                arguments: { atom: extract, param: "e2e cnc", value: true },
              },
              {
                tool: "set_param",
                arguments: { atom: extract, param: "Untagged", value: true },
              },
              {
                tool: "set_param",
                arguments: { atom: tag, param: "No such param", value: 1 },
              },
            ],
          },
          "NOT_FOUND",
        );
        assert.match(failed.message, /^Edit 4 \(set_param\) failed/);
        const { data: after } = await call("get_atom", { atom: extract });
        assert.equal(after.name, "Extract e2e wood");
        assert.deepEqual(
          after.params.map((p) => [p.label, p.value]),
          [
            ["e2e cnc", false],
            ["e2e wood (missing)", true],
            ["Untagged", false],
            ["Not Keep Out", false],
          ],
        );
        assert.deepEqual((await call("get_undo_history")).data.steps, steps);
      } finally {
        // Undo the setup and each later edit that recorded an undo step
        for (let i = 0; i < 5; i++) {
          if ((await call("list_atoms")).data.atoms.length === before) break;
          await call("undo");
        }
        await call("wait_for_settle", { timeout_ms: 120_000 });
      }
      assert.equal((await call("list_atoms")).data.atoms.length, before);
    },
  );

  await check(
    "rewires an Assembly's parts when a batch that deleted them fails",
    async () => {
      const before = (await call("list_atoms")).data.atoms.length;
      const parts = ["E2E_A", "E2E_B", "E2E_C"];
      const { data: setup } = await call("apply_edits", {
        description: "e2e Assembly setup",
        edits: [
          {
            tool: "add_atom",
            arguments: { type: "Rectangle", ref: "E2E_Base" },
          },
          ...parts.map((ref) => ({
            tool: "add_atom",
            arguments: {
              type: "Extrude",
              ref,
              inputs: { geometry: "E2E_Base" },
            },
          })),
          {
            tool: "add_atom",
            arguments: {
              type: "Assembly",
              ref: "E2E_Asm",
              params: { makeDisjoint: false },
            },
          },
          ...parts.map((from, i) => ({
            tool: "connect",
            arguments: { from, to: "E2E_Asm", input: `Shape${i + 1}` },
          })),
        ],
      });
      const id = (edit) => setup.results[edit].result.id;
      const [a, b, c, assembly] = [id(1), id(2), id(3), id(4)];
      const wiring = async () =>
        (await call("get_atom", { atom: assembly })).data.inputs
          .filter((input) => input.name.startsWith("Shape"))
          .map((input) => [input.name, input.from?.id ?? null]);
      try {
        await call("wait_for_settle", { timeout_ms: 120_000 });
        const wired = await wiring();
        assert.deepEqual(wired, [
          ["Shape 1", a],
          ["Shape2", b],
          ["Shape3", c],
          ["Shape4", null],
        ]);
        // Deleting A and B leaves the Assembly one free input, so undoing the
        // delete has to put Shape2 back to wire B into it
        await expectError(
          "apply_edits",
          {
            description: "should roll back",
            edits: [
              { tool: "delete_atoms", arguments: { atoms: [a, b] } },
              {
                tool: "set_param",
                arguments: { atom: assembly, param: "No such param", value: 1 },
              },
            ],
          },
          "NOT_FOUND",
        );
        await call("wait_for_settle", { timeout_ms: 120_000 });
        assert.deepEqual(await wiring(), wired);
        const { data: assembled } = await call("get_atom", { atom: assembly });
        assert.equal(
          assembled.status,
          "ready",
          JSON.stringify(assembled.error),
        );
        assert.equal(assembled.output?.part_count, 3);
      } finally {
        for (let i = 0; i < 5; i++) {
          if ((await call("list_atoms")).data.atoms.length === before) break;
          await call("undo");
        }
        await call("wait_for_settle", { timeout_ms: 120_000 });
      }
      assert.equal((await call("list_atoms")).data.atoms.length, before);
    },
  );

  await check(
    "imports RotatePattern from the library and patterns a part",
    async () => {
      const { data: lib } = await call("list_library_molecules", {
        query: "pattern",
      });
      assert.ok(
        lib.molecules.some((m) => m.repo === "BarbourSmith/RotatePattern"),
      );
      const before = (await call("list_atoms")).data.atoms.length;
      const { data: batch } = await call("apply_edits", {
        description: "e2e pattern check",
        edits: [
          {
            tool: "add_atom",
            arguments: { type: "Rectangle", ref: "E2E_Blade" },
          },
          {
            tool: "add_github_molecule",
            arguments: {
              repo: "BarbourSmith/RotatePattern",
              ref: "E2E_Pattern",
            },
          },
          {
            tool: "connect",
            arguments: { from: "E2E_Blade", to: "E2E_Pattern", input: "Shape" },
          },
          {
            tool: "set_param",
            arguments: { atom: "E2E_Pattern", param: "Number", value: 4 },
          },
          {
            tool: "set_param",
            arguments: { atom: "E2E_Pattern", param: "Angle", value: 90 },
          },
        ],
      });
      await call("wait_for_settle", { timeout_ms: 120_000 });
      const patternId = batch.results.find(
        (r) => r.tool === "add_github_molecule",
      ).result.id;
      const { data: pattern } = await call("get_atom", { atom: patternId });
      assert.equal(pattern.type, "GitHubMolecule");
      assert.equal(
        pattern.status,
        "ready",
        JSON.stringify(pattern.error || pattern.status),
      );
      assert.equal(
        pattern.output?.part_count,
        4,
        JSON.stringify(pattern.output),
      );
      await call("undo");
      await call("wait_for_settle", { timeout_ms: 120_000 });
      assert.equal((await call("list_atoms")).data.atoms.length, before);
    },
  );

  await check(
    "models against a plan, scans, and a datasheet, then undoes it",
    async () => {
      const github = "https://github.com";
      const before = (await call("list_atoms")).data.atoms.length;
      const { data: batch } = await call("apply_edits", {
        description: "e2e reference check",
        edits: [
          {
            tool: "import_file",
            arguments: {
              url: `${github}/BarbourSmith/Abundance/blob/main/Puppet/images/Wall-Anchor-Deployed.png`,
              ref: "E2E_Plan",
            },
          },
          {
            tool: "import_file",
            arguments: {
              url: `${github}/KhronosGroup/glTF-Sample-Assets/blob/main/Models/Duck/glTF-Binary/Duck.glb`,
              ref: "E2E_Scan",
            },
          },
          {
            // A .gltf whose mesh is in a .bin file beside it
            tool: "import_file",
            arguments: {
              url: `${github}/KhronosGroup/glTF-Sample-Assets/blob/main/Models/Box/glTF/Box.gltf`,
              ref: "E2E_Box",
            },
          },
          {
            tool: "import_file",
            arguments: {
              url: `${github}/mozilla/pdf.js/blob/master/web/compressed.tracemonkey-pldi-09.pdf`,
              ref: "E2E_Sheet",
            },
          },
          { tool: "add_atom", arguments: { type: "Move", ref: "E2E_Move" } },
          {
            tool: "connect",
            arguments: { from: "E2E_Scan", to: "E2E_Move", input: "geometry" },
          },
          {
            tool: "set_param",
            arguments: { atom: "E2E_Move", param: "xDist", value: 500 },
          },
          {
            tool: "add_atom",
            arguments: { type: "Rectangle", ref: "E2E_Part" },
          },
          {
            tool: "add_atom",
            arguments: { type: "Extrude", ref: "E2E_Solid" },
          },
          {
            tool: "connect",
            arguments: { from: "E2E_Part", to: "E2E_Solid", input: "geometry" },
          },
          {
            tool: "add_atom",
            arguments: { type: "Assembly", ref: "E2E_Assembly" },
          },
          {
            // References can only join parts in an assembly that doesn't cut
            tool: "set_param",
            arguments: {
              atom: "E2E_Assembly",
              param: "makeDisjoint",
              value: false,
            },
          },
          {
            tool: "connect",
            arguments: {
              from: "E2E_Plan",
              to: "E2E_Assembly",
              input: "Shape1",
            },
          },
          {
            tool: "connect",
            arguments: {
              from: "E2E_Solid",
              to: "E2E_Assembly",
              input: "Shape2",
            },
          },
          {
            tool: "connect",
            arguments: {
              from: "E2E_Move",
              to: "E2E_Assembly",
              input: "Shape3",
            },
          },
        ],
      });
      const id = (edit) => batch.results[edit].result.id;
      const [plan, scan, box, sheet, move] = [0, 1, 2, 3, 4].map(id);
      const assembly = id(10);
      await call("wait_for_settle", { timeout_ms: 180_000 });

      for (const id of [plan, scan, box, sheet]) {
        const { data } = await call("get_atom", { atom: id });
        assert.equal(data.status, "ready", JSON.stringify(data.error));
        assert.equal(data.output.part_count, 0);
        assert.equal(data.output.references.length, 1);
      }

      // The scan moved 500 along X with the Move atom
      const scanBox = (await call("get_atom", { atom: scan })).data.output
        .references[0].bounding_box;
      const movedBox = (await call("get_atom", { atom: move })).data.output
        .references[0].bounding_box;
      assert.ok(Math.abs(movedBox.min[0] - scanBox.min[0] - 500) < 1e-6);

      // The assembly holds the one solid, with the plan and scan uncut
      const { data: assembled } = await call("get_atom", { atom: assembly });
      assert.equal(assembled.output.part_count, 1);
      assert.deepEqual(
        assembled.output.references.map((r) => r.kind),
        ["image", "model"],
      );

      const { content, data: render } = await call("render_image", {
        atom: assembly,
        size: 400,
      });
      assert.ok(content.find((c) => c.type === "image"));
      assert.equal(render.references_shown, 2);

      const { content: sheetContent, data: sheetData } = await call(
        "get_reference",
        { atom: sheet, pages: "1" },
      );
      assert.ok(fs.statSync(sheetData.path).size > 100_000);
      assert.match(sheetData.page_text[0].text, /Trace-based/);
      assert.ok(
        sheetContent.find((c) => c.type === "image"),
        "a page preview",
      );

      // A shape in the plan traces to points, and a zoomed view comes back
      const { content: traceContent, data: traced } = await call(
        "trace_reference",
        { atom: plan },
      );
      assert.ok(traceContent.find((c) => c.type === "image"));
      assert.ok(traced.points.length >= 3, JSON.stringify(traced));
      const { content: viewContent, data: viewed } = await call(
        "view_reference",
        { atom: sheet, size: 400 },
      );
      assert.ok(viewContent.find((c) => c.type === "image"));
      assert.ok(viewed.grid > 0);

      // Run mode has no repository to upload to
      const local = path.join(outDir, "photo.png");
      const png = content.find((c) => c.type === "image").data;
      fs.writeFileSync(local, Buffer.from(png, "base64"));
      await expectError("import_file", { path: local }, "CONFLICT");

      await call("undo");
      await call("wait_for_settle", { timeout_ms: 120_000 });
      assert.equal((await call("list_atoms")).data.atoms.length, before);
    },
  );

  if (firstGeometryAtom) {
    await check("selects an atom in the page", async () => {
      await call("select_atom", { atom: firstGeometryAtom.id });
    });
  }

  await check("lets a second chat work in the same tab", async () => {
    const second = chatBridge("Second chat");
    await second.start();
    try {
      await waitFor(
        async () => second.listSessions().length === 1,
        15_000,
        "the tab to connect to the second chat",
      );
      const { project } = await second.call(undefined, "get_project", {});
      assert.equal(`${project.owner}/${project.repo}`, PROJECT);
      // The dialog shows the connection's status
      await openDialog();
      await waitFor(
        async () =>
          (await dialog().getByText("AI agents connected: 2 chats").count()) >
          0,
        5_000,
        "the dialog to count two chats",
      );
      // The first chat still works, and the tab stays connected to it alone
      // once the second chat closes
      assert.equal((await call("get_project")).data.project.repo, project.repo);
      await second.stop();
      await waitFor(
        async () =>
          (await dialog()
            .getByText("AI agent connected", { exact: true })
            .count()) > 0,
        5_000,
        "the dialog to count one chat",
      );
      assert.equal(hub.listSessions().length, 1);
      await dialog().getByRole("button", { name: "Done" }).click();
      await dialog().waitFor({ state: "detached", timeout: 5000 });
    } finally {
      await second.stop();
    }
  });

  await check("reports no errors after all edits were undone", async () => {
    const { data } = await call("wait_for_settle", { timeout_ms: 180_000 });
    assert.equal(data.settled, true);
    assert.deepEqual(data.errors, []);
  });
} catch (err) {
  if (err !== PROJECT_DID_NOT_LOAD) throw err;
} finally {
  await browser.close();
  await client.close();
  await hub.stop();
  fs.rmSync(outDir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(
  `\n${results.length - failed.length}/${results.length} checks passed`,
);
process.exit(failed.length ? 1 : 0);
