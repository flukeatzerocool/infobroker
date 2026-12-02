// @implements REQ-003
// Attribution and licence metadata survive normalization for providers whose
// terms require a credit or a licence label on reuse.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFetch = vi.fn(async (_url: string): Promise<Response> => new Response("{}", { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string) => mockFetch(url),
}));

import { provider as openstreetmap } from "./openstreetmap.js";
import { provider as stackExchange } from "./stack_exchange.js";

beforeEach(() => {
  mockFetch.mockReset();
});

describe("provider attribution fields (REQ-003)", () => {
  it("OpenStreetMap results carry the ODbL credit and licence URL", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify([{ display_name: "Berlin", lat: "52.5", lon: "13.4", type: "city" }]),
        { status: 200 }
      )
    );
    const results = await openstreetmap.search("Berlin");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      attribution: "© OpenStreetMap contributors",
      license: "ODbL-1.0",
      license_url: "https://www.openstreetmap.org/copyright",
    });
  });

  it("Stack Exchange results carry the owner and CC-BY-SA credit", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              title: "How to test",
              link: "https://stackoverflow.com/q/1",
              body: "<p>Answer body</p>",
              creation_date: 1_700_000_000,
              owner: { display_name: "Ada", link: "https://stackoverflow.com/users/1" },
            },
          ],
        }),
        { status: 200 }
      )
    );
    const results = await stackExchange.search("test");
    expect(results).toHaveLength(1);
    expect(results[0].attribution).toContain("Ada");
    expect(results[0].attribution).toContain("https://stackoverflow.com/users/1");
    expect(results[0].license).toBe("CC-BY-SA-4.0");
    expect(results[0].license_url).toBe("https://stackoverflow.com/help/licensing");
  });
});
