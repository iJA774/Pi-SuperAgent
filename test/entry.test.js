import assert from "node:assert/strict";
import { test } from "node:test";

test("the package entry can be imported", async () => {
  await assert.doesNotReject(() => import("pi-superagent"));
});
