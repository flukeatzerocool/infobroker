// @implements REQ-071
import { parseDocument } from "htmlparser2";
import { is as matchesSelector, selectAll } from "css-select";
import type { AnyNode, Element } from "domhandler";
import { isTag } from "domhandler";
import {
  getAttributeValue,
  getChildren,
  getInnerHTML,
  getOuterHTML,
  getParent,
  getText,
  removeElement,
} from "domutils";

export const USER_AGENT = "Infobroker (+https://github.com/flukeatzerocool/infobroker)";

export class HtmlSelection {
  constructor(private readonly nodes: AnyNode[]) {}

  get length(): number {
    return this.nodes.length;
  }

  toArray(): AnyNode[] {
    return [...this.nodes];
  }

  get(index: number): AnyNode | undefined {
    return this.nodes[index];
  }

  first(): HtmlSelection {
    return new HtmlSelection(this.nodes.slice(0, 1));
  }

  each(callback: (index: number, node: AnyNode) => unknown): this {
    for (let i = 0; i < this.nodes.length; i++) {
      if (callback(i, this.nodes[i]!) === false) break;
    }
    return this;
  }

  find(selector: string): HtmlSelection {
    const contexts: AnyNode[] = [];
    for (const node of this.nodes) {
      if (!isTag(node)) continue;
      contexts.push(...getChildren(node));
    }
    if (contexts.length === 0) return new HtmlSelection([]);
    return new HtmlSelection(selectAll(selector, contexts));
  }

  closest(selector: string): HtmlSelection {
    const found: AnyNode[] = [];
    for (const node of this.nodes) {
      let current: AnyNode | null = node;
      while (current !== null) {
        if (isTag(current) && matchesSelector(current, selector)) {
          if (!found.includes(current)) found.push(current);
          break;
        }
        current = getParent(current);
      }
    }
    return new HtmlSelection(found);
  }

  filter(predicate: (index: number, node: AnyNode) => boolean): HtmlSelection {
    return new HtmlSelection(this.nodes.filter((node, index) => predicate(index, node)));
  }

  not(selector: string): HtmlSelection {
    return new HtmlSelection(this.nodes.filter((node) => !(isTag(node) && matchesSelector(node, selector))));
  }

  contents(): HtmlSelection {
    const out: AnyNode[] = [];
    for (const node of this.nodes) {
      if (isTag(node)) out.push(...getChildren(node));
    }
    return new HtmlSelection(out);
  }

  remove(): this {
    for (const node of this.nodes) {
      if (getParent(node) !== null) removeElement(node as never);
    }
    return this;
  }

  attr(name: string): string | undefined {
    const node = this.nodes[0];
    if (!node || !isTag(node)) return undefined;
    return getAttributeValue(node as Element, name);
  }

  text(): string {
    return getText(this.nodes);
  }

  html(): string {
    if (this.nodes.length === 0) return "";
    return this.nodes.map((node) => getInnerHTML(node)).join("");
  }
}

export interface HtmlApi {
  (selector: string): HtmlSelection;
  (node: AnyNode): HtmlSelection;
  (nodes: AnyNode[]): HtmlSelection;
  root(): HtmlSelection;
  html(): string;
}

export function loadHtml(html: string): HtmlApi {
  const doc = parseDocument(html, { decodeEntities: true });
  const rootNodes = [...doc.children];
  const create = (nodes: AnyNode[]) => new HtmlSelection(nodes);
  const api = ((input: string | AnyNode | AnyNode[]) => {
    if (typeof input === "string") {
      return create(rootNodes.length > 0 ? selectAll(input, rootNodes) : []);
    }
    return create(Array.isArray(input) ? input : [input]);
  }) as HtmlApi;
  api.root = () => create(rootNodes);
  api.html = () => getOuterHTML(rootNodes);
  return api;
}

// Convert an HTML document or fragment to readable text. Never-content tags
// (script, style, noscript, template, svg, iframe, head) and comments are
// dropped unconditionally. Structural boilerplate (nav, header, footer, aside,
// form, button, dialog) is dropped outside <main>/<article> while every
// descendant of those landmarks is retained. Entities are decoded via the
// parser and whitespace is collapsed.
export function htmlToText(html: string): string {
  if (!html) return "";
  if (!/<[a-z!/?]/i.test(html)) return html.trim();
  const $ = loadHtml(html);
  $("script,style,noscript,template,svg,iframe,head,.cookie-banner,.cookie-consent,.advertisement,.advert,.ad-slot").remove();
  $("*")
    .contents()
    .filter((_, node) => node.type === "comment")
    .remove();
  $("nav,header,footer,aside,form,button,dialog,[role='navigation'],[role='banner'],[role='contentinfo'],[role='complementary']")
    .filter((_, element) => $(element).closest("main, article").length === 0)
    .remove();
  const body = $("body");
  const text = body.length > 0 ? body.text() : $.root().text();
  return text.replace(/\s+/g, " ").trim();
}

export function stripHtml(html: string): string {
  return htmlToText(html);
}
