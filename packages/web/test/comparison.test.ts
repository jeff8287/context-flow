import assert from "node:assert/strict";
import test from "node:test";
import { dockSlot } from "../src/comparison-bridge.ts";

const keyEvent = (overrides: Partial<KeyboardEvent>) => ({
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  key: "",
  code: "",
  ...overrides,
} as KeyboardEvent);

test("dockSlot maps Alt/Option+1..6 using physical Digit codes even when macOS Option produces symbols", () => {
  assert.equal(dockSlot(keyEvent({ altKey: true, code: "Digit1", key: "¡" })), 0);
  assert.equal(dockSlot(keyEvent({ altKey: true, code: "Digit6", key: "§" })), 5);
  assert.equal(dockSlot(keyEvent({ altKey: true, code: "", key: "3" })), 2);
  assert.equal(dockSlot(keyEvent({ altKey: true, code: "Digit7", key: "7" })), undefined);
  assert.equal(dockSlot(keyEvent({ altKey: false, code: "Digit1", key: "1" })), undefined);
  assert.equal(dockSlot(keyEvent({ altKey: true, shiftKey: true, code: "Digit1", key: "!" })), undefined);
  assert.equal(dockSlot(keyEvent({ altKey: true, ctrlKey: true, code: "Digit2", key: "2" })), undefined);
  assert.equal(dockSlot(keyEvent({ altKey: true, metaKey: true, code: "Digit2", key: "2" })), undefined);
});
