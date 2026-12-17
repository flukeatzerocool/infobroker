// @implements REQ-145
// Conservative fallback kernel for safety-sensitive configuration (REQ-145).
// When a user layer is otherwise invalid, preserve valid stricter safety
// settings rather than silently relaxing them; malformed safety input is
// ignored and private-network fetching is never enabled by fallback.

export type PolicyMode = "off" | "flag" | "block";

const MODE_STRICTNESS: Record<PolicyMode, number> = { off: 0, flag: 1, block: 2 };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isPolicyMode(value: unknown): value is PolicyMode {
  return value === "off" || value === "flag" || value === "block";
}

function isValidThreshold(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function unionStrings(...lists: string[][]): string[] {
  const out: string[] = [];
  for (const list of lists) {
    for (const entry of list) {
      if (!out.includes(entry)) out.push(entry);
    }
  }
  return out;
}

export interface ConservativeFallbackLayer extends Record<string, unknown> {
  readonly preserved: string[];
}

/**
 * REQ-145: return a safety-only layer merged over the shipped defaults.
 * Preserves a valid stricter content-policy mode, the minimum valid threshold,
 * valid blocklist and pattern entries, and never enables private-network
 * fetching. Malformed safety values are ignored. The adopted safety keys are
 * exposed non-enumerably as `.preserved`.
 */
export function conservativeFallbackLayer(
  rawUserLayer: unknown,
  shippedBase: unknown
): ConservativeFallbackLayer {
  const user = isPlainObject(rawUserLayer) ? rawUserLayer : {};
  const base = isPlainObject(shippedBase) ? shippedBase : {};
  const userPolicy = isPlainObject(user["content_policy"]) ? user["content_policy"] : {};
  const basePolicy = isPlainObject(base["content_policy"]) ? base["content_policy"] : {};
  const userSourceQuality = isPlainObject(user["source_quality"]) ? user["source_quality"] : {};
  const baseSourceQuality = isPlainObject(base["source_quality"]) ? base["source_quality"] : {};

  const layer: Record<string, unknown> = {};
  const preserved: string[] = [];
  const policy: Record<string, unknown> = {};

  const baseMode = isPolicyMode(basePolicy["mode"]) ? basePolicy["mode"] : undefined;
  const userMode = isPolicyMode(userPolicy["mode"]) ? userPolicy["mode"] : undefined;
  let chosenMode = baseMode;
  if (
    userMode !== undefined &&
    (baseMode === undefined || MODE_STRICTNESS[userMode] >= MODE_STRICTNESS[baseMode])
  ) {
    chosenMode = userMode;
    if (baseMode === undefined || MODE_STRICTNESS[userMode] > MODE_STRICTNESS[baseMode]) {
      preserved.push("content_policy.mode");
    }
  } else if (userMode !== undefined && baseMode !== undefined) {
    // User asked for a weaker mode; keep the shipped stricter mode.
    chosenMode = baseMode;
  }
  if (chosenMode !== undefined) policy["mode"] = chosenMode;

  const baseThreshold = isValidThreshold(basePolicy["threshold"]) ? basePolicy["threshold"] : undefined;
  const userThreshold = isValidThreshold(userPolicy["threshold"]) ? userPolicy["threshold"] : undefined;
  if (userThreshold !== undefined && (baseThreshold === undefined || userThreshold <= baseThreshold)) {
    policy["threshold"] = userThreshold;
    preserved.push("content_policy.threshold");
  } else if (baseThreshold !== undefined && userThreshold === undefined) {
    policy["threshold"] = baseThreshold;
  } else if (baseThreshold !== undefined && userThreshold !== undefined) {
    policy["threshold"] = Math.min(baseThreshold, userThreshold);
  }

  const userPatterns = isPlainObject(userPolicy["patterns"]) ? userPolicy["patterns"] : null;
  const basePatterns = isPlainObject(basePolicy["patterns"]) ? basePolicy["patterns"] : {};
  if (userPatterns) {
    const mergedPatterns: Record<string, string[]> = {};
    let preservedCategory = false;
    for (const [category, value] of Object.entries(userPatterns)) {
      if (!isStringArray(value)) continue;
      const baseList = isStringArray(basePatterns[category]) ? (basePatterns[category] as string[]) : [];
      mergedPatterns[category] = unionStrings(value, baseList);
      if (value.length > 0) preservedCategory = true;
    }
    if (Object.keys(mergedPatterns).length > 0) {
      policy["patterns"] = mergedPatterns;
      if (preservedCategory) preserved.push("content_policy.patterns");
    }
  }

  if (Object.keys(policy).length > 0) layer["content_policy"] = policy;

  const userBlocklist = userSourceQuality["blocklist"];
  const baseBlocklist = isStringArray(baseSourceQuality["blocklist"])
    ? (baseSourceQuality["blocklist"] as string[])
    : [];
  if (isStringArray(userBlocklist)) {
    layer["source_quality"] = {
      blocklist: unionStrings(userBlocklist, baseBlocklist),
    };
    if (userBlocklist.length > 0) preserved.push("source_quality.blocklist");
  }

  // Never copy fetch.allow_private_urls from a broken user layer.
  Object.defineProperty(layer, "preserved", { value: preserved, enumerable: false });
  return layer as ConservativeFallbackLayer;
}
