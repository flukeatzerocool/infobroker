// @implements REQ-071
import * as cheerio from "cheerio";

export const USER_AGENT = "Infobroker (+https://github.com/flukeatzerocool/infobroker)";

// Convert an HTML document or fragment to readable text. Drops boilerplate
// and non-content tags outside <main>/<article> (while retaining every
// descendant of those landmarks), decodes entities via the parser, and
// collapses whitespace.
export function htmlToText(html: string): string {
  if (!html) return "";
  if (!/<[a-z!/?]/i.test(html)) return html.trim();
  const $ = cheerio.load(html);
  $("nav,header,footer,aside,form,button,template,svg,iframe,script,style,noscript,head,dialog")
    .filter((_, element) => $(element).closest("main, article").length === 0)
    .remove();
  $("*")
    .contents()
    .filter((_, node) => node.type === "comment")
    .remove();
  const body = $("body");
  const text = body.length > 0 ? body.text() : $.root().text();
  return text.replace(/\s+/g, " ").trim();
}

export function stripHtml(html: string): string {
  return htmlToText(html);
}
