import puppeteer, { TimeoutError } from "puppeteer";
import projects_to_test from "./projects_to_test.js";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import fs from "fs";
import { authorizeGitHubRequests, GITHUB_API } from "./githubAuth.js";

/**
 * Screenshot test. Loads each project in projects_to_test.js from the build
 * under test and from the live site, saves a screenshot of each in
 * Puppet/images, and saves main.png showing them side by side. Fails when a
 * project doesn't finish loading from the build under test; the live site is
 * only there to compare against.
 *
 * Each load gets a fresh browser profile, so a stuck page can't hold up the
 * next load and every load starts with an empty cache. A load that fails is
 * tried once more, and a project fails only if both tries do. A failed load
 * logs the requests that failed or never got an answer and the errors the
 * page reported, and its screenshot is of the page as it was.
 *
 * Usage, with the app served on port 4444 (CI serves the production build):
 *   node Puppet/index.js
 * Set GITHUB_TOKEN to keep the page's GitHub requests off the unauthenticated
 * rate limit (see githubAuth.js), and ABUNDANCE_TEST_URL to test another URL.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const projectUser = "moatmaslow";
const TEST_URL = (
  process.env.ABUNDANCE_TEST_URL || "http://localhost:4444"
).replace(/\/$/, "");
const DEPLOYED_URL = "https://abundance.maslowcnc.com";
const IMAGES_DIR = path.join(__dirname, "images");

// App.jsx and RunMode.jsx add this element once the project has rendered.
const READY_SELECTOR = "#molecule-fully-render-puppeteer";
const LOAD_TIMEOUT_MS = 120000;
const TRIES = 2;
// Time for the view to finish drawing before the screenshot.
const TEST_SETTLE_MS = 10000;
const DEPLOYED_SETTLE_MS = 20000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** The promise's value, or undefined if it takes longer than ms. */
const within = (promise, ms) => Promise.race([promise, sleep(ms)]);
const clip = (text, length = 300) =>
  text.length > length ? `${text.slice(0, length)}…` : text;

/**
 * Record what a page does that could explain a load that never finishes:
 * requests that fail, requests that never get an answer, and errors.
 */
function watchPage(page) {
  const failed = [];
  const pending = new Map();
  const errors = [];
  page.on("request", (request) => {
    if (/^https?:/.test(request.url())) pending.set(request, Date.now());
  });
  page.on("requestfinished", (request) => pending.delete(request));
  page.on("requestfailed", (request) => {
    pending.delete(request);
    const reason = request.failure()?.errorText;
    // A navigation aborts whatever was still loading, which isn't a failure.
    if (reason !== "net::ERR_ABORTED") {
      failed.push(`${reason} ${clip(request.url())}`);
    }
  });
  page.on("response", (response) => {
    if (response.status() < 400) return;
    const rateLimited =
      response.url().startsWith(GITHUB_API) &&
      response.headers()["x-ratelimit-remaining"] === "0";
    failed.push(
      `${response.status()} ${clip(response.url())}` +
        (rateLimited ? " (GitHub rate limit used up)" : ""),
    );
  });
  page.on("pageerror", (error) => errors.push(clip(error.message)));
  page.on("console", (message) => {
    // Chrome logs each failed request too; those are listed above.
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource:")
    ) {
      errors.push(clip(message.text()));
    }
  });

  return () => {
    const now = Date.now();
    const unanswered = [...pending]
      .filter(([, since]) => now - since > 5000)
      .map(
        ([request, since]) =>
          `${request.method()} ${clip(request.url())} (${Math.round((now - since) / 1000)} s)`,
      );
    const lines = [];
    if (failed.length) lines.push("Failed requests:", ...failed.slice(0, 20));
    if (unanswered.length) {
      lines.push("Requests with no answer:", ...unanswered.slice(0, 20));
    }
    if (errors.length) lines.push("Errors in the page:", ...errors.slice(-10));
    if (!lines.length) {
      lines.push("No request failed or went unanswered, and no errors.");
    }
    return lines;
  };
}

/**
 * Open a project in a fresh browser profile, wait for it to render, and save
 * a screenshot. Returns { ok, seconds } or { ok: false, error, details,
 * captured }, where captured says whether the stuck page was saved.
 */
async function loadProject(browser, baseUrl, projectName, file, settleMs) {
  const context = await browser.createBrowserContext();
  const started = Date.now();
  let page;
  let describe = () => [];
  try {
    page = await context.newPage();
    describe = watchPage(page);
    await page.setViewport({ width: 1080, height: 1024 });
    await authorizeGitHubRequests(page);
    await page.goto(`${baseUrl}/run/${projectUser}/${projectName}`, {
      timeout: 60000,
    });
    try {
      await page.waitForSelector(READY_SELECTOR, { timeout: LOAD_TIMEOUT_MS });
    } catch (error) {
      if (!(error instanceof TimeoutError)) throw error;
      throw new Error(
        `Did not finish loading within ${LOAD_TIMEOUT_MS / 1000} s`,
      );
    }
    const seconds = (Date.now() - started) / 1000;
    await sleep(settleMs);
    await page.screenshot({ path: file });
    return { ok: true, seconds };
  } catch (error) {
    const details = describe();
    // A page that has stopped responding can't be captured.
    const captured =
      page &&
      (await within(
        page.screenshot({ path: file }).then(
          () => true,
          () => false,
        ),
        15000,
      ));
    return { ok: false, error: error.message, details, captured: !!captured };
  } finally {
    await within(context.close().catch(() => {}), 15000);
  }
}

