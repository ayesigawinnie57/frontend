import assert from "node:assert/strict";
import { File } from "node:buffer";
import { test } from "node:test";
import "fake-indexeddb/auto";

const {
  clearLocalUserData,
  latestLocalMessageCursor,
  latestLocalMessageTimestamp,
  loadCachedAppSnapshot,
  loadCachedMessageSyncState,
  loadCachedMessages,
  loadOutgoingMessages,
  mergeCachedMessages,
  removeOutgoingMessage,
  replaceCachedMessages,
  saveAppSnapshot,
  saveOutgoingMessage,
} = await import("./chatDatabase.js");

test("caches app records by account and removes only the signed-out account", async () => {
  const firstUser = `local-${Date.now()}`;
  const secondUser = `${firstUser}-other`;
  const person = (id, username) => ({ id, username, name: username });

  await saveAppSnapshot(
    firstUser,
    person(firstUser, "first"),
    [{ id: 10, updated_at: "2026-12-30T10:00:00Z" }],
    [person(2, "friend")],
  );
  await saveAppSnapshot(
    secondUser,
    person(secondUser, "second"),
    [{ id: 20, updated_at: "2026-12-30T11:00:00Z" }],
    [],
  );

  const cached = await loadCachedAppSnapshot(firstUser);
  assert.equal(cached.currentUser.username, "first");
  assert.equal(cached.people[0].username, "friend");
  assert.equal(cached.conversations[0].id, 10);

  await clearLocalUserData(firstUser);
  assert.equal((await loadCachedAppSnapshot(firstUser)).currentUser, null);
  assert.equal((await loadCachedAppSnapshot(secondUser)).currentUser.username, "second");
});

test("keeps queued attachments durable and reconciles the optimistic message in place", async () => {
  const userId = `outbox-${Date.now()}`;
  const conversationId = "42";
  const clientId = `temp-${userId}`;
  const file = new File(["image-bytes"], "photo.png", { type: "image/png" });
  const createdAt = "2026-12-30T12:00:00.000Z";
  const optimisticMessage = {
    id: `local-${clientId}`,
    client_id: clientId,
    created_at: createdAt,
    mine: true,
    send_status: "sending",
    text: "",
    attachments: [{
      id: clientId,
      url: "blob:temporary",
      local_url: "blob:temporary",
      local_file: file,
      name: "CrushChat image",
      content_type: "image/png",
    }],
  };

  await saveOutgoingMessage({
    clientId,
    userId,
    conversationId,
    createdAt,
    text: "",
    files: [file],
    optimisticMessage,
  });

  const [cachedOptimistic] = await loadCachedMessages(userId, conversationId);
  assert.equal(cachedOptimistic.send_status, "sending");
  assert.equal(cachedOptimistic.attachments[0].url, "");
  assert.equal(cachedOptimistic.attachments[0].local_file, undefined);
  assert.equal((await latestLocalMessageTimestamp(userId)), createdAt);
  const [queued] = await loadOutgoingMessages(userId);
  assert.equal(await queued.files[0].text(), "image-bytes");

  const sentMessage = {
    ...optimisticMessage,
    id: 123,
    send_status: undefined,
    attachments: [{ id: 7, url: "/api/media/7/", name: "photo.png", content_type: "image/png" }],
  };
  await replaceCachedMessages(userId, conversationId, [sentMessage], 4, 2);
  const [reconciled] = await loadCachedMessages(userId, conversationId);
  assert.equal(reconciled.id, 123);
  assert.equal((await loadCachedMessages(userId, conversationId)).length, 1);
  assert.deepEqual(await latestLocalMessageCursor(userId, conversationId), {
    timestamp: createdAt,
    id: 123,
  });
  assert.deepEqual(await loadCachedMessageSyncState(userId, conversationId), {
    syncVersion: 4,
    historyVersion: 2,
  });

  await mergeCachedMessages(userId, conversationId, [{
    ...sentMessage,
    id: 124,
    client_id: null,
    created_at: "2026-12-30T12:01:00.000Z",
  }], 5, 2);
  assert.deepEqual(
    (await loadCachedMessages(userId, conversationId)).map((message) => message.id),
    [123, 124],
  );

  await removeOutgoingMessage(clientId);
  await replaceCachedMessages(userId, conversationId, []);
  assert.deepEqual(await loadCachedMessages(userId, conversationId), []);
});
