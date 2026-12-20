// @implements REQ-021 REQ-071
import { describe, it, expect } from "vitest";
import { rankPassages } from "../rerank.js";
import { htmlToText, stripHtml } from "./html.js";

describe("htmlToText", () => {
  it("returns plain text unchanged", () => {
    expect(htmlToText("hello world")).toBe("hello world");
  });

  it("removes tags and collapses whitespace", () => {
    expect(htmlToText("<p>Hello   <b>world</b></p>")).toBe("Hello world");
  });

  it("drops script and style content instead of leaking it as text", () => {
    const html = "<html><head><style>.a{color:red}</style><script>var x=1;</script></head><body><p>Body text</p></body></html>";
    expect(htmlToText(html)).toBe("Body text");
  });

  it("decodes entities", () => {
    expect(htmlToText("<p>a &amp; b &quot;c&quot;</p>")).toBe('a & b "c"');
  });

  it("keeps stripHtml as a compatible wrapper", () => {
    expect(stripHtml("<div><span>fallback</span></div>")).toBe("fallback");
  });

  it("strips embedded script and style inside main/article and removes dialog/noscript boilerplate", () => {
    const embedded =
      "<html><body><main><article><script>var x = 1</script><style>.x{}</style>" +
      "<p>Article prose.</p></article></main>" +
      "<dialog>Dialog text</dialog><noscript>Enable JavaScript</noscript></body></html>";
    const embeddedText = htmlToText(embedded);
    expect(embeddedText).toContain("Article prose.");
    expect(embeddedText).not.toContain("var x = 1");
    expect(embeddedText).not.toContain(".x{}");
    expect(embeddedText).not.toContain("Dialog text");
    expect(embeddedText).not.toContain("Enable JavaScript");
  });

  it("removes comments globally and drops non-content tags inside landmarks", () => {
    const html =
      "<html><body><!-- top comment --><main><article><!-- inline comment -->" +
      "<template>template text</template><svg>svg text</svg><iframe>iframe text</iframe>" +
      "<p>Visible prose.</p></article></main></body></html>";
    const text = htmlToText(html);
    expect(text).toContain("Visible prose.");
    expect(text).not.toContain("comment");
    expect(text).not.toContain("template text");
    expect(text).not.toContain("svg text");
    expect(text).not.toContain("iframe text");
  });

  it("strips nav/header/footer boilerplate outside main/article and keeps landmark descendants", () => {
    const repeatedLinks = Array.from({ length: 10 }, (_, i) => `<a href="/topic/${i}">Nav headline ${i}</a>`).join("");
    const html =
      `<html><body><nav>${repeatedLinks}</nav>` +
      `<main><article><header><h1>Headline</h1><p class="byline">By Reporter</p></header>` +
      `<p>Article prose sentence.</p></article></main>` +
      `<footer>Site footer links</footer></body></html>`;
    const text = htmlToText(html);
    expect(text).toContain("Headline");
    expect(text).toContain("By Reporter");
    expect(text).toContain("Article prose sentence.");
    expect(text).not.toContain("Nav headline 0");
    expect(text).not.toContain("Site footer links");

    const nested = htmlToText(
      `<main><article><header>Headline</header><nav>Article nav</nav>` +
        `<p>Article prose sentence.</p><footer>Article footer</footer></article></main>`
    );
    expect(nested).toContain("Article nav");
    expect(nested).toContain("Article footer");
    expect(nested).toContain("Article prose sentence.");
  });

  it("keeps the article prose top-ranked across nav-heavy publisher variants", () => {
    const article =
      `<main><article><header><h1>Headline</h1><p class="byline">By Reporter</p></header>` +
      `<p>Article prose sentence.</p></article></main>`;
    const variants: Array<{ name: string; html: string }> = [
      {
        name: "Focus Taiwan topic links",
        html:
          `<html><body><nav>${Array.from({ length: 12 }, (_, i) => `<a href="/t/${i}">Focus Taiwan topic ${i}</a>`).join("")}</nav>` +
          article +
          `<footer>Focus Taiwan footer</footer></body></html>`,
      },
      {
        name: "Star News repeated headline feed",
        html:
          `<html><body><header>${Array.from({ length: 10 }, (_, i) => `<a href="/h/${i}">Star News headline ${i}</a>`).join("")}</header>` +
          article +
          `<aside>Star News sidebar</aside></body></html>`,
      },
      {
        name: "DC News Now menu and search markup",
        html:
          `<html><body><nav>${Array.from({ length: 8 }, (_, i) => `<a href="/m/${i}">DC News Now menu ${i}</a>`).join("")}</nav>` +
          `<form><input name="q" value="search"><button>Search DC News Now</button></form>` +
          `<dialog>Subscribe modal</dialog>` +
          article +
          `<footer>DC News Now footer</footer></body></html>`,
      },
    ];
    for (const variant of variants) {
      const text = htmlToText(variant.html);
      expect(text, variant.name).toContain("Headline");
      expect(text, variant.name).toContain("By Reporter");
      expect(text, variant.name).not.toContain("footer");
      expect(rankPassages(text, "Article prose sentence")[0]?.text, variant.name).toContain(
        "Article prose sentence."
      );
    }
  });
});
