// @implements REQ-089 REQ-090 REQ-092
// tools/index.ts — the tool registration barrel: calls every tool's register
// function in the original registration order.
import type { ToolContext } from "../tool-registration.js";
import { registerSearchWeb } from "./search-web.js";
import { registerFetchPage } from "./fetch-page.js";
import { registerInspectProviders } from "./inspect-providers.js";
import { registerVerifyClaims } from "./verify-claims.js";
import { registerManageKb } from "./manage-kb.js";
import { registerReloadConfig } from "./reload-config.js";
import { registerGetCitations } from "./get-citations.js";

export function registerAllTools(ctx: ToolContext): void {
  registerSearchWeb(ctx);
  registerFetchPage(ctx);
  registerInspectProviders(ctx);
  registerVerifyClaims(ctx);
  registerManageKb(ctx);
  registerReloadConfig(ctx);
  registerGetCitations(ctx);
}
