import test from "node:test";
import assert from "node:assert/strict";
import type { Host } from "./models";
import { saveHostEditorDraft } from "./hostEditorMerge";

const baseline: Host = {
  id: "host", label: "Old label", hostname: "old.example.invalid", port: 22,
  username: "old-user", protocol: "ssh", tags: [], os: "linux", identityId: "old-id",
};

test("saving a label preserves concurrent host endpoint and identity updates", () => {
  const latest = { ...baseline, hostname: "new.example.invalid", port: 2222, username: "new-user", identityId: "new-id" };
  const result = saveHostEditorDraft([latest], baseline, { ...baseline, label: "Renamed" });
  assert.equal(result.status, "saved");
  assert.deepEqual(result.hosts, [{ ...latest, label: "Renamed" }]);
});

test("concurrent changes to the same field are rejected without mutation", () => {
  const latest = { ...baseline, notes: "remote note" };
  const state = [latest];
  const result = saveHostEditorDraft(state, baseline, { ...baseline, notes: "editor note" });
  assert.deepEqual(result, { status: "conflict", hosts: state, conflicts: ["notes"] });
  assert.equal(result.hosts, state);
});

test("atomic connection bundle cannot mix changed host address with concurrently changed credentials", () => {
  const state = [{ ...baseline, identityId: "new-id" }];
  const result = saveHostEditorDraft(state, baseline, { ...baseline, hostname: "another.example.invalid" });
  assert.deepEqual(result, { status: "conflict", hosts: state, conflicts: ["connection"] });
});

test("same edit by both writers is not a conflict, and intentional clears survive", () => {
  const opened = { ...baseline, notes: "old note" };
  const changed = { ...baseline, label: "Renamed" };
  const result = saveHostEditorDraft([{ ...opened, label: "Renamed" }], opened, changed);
  assert.equal(result.status, "saved");
  assert.deepEqual(result.hosts, [changed]);
});

test("an old edit cannot resurrect a deleted host, and a new draft cannot replace an existing id", () => {
  const deleted = saveHostEditorDraft([], baseline, { ...baseline, label: "Stale" });
  assert.equal(deleted.status, "deleted");
  assert.deepEqual(deleted.hosts, []);
  const collision = saveHostEditorDraft([baseline], null, { ...baseline, label: "Collision" });
  assert.equal(collision.status, "conflict");
  assert.deepEqual(collision.hosts, [baseline]);
  const newHost = { ...baseline, id: "new-host" };
  assert.deepEqual(saveHostEditorDraft([baseline], null, newHost), { status: "saved", hosts: [baseline, newHost] });
});
