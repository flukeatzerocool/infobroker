// @implements REQ-003 REQ-011 REQ-020 REQ-070 REQ-071
// ClinicalTrials.gov API v2 adapter: summary registry records only. The fixtures
// pin the summary mapping (status, study type, phase, conditions, sponsor,
// enrolment, last update), the canonical path-unique study link, the env
// override, the retry path, the page-size clamp, and the health ladder.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetryableError } from "../retry.js";
import { provider } from "./clinical_trials.js";

const mockFetch = vi.fn(async (_url: string, _init?: unknown): Promise<Response> =>
  new Response("{}", { status: 200 })
);

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string, init?: unknown) => mockFetch(url, init),
}));

function searchUrl(): string {
  return String(mockFetch.mock.calls.at(-1)![0]);
}

function studiesResponse(studies: unknown[]): Response {
  return new Response(JSON.stringify({ studies }), { status: 200 });
}

beforeEach(() => {
  mockFetch.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const ALZHEIMER_STUDY = {
  protocolSection: {
    identificationModule: {
      nctId: "NCT05509387",
      briefTitle:
        "Investigating if a Stronger tDCS Intensity is More Effective for Improving Naming Ability in People Living With Alzheimer's Disease",
      officialTitle: "A Randomized Study of tDCS Intensity in Alzheimer's Disease",
    },
    statusModule: {
      overallStatus: "RECRUITING",
      lastUpdatePostDateStruct: { date: "2024-08-13", type: "ACTUAL" },
    },
    sponsorCollaboratorsModule: { leadSponsor: { name: "Baycrest" } },
    conditionsModule: { conditions: ["Alzheimer Disease"] },
    designModule: {
      studyType: "INTERVENTIONAL",
      phases: ["NA"],
      enrollmentInfo: { count: 42, type: "ACTUAL" },
    },
  },
};

describe("ClinicalTrials.gov search adapter (REQ-003, REQ-020)", () => {
  it("maps a study into a fully attributed trial result", async () => {
    mockFetch.mockImplementation(async () => studiesResponse([ALZHEIMER_STUDY]));

    const results = await provider.search("recruiting clinical trials for Alzheimer's disease", {
      max_results: 5,
    });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      title:
        "Investigating if a Stronger tDCS Intensity is More Effective for Improving Naming Ability in People Living With Alzheimer's Disease",
      url: "https://clinicaltrials.gov/study/NCT05509387",
      snippet:
        "Recruiting · Interventional · Alzheimer Disease · Baycrest · 42 enrolled · last updated 2024-08-13",
      published_date: "2024-08-13",
      source_type: "clinical_trial",
      attribution: "ClinicalTrials.gov",
      license: "ClinicalTrials.gov Terms and Conditions",
      license_url: "https://clinicaltrials.gov/about-site/terms-conditions",
    });
  });

  it("falls back to the official title and joins multiple phases and conditions", async () => {
    mockFetch.mockImplementation(async () =>
      studiesResponse([
        {
          protocolSection: {
            identificationModule: {
              nctId: "NCT00646269",
              officialTitle:
                "Efficacy Assessment of Three Non Pharmacological Therapies in Alzheimer's Disease",
            },
            statusModule: {
              overallStatus: "COMPLETED",
              lastUpdatePostDateStruct: { date: "2026-05-14" },
            },
            sponsorCollaboratorsModule: {
              leadSponsor: { name: "University Hospital, Bordeaux" },
            },
            conditionsModule: {
              conditions: [
                "Alzheimer's Disease",
                "Mild Cognitive Impairment",
                "Dementia",
                "Frailty",
              ],
            },
            designModule: {
              studyType: "OBSERVATIONAL",
              phases: ["PHASE1", "PHASE2"],
            },
          },
        },
      ])
    );

    const results = await provider.search("q");

    expect(results).toHaveLength(1);
    expect(results[0]!.title).toBe(
      "Efficacy Assessment of Three Non Pharmacological Therapies in Alzheimer's Disease"
    );
    expect(results[0]!.snippet).toBe(
      "Completed · Observational · Phase 1, Phase 2 · Alzheimer's Disease, Mild Cognitive Impairment, Dementia · University Hospital, Bordeaux · last updated 2026-05-14"
    );
  });

  it("drops a study with no NCT id", async () => {
    mockFetch.mockImplementation(async () =>
      studiesResponse([
        {},
        { protocolSection: { identificationModule: {} } },
        { protocolSection: { identificationModule: { nctId: "NCT00000001" } } },
      ])
    );

    const results = await provider.search("q");
    expect(results).toHaveLength(1);
    expect(results[0]!.url).toBe("https://clinicaltrials.gov/study/NCT00000001");
    expect(results[0]!.title).toBe("(untitled)");
  });

  it("throws a retryable error for a non-OK response", async () => {
    mockFetch.mockImplementation(async () => new Response("", { status: 500 }));
    await expect(provider.search("q")).rejects.toBeInstanceOf(RetryableError);
  });

  it("sends query.term, pageSize, and fields to the studies endpoint", async () => {
    mockFetch.mockImplementation(async () => studiesResponse([]));

    await provider.search("alzheimer", { max_results: 5 });

    const url = searchUrl();
    expect(url).toContain("https://clinicaltrials.gov/api/v2/studies");
    expect(url).toContain("query.term=alzheimer");
    expect(url).toContain("pageSize=5");
    expect(url).toContain("fields=");
    expect(url).toContain("NCTId");
    expect(url).toContain("LastUpdatePostDate");
  });

  it("clamps the page size to the documented 1-50 window", async () => {
    mockFetch.mockImplementation(async () => studiesResponse([]));

    await provider.search("q", { max_results: 500 });
    expect(searchUrl()).toContain("pageSize=50");

    mockFetch.mockClear();
    await provider.search("q", { max_results: 0 });
    expect(searchUrl()).toContain("pageSize=1");

    mockFetch.mockClear();
    await provider.search("q");
    expect(searchUrl()).toContain("pageSize=10");
  });

  it("forwards the cancellation signal to the request", async () => {
    mockFetch.mockImplementation(async () => studiesResponse([]));
    const controller = new AbortController();

    await provider.search("q", { signal: controller.signal });

    expect(mockFetch.mock.calls.at(-1)![1]).toMatchObject({ signal: controller.signal });
  });
});

