// @implements REQ-013 REQ-014 REQ-070
import { provider as duckduckgo } from "./duckduckgo.js";
import { provider as jina } from "./jina.js";
import { provider as wikipedia } from "./wikipedia.js";
import { provider as wiktionary } from "./wiktionary.js";
import { provider as wikidata } from "./wikidata.js";
import { provider as openstreetmap } from "./openstreetmap.js";
import { provider as internet_archive } from "./internet_archive.js";
import { provider as arxiv } from "./arxiv.js";
import { provider as semantic_scholar } from "./semantic_scholar.js";
import { provider as stack_exchange } from "./stack_exchange.js";
import { provider as github } from "./github.js";
import { provider as tavily } from "./tavily.js";
import { provider as searxng } from "./searxng.js";
import { provider as wiby } from "./wiby.js";
import { provider as openalex } from "./openalex.js";
import { provider as europepmc } from "./europe_pmc.js";
import { provider as crossref } from "./crossref.js";
import { provider as openaire } from "./openaire.js";
import { provider as doaj } from "./doaj.js";
import { provider as opencitations } from "./opencitations.js";
import { provider as hackernews } from "./hacker_news.js";
import { provider as gdelt } from "./gdelt.js";
import { provider as sec_edgar } from "./sec_edgar.js";
import { provider as world_bank } from "./world_bank.js";
import { provider as open_library } from "./open_library.js";
import { provider as clinical_trials } from "./clinical_trials.js";
import { provider as wikiquote } from "./wikiquote.js";
import { provider as wikisource } from "./wikisource.js";
import { createGenericProvider } from "./generic-http.js";
import { getConfig } from "../config.js";
import type { Provider } from "../types.js";

export const PROVIDERS: Record<string, Provider> = {
  duckduckgo,
  jina,
  wikipedia,
  wiktionary,
  wikidata,
  openstreetmap,
  internet_archive,
  arxiv,
  semantic_scholar,
  stack_exchange,
  github,
  tavily,
  searxng,
  wiby,
  openalex,
  europe_pmc: europepmc,
  crossref,
  openaire,
  doaj,
  opencitations,
  hacker_news: hackernews,
  gdelt,
  sec_edgar,
  world_bank,
  open_library,
  clinical_trials,
  wikiquote,
  wikisource,
};

const genericCache: Record<string, Provider> = {};

// REQ-040: a config reload must rebuild generic providers from the new
// configuration; the per-slug cache would otherwise serve stale endpoints.
export function resetGenericProviderCache(): void {
  for (const key of Object.keys(genericCache)) delete genericCache[key];
}

export function resolveProvider(slug: string): Provider | undefined {
  const registered = PROVIDERS[slug];
  if (registered) return registered;

  const cfg = getConfig().providers[slug];
  if (!cfg || cfg.tier !== "generic_http") return undefined;

  if (!genericCache[slug]) {
    genericCache[slug] = createGenericProvider(slug, cfg);
  }
  return genericCache[slug];
}
