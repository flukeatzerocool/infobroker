# Fixture Report

```report-manifest
{
  "shape": "Fact-Check",
  "audience": "analyst",
  "target_length": 800,
  "language": "en",
  "as_of": "2026-10-26",
  "handling": "TLP:CLEAR",
  "methodology": "Two independent sources, cross-checked.",
  "assumptions": ["The cached source reflects the live page."],
  "alternatives": ["A newer revision may supersede the source."],
  "gaps": ["No primary document was available."],
  "claims": [
    {
      "claim": "the bridge inspection found the structure sound",
      "verdict": "Mostly True",
      "confidence": "High",
      "likelihood": "likely",
      "sources": ["S1"],
      "support_span": "The bridge inspection found the structure sound."
    }
  ]
}
```

## Executive Summary

The bridge inspection found the structure sound. [S1]

## Methodology & Scope

Two sources were fetched and compared. The scope was the 2026 inspection only.

## Key Findings

### Inspection outcome

**Finding:** The bridge inspection found the structure sound. [S1]
**Confidence:** High
**Sources:** S1
**Contradictions:** none found
**Gaps:** no load-rating baseline

## Claim Verdicts

| # | Claim | Verdict | Confidence | Likelihood | Justification | Sources |
|---|-------|---------|------------|------------|---------------|---------|
| 1 | The bridge inspection found the structure sound. | Mostly True | High | likely | Two independent sources agree. | [S1] |

## Assumptions

The cached source reflects the live inspection page.

## Analysis of Alternatives

A superseding inspection could reverse the finding. A newer primary record would change the judgment.

## Evidence & Sources

- [S1] https://example.com/bridge-inspection supports the inspection outcome.

## Contradictions

None found.

## Gaps

No load-rating baseline was available.

## Source Register

| # | Source | Type | Primary/Secondary | Reliability | Credibility | Relevant interests | Published | Accessed | DOI | URL |
|---|--------|------|-------------------|-------------|-------------|--------------------|-----------|----------|-----|-----|
| S1 | Bridge inspection | primary | primary | A | 1 | none | 2026-01-15 | 2026-10-26 | 10.1000/example | https://example.com/bridge-inspection |
| S2 | Bridge archive | primary | primary | A | 1 | none | 2026-01-15 | 2026-10-26 | 10.1000/archive | example.com/bridge-archive |

## Recommendations

Recheck the inspection after the deck repair.
