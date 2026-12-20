// @implements REQ-071
import * as cheerio from "cheerio";

export const USER_AGENT = "Infobroker (+https://github.com/flukeatzerocool/infobroker)";

// Convert an HTML document or fragment to readable text. Never-content tags
// (script, style, noscript, template, svg, iframe, head) and comments are
// dropped unconditionally. Structural boilerplate (nav, header, footer, aside,
// form, button, dialog) is dropped outside <main>/<article> while every
// descendant of those landmarks is retained. Entities are decoded via the
// parser and whitespace is collapsed.
export function htmlToText(html: string): string {
  if (!html) return "";
  if (!/<[a-z!/?]/i.test(html)) return html.trim();
  const $ = cheerio.load(html);
  $("script,style,noscript,template,svg,iframe,head").remove();
  $("*")
    .contents()
    .filter((_, node) => node.type === "comment")
    .remove();
  $("nav,header,footer,aside,form,button,dialog")
    .filter((_, element) => $(element).closest("main, article").length === 0)
    .remove();
  const body = $("body");
  const text = body.length > 0 ? body.text() : $.root().text();
  return text.replace(/\s+/g, " ").trim();
}

export function stripHtml(html: string): string {
  return htmlToText(html);
}
