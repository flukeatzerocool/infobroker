// @implements REQ-026j
// The optional judge is advisory: disabled it makes no call, enabled it makes
// one bounded call and returns a label, and any failure returns null so the
// deterministic label is retained. The request carries only claim and span.
import { describe, it, expect, vi } from "vitest";
import { judgeSupport, DEFAULT_SUPPORT_JUDGE_TIMEOUT_MS } from "./support-judge.js";

const config = {
  enabled: true,
  endpoint: "https://judge.example/v1/chat",
  model: "nli-small",
};

function reply(content: unknown): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("judgeSupport (REQ-026j)", () => {
  it("makes no request when disabled", async () => {
    const fetchImpl = vi.fn();
    const label = await judgeSupport("a span", "a claim", { enabled: false }, fetchImpl as unknown as typeof fetch);
    expect(label).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("makes one request, returns the label, and sends only claim and span", async () => {
    const fetchImpl = vi.fn(async () => reply("entails"));
    const label = await judgeSupport(
      "the bridge inspection found the structure sound",
      "the bridge inspection found the structure sound",
      config,
      fetchImpl as unknown as typeof fetch,
    );
    expect(label).toBe("entails");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.temperature).toBe(0);
    expect(body.model).toBe("nli-small");
    const user = JSON.parse(body.messages[1].content);
    expect(user.claim).toBe("the bridge inspection found the structure sound");
    expect(user.span).toBe("the bridge inspection found the structure sound");
    expect(String(init.body)).not.toContain("url");
    expect(String(init.body)).not.toContain("snippet");
  });

  it("returns null on a non-OK response so the deterministic label survives", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 500 }));
    const label = await judgeSupport("a span", "a claim", config, fetchImpl as unknown as typeof fetch);
    expect(label).toBeNull();
  });

  it("returns null on a thrown or unparseable reply", async () => {
    const thrown = vi.fn(async () => {
      throw new Error("timeout");
    });
    expect(await judgeSupport("a span", "a claim", config, thrown as unknown as typeof fetch)).toBeNull();
    const unknown = vi.fn(async () => reply("maybe"));
    expect(await judgeSupport("a span", "a claim", config, unknown as unknown as typeof fetch)).toBeNull();
    expect(DEFAULT_SUPPORT_JUDGE_TIMEOUT_MS).toBe(5000);
  });
});