/** Draw a card with a message, for a screenshot that couldn't be taken. */
async function drawCard(browser, file, title, message, color) {
  const escape = (text) =>
    String(text).replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1080, height: 1024 });
    await page.setContent(`<!DOCTYPE html>
      <html><body style="font-family: Arial, sans-serif; background: ${color};
        color: white; margin: 0; height: 100vh; display: flex;
        flex-direction: column; justify-content: center; align-items: center;
        text-align: center;">
        <div style="font-size: 24px; font-weight: bold; margin-bottom: 20px;">${escape(title)}</div>
        <div style="font-size: 16px; background: rgba(0,0,0,0.2); padding: 15px;
          border-radius: 5px; max-width: 80%; word-wrap: break-word;">${escape(message)}</div>
        <div style="margin-top: 20px; font-size: 14px; opacity: 0.8;">${new Date().toUTCString()}</div>
      </body></html>`);
    await page.screenshot({ path: file });
  } catch (error) {
    console.error(`Could not draw ${file}: ${error.message}`);
  } finally {
    await page.close().catch(() => {});
  }
}

/** Show a message on the GitHub Actions run page as well as in the log. */
function annotate(level, title, message) {
  if (!process.env.GITHUB_ACTIONS) {
    console.log(`${level}: ${title}: ${message}`);
    return;
  }
  const escapeData = (text) =>
    text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const escapeProperty = (text) =>
    escapeData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
  console.log(`::${level} title=${escapeProperty(title)}::${escapeData(message)}`);
}

function logFailure(heading, result) {
  console.log(heading);
  for (const line of result.details) console.log(`    ${line}`);
}

const describeResult = (result, tries = []) => {
  if (!result) return "not run";
  if (!result.ok) return `❌ ${result.error}`;
  const time = `${result.seconds.toFixed(1)} s`;
  return tries.length
    ? `⚠️ ${time}, on try ${tries.length + 1} (first: ${tries[0].error})`
    : `✅ ${time}`;
};

async function testProjects(browser) {
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
  const failures = [];
  const rows = [];

  for (const projectName of projects_to_test) {
    console.log(`Testing project: ${projectName}`);
    const testFile = path.join(IMAGES_DIR, `${projectName}-Test.png`);
    const failedTries = [];
    let result;
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      result = await loadProject(
        browser,
        TEST_URL,
        projectName,
        testFile,
        TEST_SETTLE_MS,
      );
      if (result.ok) break;
      failedTries.push(result);
      logFailure(
        `${projectName} did not load from ${TEST_URL} (try ${attempt} of ${TRIES}): ${result.error}`,
        result,
      );
    }
    if (result.ok) {
      console.log(
        `${projectName} loaded in ${result.seconds.toFixed(1)} s. Screenshot saved: ${testFile}`,
      );
      if (failedTries.length) {
        annotate(
          "warning",
          `${projectName} loaded only on its second try`,
          `The first try failed: ${failedTries[0].error}\n${failedTries[0].details.join("\n")}`,
        );
      }
    } else {
      failures.push(projectName);
      annotate(
        "error",
        `${projectName} did not load`,
        `${result.error}\n${result.details.join("\n")}`,
      );
      if (!result.captured) {
        await drawCard(
          browser,
          testFile,
          `${projectName} Test Failed`,
          result.error,
          "#f44336",
        );
      }
    }

    // The live site, to compare against. Not counted as a failure.
    const deployedFile = path.join(IMAGES_DIR, `${projectName}-Deployed.png`);
    const deployed = await loadProject(
      browser,
      DEPLOYED_URL,
      projectName,
      deployedFile,
      DEPLOYED_SETTLE_MS,
    );
    if (deployed.ok) {
      console.log(
        `${projectName} loaded from the live site in ${deployed.seconds.toFixed(1)} s. Screenshot saved: ${deployedFile}`,
      );
    } else {
      logFailure(
        `Deployed version not available for ${projectName}: ${deployed.error}`,
        deployed,
      );
      if (!deployed.captured) {
        await drawCard(
          browser,
          deployedFile,
          `${projectName} Deployed Unavailable`,
          "Deployed version could not be reached",
          "#ff9800",
        );
      }
    }
    rows.push(
      `| ${projectName} | ${describeResult(result, failedTries)} | ${describeResult(deployed)} |`,
    );
  }

  // Put the screenshots side by side in main.png.
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1080, height: 1024 });
    const mainUrl = pathToFileURL(path.join(__dirname, "main.html"));
    mainUrl.searchParams.set("projects", projects_to_test.join(","));
    await page.goto(mainUrl.href, { timeout: 30000 });
    await sleep(5000);
    const mainFile = path.join(IMAGES_DIR, "main.png");
    await page.screenshot({ path: mainFile, fullPage: true });
    console.log(`Screenshot saved: ${mainFile}`);
  } catch (mainError) {
    console.error("Error taking main.html screenshot:", mainError.message);
    failures.push("main.png");
  } finally {
    await page.close().catch(() => {});
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Screenshot test\n\n| Project | This build | Live site |\n| --- | --- | --- |\n${rows.join("\n")}\n\n`,
    );
  }
  return failures;
}

(async () => {
  let browser;
  let failures = [];
  try {
    browser = await puppeteer.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    failures = await testProjects(browser);
  } catch (error) {
    console.error(`Error processing projects:`, error);
    failures.push("the test itself");
  } finally {
    if (browser) {
      console.log(`Closing browser `);
      await within(browser.close(), 30000);
    }
  }
  console.log("All projects processed!");

  if (failures.length) {
    console.error(`Failed: ${failures.join(", ")}`);
    process.exit(1);
  }
  process.exit(0);
})();
