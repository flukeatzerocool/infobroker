// @implements REQ-003 REQ-011 REQ-020 REQ-031b REQ-070 REQ-071
// ClinicalTrials.gov API v2: a keyless, summary-only trial registry. Only the
// `/studies` summary surface is read — no subject-level data, documents, or bulk
// download — because the NLM terms require attribution, current data, a stated
// processing date, and no proprietary claim over the database. Every record
// keeps a canonical `/study/NCT...` link, the record's last-update date, and the
// attribution and terms pointer.
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { infobrokerFetch } from "../http.js";
import { endpointInstances, probeEndpointInstances, withEndpointInstances } from "../endpoint-instances.js";

export const CLINICAL_TRIALS_DEFAULT_BASE = "https://clinicaltrials.gov/api/v2";

// The study page origin is fixed, not derived from the API base: an API mirror
// must not change the canonical citation a caller records.
const STUDY_ORIGIN = "https://clinicaltrials.gov";

const STUDY_FIELDS = [
  "NCTId",
  "BriefTitle",
  "OfficialTitle",
  "OverallStatus",
  "StudyType",
  "Phase",
  "Condition",
  "LeadSponsorName",
  "EnrollmentCount",
  "LastUpdatePostDate",
].join(",");

// REQ-011: the whole API origin is a deployment concern. An unset, empty or
// whitespace override keeps the shipped origin; a comma-separated list tries
// each instance in order.
export function clinicalTrialsBaseUrl(): string {
  return endpointInstances("clinical_trials", CLINICAL_TRIALS_DEFAULT_BASE)[0]!;
}

const STATUS_LABELS: Record<string, string> = {
  RECRUITING: "Recruiting",
  ACTIVE_NOT_RECRUITING: "Active, not recruiting",
  COMPLETED: "Completed",
  ENROLLING_BY_INVITATION: "Enrolling by invitation",
  NOT_YET_RECRUITING: "Not yet recruiting",
  SUSPENDED: "Suspended",
  TERMINATED: "Terminated",
  WITHDRAWN: "Withdrawn",
  EXPANDED_ACCESS: "Expanded access",
  UNKNOWN: "Unknown status",
};

const STUDY_TYPE_LABELS: Record<string, string> = {
  INTERVENTIONAL: "Interventional",
  OBSERVATIONAL: "Observational",
  EXPANDED_ACCESS: "Expanded access",
};

const PHASE_LABELS: Record<string, string> = {
  EARLY_PHASE1: "Early phase 1",
  PHASE1: "Phase 1",
  PHASE2: "Phase 2",
  PHASE3: "Phase 3",
  PHASE4: "Phase 4",
};

interface ClinicalTrialsStudy {
  protocolSection?: {
    identificationModule?: {
      nctId?: string;
      briefTitle?: string;
      officialTitle?: string;
    };
    statusModule?: {
      overallStatus?: string;
      lastUpdatePostDateStruct?: { date?: string };
      lastUpdatePostDate?: string;
    };
    sponsorCollaboratorsModule?: {
      leadSponsor?: { name?: string };
    };
    conditionsModule?: {
      conditions?: string[];
    };
    designModule?: {
      studyType?: string;
      phases?: string[];
      enrollmentInfo?: { count?: number | string };
    };
  };
}

// An unknown registry value is still readable: keep the words rather than drop
// the field. Known values come from the label tables.
function fallbackLabel(value: string): string {
  const words = value.replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function statusLabel(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return STATUS_LABELS[value] ?? fallbackLabel(value);
}

function studyTypeLabel(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return STUDY_TYPE_LABELS[value] ?? fallbackLabel(value);
}

function phasesLabel(values: string[] | undefined): string | undefined {
  const labels = (values ?? [])
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .filter((value) => value !== "NA")
    .map((value) => PHASE_LABELS[value] ?? fallbackLabel(value));
  return labels.length > 0 ? labels.join(", ") : undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function trialSnippet(study: ClinicalTrialsStudy): {
  snippet: string;
  publishedDate?: string;
} {
  const protocol = study.protocolSection ?? {};
  const status = statusLabel(protocol.statusModule?.overallStatus);
  const studyType = studyTypeLabel(protocol.designModule?.studyType);
  const phases = phasesLabel(protocol.designModule?.phases);
  const conditions = (protocol.conditionsModule?.conditions ?? [])
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .slice(0, 3);
  const sponsor = nonEmpty(protocol.sponsorCollaboratorsModule?.leadSponsor?.name);
  const count = protocol.designModule?.enrollmentInfo?.count;
  const enrolled = count !== undefined && count !== null && `${count}`.length > 0 ? `${count} enrolled` : undefined;
  const publishedDate = nonEmpty(
    protocol.statusModule?.lastUpdatePostDateStruct?.date ?? protocol.statusModule?.lastUpdatePostDate
  );

  const parts = [
    status,
    studyType,
    phases,
    conditions.length > 0 ? conditions.join(", ") : undefined,
    sponsor,
    enrolled,
    publishedDate ? `last updated ${publishedDate}` : undefined,
  ].filter((part): part is string => typeof part === "string" && part.length > 0);

  return { snippet: parts.join(" · ").slice(0, 500), publishedDate };
}

async function searchAt(base: string, query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const limit = Math.min(Math.max(options?.max_results ?? 10, 1), 50);
  // REQ-020d: the v2 API paginates by `pageToken`, so the adapter serves the
  // first page and the chain reports `page` as ignored rather than faking it.
  const params = new URLSearchParams({
    "query.term": query,
    pageSize: String(limit),
    fields: STUDY_FIELDS,
  });

  const resp = await infobrokerFetch(`${base}/studies?${params.toString()}`, {
    providerSlug: "clinical_trials",
    signal: options?.signal,
  });
  if (!resp.ok) throw new RetryableError(`ClinicalTrials.gov returned HTTP ${resp.status}`, resp.status);

  const data = (await resp.json()) as { studies?: ClinicalTrialsStudy[] };

  const raw: Array<Record<string, unknown>> = [];
  for (const study of data.studies ?? []) {
    const identification = study.protocolSection?.identificationModule ?? {};
    const nctId = nonEmpty(identification.nctId);
    if (!nctId) continue;

    const { snippet, publishedDate } = trialSnippet(study);
    raw.push({
      title: nonEmpty(identification.briefTitle) ?? nonEmpty(identification.officialTitle) ?? "(untitled)",
      url: `${STUDY_ORIGIN}/study/${nctId}`,
      snippet,
      ...(publishedDate ? { published_date: publishedDate } : {}),
      source_type: "clinical_trial",
      attribution: "ClinicalTrials.gov",
      license: "ClinicalTrials.gov Terms and Conditions",
      license_url: "https://clinicaltrials.gov/about-site/terms-conditions",
    });
  }

  return normalize(raw, "clinical_trials");
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  return withEndpointInstances("clinical_trials", CLINICAL_TRIALS_DEFAULT_BASE, (base) =>
    searchAt(base, query, options)
  );
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  return probeEndpointInstances("clinical_trials", CLINICAL_TRIALS_DEFAULT_BASE, async (base) => {
    const resp = await infobrokerFetch(`${base}/studies?query.term=test&pageSize=1&fields=NCTId`, {
      providerSlug: "clinical_trials",
    });
    return resp.ok;
  });
}

export const provider: Provider = {
  slug: "clinical_trials",
  tier: "free_http",
  capabilities: ["clinical_trials"],
  search,
  health,
};
