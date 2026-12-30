import { openDB } from "idb";

const DATABASE_NAME = "crushchat-local";
const DATABASE_VERSION = 1;

const databasePromise = openDB(DATABASE_NAME, DATABASE_VERSION, {
  upgrade(database) {
    const users = database.createObjectStore("users", { keyPath: "key" });
    users.createIndex("byUser", "userId");

    const conversations = database.createObjectStore("conversations", { keyPath: "key" });
    conversations.createIndex("byUser", "userId");

    const messages = database.createObjectStore("messages", { keyPath: "key" });
    messages.createIndex("byUserConversationTimestamp", ["userId", "conversationId", "timestamp"]);
    messages.createIndex("byUserTimestamp", ["userId", "timestamp"]);
    messages.createIndex("byUserStatus", ["userId", "status"]);
    messages.createIndex("byUserConversationClientId", ["userId", "conversationId", "client_id"]);

    const outbox = database.createObjectStore("outbox", { keyPath: "clientId" });
    outbox.createIndex("byUser", "userId");
    outbox.createIndex("byUserConversationCreatedAt", ["userId", "conversationId", "createdAt"]);

    database.createObjectStore("meta", { keyPath: "key" });
  },
});

function scopedKey(userId, id) {
  return `${userId}:${id}`;
}

function timestampOf(message) {
  return message.created_at || new Date().toISOString();
}

function statusOf(message) {
  if (message.send_status === "sending") return "sending";
  if (message.send_status === "failed") return "failed";
  if (message.mine && message.delivery_total > 0 && message.seen_by >= message.delivery_total) {
    return "read";
  }
  if (message.mine && message.delivery_total > 0 && message.delivered_to >= message.delivery_total) {
    return "delivered";
  }
  return message.mine ? "sent" : "received";
}

function localMessageKey(userId, conversationId, message) {
  return scopedKey(userId, `${conversationId}:${message.client_id || message.id}`);
}

function toLocalMessage(userId, conversationId, message) {
  const attachments = message.attachments?.map((attachment) => {
    const { local_file: _localFile, ...cachedAttachment } = attachment;
    return {
      ...cachedAttachment,
      url: attachment.local_url ? "" : attachment.url,
      local_url: "",
    };
  });
  return {
    key: localMessageKey(userId, conversationId, message),
    userId: String(userId),
    conversationId: String(conversationId),
    timestamp: timestampOf(message),
    status: statusOf(message),
    client_id: message.client_id || "",
    data: {
      ...message,
      attachments,
      attachment: message.client_id ? null : message.attachment,
    },
  };
}

export async function saveAppSnapshot(userId, currentUser, conversations, people) {
  const database = await databasePromise;
  const transaction = database.transaction(["users", "conversations", "meta"], "readwrite");
  const users = transaction.objectStore("users");
  const conversationStore = transaction.objectStore("conversations");

  const userRecords = [currentUser, ...people].map((user) => ({
    ...user,
    key: scopedKey(userId, user.id),
    userId: String(userId),
  }));
  const conversationRecords = conversations.map((conversation) => ({
    ...conversation,
    key: scopedKey(userId, conversation.id),
    userId: String(userId),
  }));

  const oldUserKeys = await users.index("byUser").getAllKeys(String(userId));
  const oldConversationKeys = await conversationStore.index("byUser").getAllKeys(String(userId));
  await Promise.all([
    ...oldUserKeys.map((key) => users.delete(key)),
    ...oldConversationKeys.map((key) => conversationStore.delete(key)),
    ...userRecords.map((record) => users.put(record)),
    ...conversationRecords.map((record) => conversationStore.put(record)),
    transaction.objectStore("meta").put({
      key: "lastUserId",
      value: String(userId),
    }),
  ]);
  await transaction.done;
}

export async function loadCachedAppSnapshot(userId) {
  const database = await databasePromise;
  const [users, conversations, lastActiveConversation] = await Promise.all([
    database.getAllFromIndex("users", "byUser", String(userId)),
    database.getAllFromIndex("conversations", "byUser", String(userId)),
    database.get("meta", `lastActiveConversation:${userId}`),
  ]);
  return {
    currentUser: users.find((user) => String(user.id) === String(userId)) || null,
    people: users
      .filter((user) => String(user.id) !== String(userId))
      .sort((first, second) => first.username.localeCompare(second.username)),
    conversations: conversations.sort(
      (first, second) => new Date(second.updated_at) - new Date(first.updated_at),
    ),
    lastActiveConversationId: lastActiveConversation?.value || null,
  };
}

export async function loadCachedUser() {
  const database = await databasePromise;
  const lastUser = await database.get("meta", "lastUserId");
  if (!lastUser) return null;
  return (await loadCachedAppSnapshot(lastUser.value)).currentUser;
}

export async function replaceCachedMessages(
  userId,
  conversationId,
  messages,
  syncVersion,
  historyVersion,
) {
  const database = await databasePromise;
  const userKey = String(userId);
  const conversationKey = String(conversationId);
  const transaction = database.transaction(["messages", "outbox", "meta"], "readwrite");
  const messageStore = transaction.objectStore("messages");
  const messageIndex = messageStore.index("byUserConversationTimestamp");
  const currentRecords = await messageIndex.getAll(
    IDBKeyRange.bound([userKey, conversationKey, ""], [userKey, conversationKey, "\uffff"]),
  );
  const pending = await transaction
    .objectStore("outbox")
    .index("byUserConversationCreatedAt")
    .getAll(
      IDBKeyRange.bound([userKey, conversationKey, ""], [userKey, conversationKey, "\uffff"]),
    );
  const pendingClientIds = new Set(pending.map((item) => item.clientId));
  const nextRecords = messages.map((message) => toLocalMessage(userId, conversationId, message));
  const nextKeys = new Set(nextRecords.map((record) => record.key));

  await Promise.all([
    ...currentRecords
      .filter((record) => !nextKeys.has(record.key) && !pendingClientIds.has(record.client_id))
      .map((record) => messageStore.delete(record.key)),
    ...nextRecords.map((record) => messageStore.put(record)),
    transaction.objectStore("meta").put({
      key: `messageSyncVersion:${userKey}:${conversationKey}`,
      value: { syncVersion, historyVersion },
    }),
  ]);
  await transaction.done;
}

