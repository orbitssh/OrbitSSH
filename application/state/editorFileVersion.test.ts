import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { assertBoundEditorPane, fingerprintEditorBytes, fingerprintSavedEditorText } from "./editorFileVersion.ts";

const sameHostNewEndpoint = {
  id: "pane", connection: { id: "conn-B", hostId: "saved-host", hostname: "new.example.invalid" },
};
const hash = "a".repeat(64);

test("same saved host id and pane cannot rebind an older editor connection", () => {
  assert.throws(() => assertBoundEditorPane(sameHostNewEndpoint, "conn-A", "saved-host", "pane", hash), /reopen/);
  assert.throws(() => assertBoundEditorPane(undefined, "conn-A", "saved-host", "pane", hash), /reopen/);
});

test("the original connection and version are required to save", () => {
  assert.doesNotThrow(() => assertBoundEditorPane(sameHostNewEndpoint, "conn-B", "saved-host", "pane", hash));
  assert.throws(() => assertBoundEditorPane(sameHostNewEndpoint, "conn-B", "another-host", "pane", hash), /changed/);
  assert.throws(() => assertBoundEditorPane(sameHostNewEndpoint, "conn-B", "saved-host", "different-pane", hash), /changed/);
  assert.throws(() => assertBoundEditorPane(sameHostNewEndpoint, "conn-B", "saved-host", "pane"), /version/);
});

test("version hashes exact opening bytes and normalized remote-save bytes", async () => {
  const value = new TextEncoder().encode("a\r\nb");
  const raw = createHash("sha256").update(value).digest("hex");
  assert.equal(await fingerprintEditorBytes(value.buffer), raw);
  assert.equal(await fingerprintSavedEditorText("a\r\nb", true), raw);
  assert.equal(await fingerprintSavedEditorText("a\r\nb", false), createHash("sha256").update("a\nb").digest("hex"));
});