describe("ClinicalTrials.gov endpoint override (REQ-011)", () => {
  it("moves both search and health to the configured origin", async () => {
    vi.stubEnv("INFOBROKER_CLINICAL_TRIALS_URL", "https://mirror.example/api/v2");
    mockFetch.mockImplementation(async () => studiesResponse([ALZHEIMER_STUDY]));

    const results = await provider.search("q");
    expect(searchUrl()).toContain("https://mirror.example/api/v2/studies");
    // The canonical citation does not move with an API mirror.
    expect(results[0]!.url).toBe("https://clinicaltrials.gov/study/NCT05509387");

    mockFetch.mockClear();
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    await provider.health();
    expect(searchUrl()).toContain("https://mirror.example/api/v2/studies");
  });

  it("keeps the shipped origin for an empty or whitespace override", async () => {
    mockFetch.mockImplementation(async () => studiesResponse([]));

    vi.stubEnv("INFOBROKER_CLINICAL_TRIALS_URL", "   ");
    await provider.search("q");
    expect(searchUrl()).toContain("https://clinicaltrials.gov/api/v2/studies");

    mockFetch.mockClear();
    vi.stubEnv("INFOBROKER_CLINICAL_TRIALS_URL", "");
    await provider.search("q");
    expect(searchUrl()).toContain("https://clinicaltrials.gov/api/v2/studies");
  });
});

describe("ClinicalTrials.gov health (REQ-013)", () => {
  it("reports active on an OK probe", async () => {
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    await expect(provider.health()).resolves.toMatchObject({ status: "active" });
  });

  it("reports degraded on a non-OK response", async () => {
    mockFetch.mockImplementation(async () => new Response("", { status: 503 }));
    await expect(provider.health()).resolves.toMatchObject({ status: "degraded" });
  });

  it("reports inactive when the probe cannot connect", async () => {
    mockFetch.mockImplementation(async () => {
      throw new Error("network down");
    });
    await expect(provider.health()).resolves.toMatchObject({ status: "inactive" });
  });
});
