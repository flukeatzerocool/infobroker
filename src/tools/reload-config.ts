// @implements REQ-040 REQ-098
// reload-config.ts — the infobroker_reload_config registration: input schema,
// description, annotations, and handler.
import { z } from "zod";
import { envelopeOutputSchema } from "../output-schema.js";
import { err } from "../error-envelope.js";
import { json } from "../tool-responses.js";
import { audit } from "../audit-log.js";
import { configureAllProviders } from "../rate-limiter.js";
import { getConfig, reloadConfig, isSameKbConfig, getUserConfigDrift, migrateUserConfigLayer, patchUserConfigLayer, rollbackUserConfigLayer } from "../config.js";
import { configureUpdateCheck } from "../update-check.js";
import { resetGenericProviderCache } from "../providers/index.js";
import { initKb, flushKbWrites, getKbLockError, getKbEncryptionState } from "../kb.js";
import { sanitizeErrorMessage } from "../lib/sanitize-error.js";
import type { ToolContext } from "../tool-registration.js";
const RELOAD_CONFIG_INPUT = z.object({
      patch: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Partial configuration merged into the user layer (config.local.json) as it exists on disk before reloading; only operational keys are accepted (provider enablement/priority/rate limits/timeouts/retries, response shape, update check), `null` removes a key, and the exact bytes read are backed up"),
      migrate: z
        .boolean()
        .optional()
        .default(false)
        .describe("Back up and apply registered user-configuration-layer migrations before reloading (default false)"),
});

