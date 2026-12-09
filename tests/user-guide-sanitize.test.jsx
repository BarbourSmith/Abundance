import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import React from "react";
import { UserGuideMarkdown } from "../src/components/main-routes/UserGuidePage.jsx";
import localReadme from "../README.md?raw";

function renderGuide(markdown) {
  return render(<UserGuideMarkdown markdown={markdown} />).container;
}

describe("User Guide markdown", () => {
  afterEach(() => {
    cleanup();
    delete window.__guideScriptRan;
  });

  it("drops scripts, event handlers, iframes and javascript: links", () => {
    const container = renderGuide(
      [
        "# Title",
        "",
        "<script>window.__guideScriptRan = true;</script>",
        "",
        '<img src="https://example.com/a.png" alt="pic" onerror="window.__guideScriptRan = true">',
        "",
        '<a href="javascript:window.__guideScriptRan = true">raw link</a>',
        "",
        "[md link](javascript:window.__guideScriptRan=true)",
        "",
        '<iframe srcdoc="<p>hi</p>"></iframe>',
        "",
        "<style>body { display: none; }</style>",
        "",
        '<form action="https://example.com"><input name="q"></form>',
      ].join("\n"),
    );
    const html = container.innerHTML;

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector("form")).toBeNull();
    expect(html).not.toMatch(/onerror/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/display: none/);
    expect(window.__guideScriptRan).toBeUndefined();

    // The safe parts stay
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("https://example.com/a.png");
    expect(container.textContent).toContain("raw link");
    expect(container.textContent).toContain("md link");
  });

  it("still renders normal markdown and the HTML the guide uses", () => {
    const container = renderGuide(
      [
        "## Getting Started",
        "",
        "Some **bold** text and a [link](https://example.com) and an [anchor](#getting-started).",
        "",
        "```js",
        "const x = 1;",
        "```",
        "",
        '<img width="300" alt="shot" src="https://github.com/user-attachments/assets/x">',
        "",
        "<details>",
        "<summary>Contents</summary>",
        "",
        "- item",
        "",
        "</details>",
        "",
        '<table class="feature-row"><tr><td align="center" width="33%">',
        '<a class="feature-project" href="https://example.com/p" target="_blank" rel="noopener">',
        '<video src="/videos/a.mp4" autoplay muted loop playsinline preload="metadata"></video>',
        "</a></td></tr></table>",
        "",
        "[![video](https://img.youtube.com/vi/dQw4w9WgXcQ/0.jpg)](https://www.youtube.com/watch?v=dQw4w9WgXcQ)",
      ].join("\n"),
    );

    const h2 = container.querySelector("h2");
    expect(h2.id).toBe("getting-started");
    expect(h2.className).toContain("readme-h2");
    expect(container.querySelector("strong").textContent).toBe("bold");
    expect(
      container.querySelector('a[href="https://example.com"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('a[href="#getting-started"]'),
    ).not.toBeNull();
    expect(container.querySelector("pre code").textContent).toContain(
      "const x = 1;",
    );
    expect(container.querySelector("img[alt=shot]").getAttribute("width")).toBe(
      "300",
    );
    expect(container.querySelector("details summary").textContent).toBe(
      "Contents",
    );

    const table = container.querySelector("table.feature-row");
    expect(table).not.toBeNull();
    const link = table.querySelector("a.feature-project");
    expect(link.getAttribute("target")).toBe("_blank");
    const video = table.querySelector("video");
    expect(video.getAttribute("src")).toBe("/videos/a.mp4");
    expect(video.autoplay).toBe(true);
    expect(video.loop).toBe(true);

    // The YouTube player is added by the guide itself, after sanitizing
    const player = container.querySelector(".readme-video iframe");
    expect(player.getAttribute("src")).toBe(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    );
  });

  it("renders the bundled README without losing its sections", () => {
    const container = renderGuide(localReadme);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelectorAll("h2").length).toBeGreaterThan(3);
    expect(container.querySelectorAll("details").length).toBeGreaterThan(0);
    expect(container.querySelectorAll("img").length).toBeGreaterThan(10);
  });
});