export async function mergeCachedMessages(
  userId,
  conversationId,
  messages,
  syncVersion,
  historyVersion,
) {
  const database = await databasePromise;
  const userKey = String(userId);
  const conversationKey = String(conversationId);
  const transaction = database.transaction(["messages", "meta"], "readwrite");
  const messageStore = transaction.objectStore("messages");
  await Promise.all([
    ...messages.map((message) => messageStore.put(
      toLocalMessage(userId, conversationId, message),
    )),
    transaction.objectStore("meta").put({
      key: `messageSyncVersion:${userKey}:${conversationKey}`,
      value: { syncVersion, historyVersion },
    }),
  ]);
  await transaction.done;
}

export async function loadCachedMessageSyncState(userId, conversationId) {
  const database = await databasePromise;
  const record = await database.get(
    "meta",
    `messageSyncVersion:${userId}:${conversationId}`,
  );
  return record?.value ?? null;
}

export async function saveLocalMessage(userId, conversationId, message) {
  const database = await databasePromise;
  await database.put(
    "messages",
    toLocalMessage(userId, conversationId, message),
  );
}

export async function deleteLocalMessage(userId, conversationId, messageId) {
  const database = await databasePromise;
  const index = database
    .transaction("messages")
    .store.index("byUserConversationTimestamp");
  const records = await index.getAll(
    IDBKeyRange.bound(
      [String(userId), String(conversationId), ""],
      [String(userId), String(conversationId), "\uffff"],
    ),
  );
  const record = records.find((item) => String(item.data.id) === String(messageId));
  if (record) await database.delete("messages", record.key);
}

export async function loadCachedMessages(userId, conversationId) {
  const database = await databasePromise;
  const records = await database
    .transaction("messages")
    .store.index("byUserConversationTimestamp")
    .getAll(
      IDBKeyRange.bound(
        [String(userId), String(conversationId), ""],
        [String(userId), String(conversationId), "\uffff"],
      ),
    );
  return records.map((record) => record.data);
}

export async function saveOutgoingMessage(outboxRecord) {
  const database = await databasePromise;
  const transaction = database.transaction(["messages", "outbox"], "readwrite");
  await Promise.all([
    transaction.objectStore("outbox").put(outboxRecord),
    transaction
      .objectStore("messages")
      .put(toLocalMessage(
        outboxRecord.userId,
        outboxRecord.conversationId,
        outboxRecord.optimisticMessage,
      )),
  ]);
  await transaction.done;
}

export async function loadOutgoingMessages(userId) {
  const database = await databasePromise;
  return database.getAllFromIndex("outbox", "byUser", String(userId));
}

export async function removeOutgoingMessage(clientId) {
  const database = await databasePromise;
  await database.delete("outbox", clientId);
}

export async function saveLastActiveConversation(userId, conversationId) {
  const database = await databasePromise;
  await database.put("meta", {
    key: `lastActiveConversation:${userId}`,
    value: String(conversationId),
  });
}

export async function latestLocalMessageTimestamp(userId) {
  const database = await databasePromise;
  const transaction = database.transaction("messages");
  const cursor = await transaction.store
    .index("byUserTimestamp")
    .openCursor(IDBKeyRange.bound([String(userId), ""], [String(userId), "\uffff"]), "prev");
  return cursor?.value.timestamp || null;
}

export async function latestLocalMessageCursor(userId, conversationId) {
  const database = await databasePromise;
  const transaction = database.transaction("messages");
  const cursor = await transaction.store
    .index("byUserConversationTimestamp")
    .openCursor(
      IDBKeyRange.bound(
        [String(userId), String(conversationId), ""],
        [String(userId), String(conversationId), "\uffff"],
      ),
      "prev",
    );
  let current = cursor;
  while (current) {
    const id = Number(current.value.data.id);
    if (Number.isSafeInteger(id) && id > 0) {
      return { timestamp: current.value.timestamp, id };
    }
    current = await current.continue();
  }
  return null;
}

export async function clearLocalUserData(userId) {
  if (!userId) return;
  const database = await databasePromise;
  const transaction = database.transaction(
    ["users", "conversations", "messages", "outbox", "meta"],
    "readwrite",
  );
  const userKey = String(userId);
  for (const storeName of ["users", "conversations", "messages", "outbox"]) {
    const store = transaction.objectStore(storeName);
    const indexName = storeName === "messages" ? "byUserTimestamp" : "byUser";
    const keys = await store.index(indexName).getAllKeys(userKey);
    await Promise.all(keys.map((key) => store.delete(key)));
  }
  const meta = transaction.objectStore("meta");
  const lastUser = await meta.get("lastUserId");
  if (lastUser?.value === userKey) await meta.delete("lastUserId");
  await meta.delete(`lastActiveConversation:${userKey}`);
  const metaKeys = await meta.getAllKeys();
  await Promise.all(
    metaKeys
      .filter((key) => String(key).startsWith(`messageSyncVersion:${userKey}:`))
      .map((key) => meta.delete(key)),
  );
  await transaction.done;
}