export function registerReloadConfig(ctx: ToolContext): void {
  ctx.instrumentTool(
    "infobroker_reload_config",
    {
      title: "Reload Configuration",
      description:
        "Re-read the configuration file and apply provider, rate-limit, and knowledge-base changes without restarting; active connections are preserved. Use when you have edited config.json or config.local.json, or when passing `patch` to change configuration programmatically. Do NOT use to inspect configuration or provider state (use infobroker_inspect_providers). `patch` merges a partial config into the user layer (config.local.json) as it exists on disk, accepting only an allow-listed set of operational keys (provider enablement, priority, rate limits, timeouts and retries; response shape; the update check) and rejecting transport, credential, safety, and resource-bound keys — edit the file directly for those. It validates and activates the merged result before writing, backs up the exact bytes read, and rolls the layer back if activation fails; a `null` value removes that key from the layer. `migrate` true backs up and applies registered user-layer migrations before reloading. The call re-reads the startup configuration source and reports any user-layer schema drift. If the new configuration is invalid, the previous configuration stays active and an error is returned. Returns an [OK] or [ERROR] JSON envelope.",
      inputSchema: RELOAD_CONFIG_INPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      outputSchema: envelopeOutputSchema,
    },
    async (params: z.infer<typeof RELOAD_CONFIG_INPUT>) => {
      try {
        let patchResult: { path: string; backup: string | null; changed: string[] } | null = null;
        if (params.patch && Object.keys(params.patch as Record<string, unknown>).length > 0) {
          patchResult = patchUserConfigLayer(params.patch as Record<string, unknown>);
          // REQ-098: configuration writes are recorded in the audit trail.
          audit("config_patch", `success (${patchResult.changed.join(", ")})`);
        }
        let migration: { changes: string[]; backup: string | null } | null = null;
        if (params.migrate) {
          const result = migrateUserConfigLayer();
          if (result) migration = { changes: result.changes, backup: result.backup };
        }
        const previousKb = getConfig().kb;
        const newConfig = reloadConfig();
        try {
          configureAllProviders(newConfig);
        } catch (activationError) {
          if (!patchResult) throw activationError;
          // REQ-040: a patch that cannot activate must not leave the new layer
          // serving. Restore the backup, or delete the layer the patch created.
          const activationMessage = activationError instanceof Error ? activationError.message : String(activationError);
          try {
            rollbackUserConfigLayer(patchResult.path, patchResult.backup);
            const restored = reloadConfig();
            configureAllProviders(restored);
            audit("config_reload", "failed activation — patched layer rolled back");
            return {
              content: [
                {
                  type: "text" as const,
                  text: `[ERROR] ${json(err("system", "config_error", `Configuration patch failed to activate (${activationMessage}). Previous configuration restored.`, "Edit config.local.json directly, then call reload_config"))}`,
                },
              ],
            };
          } catch (restoreError) {
            const restoreMessage = restoreError instanceof Error ? restoreError.message : String(restoreError);
            audit("config_reload", "failed activation — rollback failed");
            return {
              content: [
                {
                  type: "text" as const,
                  text: `[ERROR] ${json(err("system", "config_error", `Configuration patch failed to activate (${activationMessage}) and rollback failed (${restoreMessage}). The previous configuration may not be active.`, "Fix config.local.json by hand and restart the server"))}`,
                },
              ],
            };
          }
        }
        configureUpdateCheck(newConfig.state?.update_check === true, ctx.buildVersion);
        // REQ-040: rebuild generic providers so reload applies endpoint/mapping changes.
        resetGenericProviderCache();
        if (newConfig.kb && !isSameKbConfig(previousKb, newConfig.kb)) {
          flushKbWrites();
          initKb(newConfig.kb);
          console.error("[infobroker] Knowledge base re-initialized");
        }
        // REQ-098: config reloads are recorded in the audit trail.
        audit(
          "config_reload",
          migration
            ? `success with user-config migration (${migration.changes.length} change(s))`
            : `success (${Object.keys(newConfig.providers).length} providers)`
        );
        const lock = getKbLockError();
        const state = getKbEncryptionState();
        const guidance =
          state === "enabled"
            ? " Enabling encryption makes the store unrecoverable without the key — back up your key now (kb 'encryption' action, 'backup')."
            : state === "disabled"
              ? " Encryption disabled. If the store was previously encrypted it is now decrypted on disk; remove the key material only after confirming (kb 'encryption' action, 'status')."
              : "";
        const drift = getUserConfigDrift();
        const driftSummary = drift && drift.hasDrift
          ? ` User config drift: ${[
              drift.outdatedVersion ? `schema v${drift.declaredVersion} → v${drift.currentVersion}` : "",
              ...drift.renames.map((r) => `rename "${r.from}" → "${r.to}"`),
              ...drift.deprecated.map((d) => `deprecated "${d.path}"`),
              ...drift.unrecognized.map((u) => `unrecognized "${u}"`),
            ]
              .filter(Boolean)
              .join("; ")}.`
          : "";
        const migrationSummary = migration
          ? ` Migrated user config layer: ${migration.changes.join("; ")}${migration.backup ? ` (backup: ${migration.backup})` : ""}.`
          : "";
        const patchSummary = patchResult
          ? ` Patched user config layer: ${patchResult.changed.join("; ")}${patchResult.backup ? ` (backup: ${patchResult.backup})` : ""}.`
          : "";
        const message =
          `Configuration reloaded. Knowledge base encryption: ${state}.${guidance}${driftSummary}${patchSummary}${migrationSummary}` +
          (lock ? ` Knowledge base LOCKED: ${lock.message}` : "");
        return {
          content: [
            {
              type: "text" as const,
              text: `[OK] ${json({
                status: "ok",
                provider: "system",
                results: [
                  {
                    message,
                    provider_count: Object.keys(newConfig.providers).length,
                    config_drift: drift && drift.hasDrift ? drift : null,
                    patch: patchResult,
                    migration,
                  },
                ],
              })}`,
            },
          ],
        };
      } catch (e) {
        audit("config_reload", "failed — previous config remains active");
        return {
          content: [
            {
              type: "text" as const,
              text: `[ERROR] ${json(err("system", "config_error", sanitizeErrorMessage((e instanceof Error ? e.message : String(e)) + ". Previous config remains active."), "Fix config.json and retry"))}`,
            },
          ],
        };
      }
    }
  );
}
