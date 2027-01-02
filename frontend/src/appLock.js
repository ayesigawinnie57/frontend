const PIN_KEY_PREFIX = "crushchat:app-pin:";
const PIN_ITERATIONS = 250_000;

function pinStorageKey(userId) {
  if (userId === null || userId === undefined || userId === "") {
    throw new Error("Could not identify this account for its app PIN.");
  }
  return `${PIN_KEY_PREFIX}${userId}`;
}

function readPinRecord(userId) {
  const stored = localStorage.getItem(pinStorageKey(userId));
  if (!stored) return null;

  let record;
  try {
    record = JSON.parse(stored);
  } catch {
    throw new Error("The saved app PIN is damaged. Set a new PIN after signing in again.");
  }
  if (
    typeof record.salt !== "string"
    || !/^[0-9a-f]{32}$/i.test(record.salt)
    || typeof record.hash !== "string"
    || !/^[0-9a-f]{64}$/i.test(record.hash)
    || !Number.isInteger(record.iterations)
    || record.iterations < 1
  ) {
    throw new Error("The saved app PIN is invalid. Set a new PIN after signing in again.");
  }
  return record;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  return Uint8Array.from(hex.match(/.{2}/g), (pair) => Number.parseInt(pair, 16));
}

async function derivePinHash(pin, salt, iterations) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Secure app PIN storage is not available in this browser.");
  }
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    256,
  );
  return new Uint8Array(derived);
}

export function hasAppPin(userId) {
  return readPinRecord(userId) !== null;
}

export function clearAppPin(userId) {
  localStorage.removeItem(pinStorageKey(userId));
}

export async function setAppPin(userId, pin, currentPin = "") {
  if (!/^\d{6}$/.test(pin)) {
    throw new Error("Choose a six-digit PIN.");
  }

  const existing = readPinRecord(userId);
  if (existing && !(await verifyAppPin(userId, currentPin))) {
    throw new Error("The current app PIN is incorrect.");
  }

  if (!globalThis.crypto?.getRandomValues) {
    throw new Error("Secure app PIN storage is not available in this browser.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePinHash(pin, salt, PIN_ITERATIONS);
  localStorage.setItem(pinStorageKey(userId), JSON.stringify({
    salt: bytesToHex(salt),
    hash: bytesToHex(hash),
    iterations: PIN_ITERATIONS,
  }));
}

export async function verifyAppPin(userId, pin) {
  if (!/^\d{6}$/.test(pin)) return false;
  const record = readPinRecord(userId);
  if (!record) return false;

  const expected = hexToBytes(record.hash);
  const actual = await derivePinHash(pin, hexToBytes(record.salt), record.iterations);
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected[index] ^ actual[index];
  }
  return difference === 0;
}
