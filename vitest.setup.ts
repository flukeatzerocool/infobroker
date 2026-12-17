// Vitest per-file setup: remove the file's temp root after its own `afterAll`
// hooks have run. Vitest runs hooks in reverse registration order, so this
// hook — registered before any hook in the test file — runs last.
import { afterAll } from "vitest";
import { removeTestTmp, testTmpDir } from "./src/lib/test-tmp.js";

// REQ-142: isolate the shipped-default baseline record per test file.
process.env["INFOBROKER_STATE_DIR"] = testTmpDir("ib-state-");

afterAll(() => {
  removeTestTmp();
});
