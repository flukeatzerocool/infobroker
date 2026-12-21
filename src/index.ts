// @implements REQ-001 REQ-002 REQ-004 REQ-013 REQ-015 REQ-020 REQ-020a REQ-020b REQ-020c REQ-020d REQ-020e REQ-020f REQ-020h REQ-020i REQ-020m REQ-076a REQ-120a REQ-021 REQ-021a REQ-021b REQ-021c REQ-021d REQ-021e REQ-021f REQ-024 REQ-024a REQ-024b REQ-024c REQ-026 REQ-027 REQ-028 REQ-030 REQ-031 REQ-032 REQ-034 REQ-035 REQ-036 REQ-040 REQ-060 REQ-060a REQ-060b REQ-060c REQ-060d REQ-060e REQ-060f REQ-060g REQ-064 REQ-065 REQ-066 REQ-067 REQ-070 REQ-074 REQ-075 REQ-076 REQ-079 REQ-081 REQ-083 REQ-086 REQ-097 REQ-098 REQ-099 REQ-102 REQ-105 REQ-060i REQ-110 REQ-111 REQ-111a REQ-111b REQ-112 REQ-113

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createToolMetrics } from "./tool-metrics.js";
import { collectNotices } from "./state-health.js";
import { createInstrumentTool } from "./tool-registration.js";
import { registerAllTools } from "./tools/index.js";
import { bootstrap, installSignalHandlers, startServer } from "./startup.js";
import { getConfig } from "./config.js";
import { refreshKbStoreStatus } from "./kb.js";

export { renderersForUrl } from "./fetch-handler.js";

const START_TIME = Date.now();
const SPEC_REVIEW_TIME = Date.now();
const toolMetrics = createToolMetrics();

const { buildVersion } = bootstrap();

refreshKbStoreStatus(getConfig().kb);
const startupNotices = collectNotices();
const server = new McpServer({
  name: "infobroker",
  version: "2026.12.21",
  ...(startupNotices.length > 0
    ? { instructions: `Infobroker state needs attention: ${startupNotices.map((notice) => notice.message).join(" ")}` }
    : {}),
});

registerAllTools({
  server,
  instrumentTool: createInstrumentTool(server, toolMetrics),
  toolMetrics,
  startedAt: START_TIME,
  specReviewTime: SPEC_REVIEW_TIME,
  buildVersion,
});

installSignalHandlers(buildVersion);
startServer(server);
