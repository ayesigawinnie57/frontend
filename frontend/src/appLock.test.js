import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { hasAppPin, setAppPin, verifyAppPin } from "./appLock.js";

const originalLocalStorage = globalThis.localStorage;
const storage = new Map();

function useFakeLocalStorage() {
  globalThis.localStorage = {
    getItem(key) {
      return storage.get(key) || null;
    },
    setItem(key, value) {
      storage.set(key, String(value));
    },
    removeItem(key) {
      storage.delete(key);
    },
  };
}

afterEach(() => {
  globalThis.localStorage = originalLocalStorage;
  storage.clear();
});

test("stores a per-account PIN verifier and verifies without storing the PIN", async () => {
  useFakeLocalStorage();

  await setAppPin(12, "246810");

  assert.equal(hasAppPin(12), true);
  assert.equal(await verifyAppPin(12, "246810"), true);
  assert.equal(await verifyAppPin(12, "135790"), false);
  assert.equal(hasAppPin(13), false);
  assert.equal([...storage.values()][0].includes("246810"), false);
});

test("requires the current PIN to change an existing PIN", async () => {
  useFakeLocalStorage();
  await setAppPin(12, "246810");

  await assert.rejects(setAppPin(12, "123456", "000000"), /current app PIN is incorrect/i);
  await setAppPin(12, "123456", "246810");
  assert.equal(await verifyAppPin(12, "123456"), true);
});

test("rejects PINs that are not exactly six digits", async () => {
  useFakeLocalStorage();

  await assert.rejects(setAppPin(12, "1234"), /six-digit PIN/i);
});
