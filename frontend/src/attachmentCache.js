import { apiFetch, apiUrl } from "./api.js";

function cacheName(userId, conversationId) {
  return `crushchat:attachments:${userId}:${conversationId}`;
}

function cacheUrl(url) {
  const parsed = new URL(apiUrl(url), window.location.href);
  parsed.hash = "";
  return parsed.href;
}

function messageAttachments(message) {
  if (message.is_deleted_for_everyone || message.view_once) return [];
  if (message.attachments?.length) return message.attachments;
  return message.attachment
    ? [{ url: message.attachment }]
    : [];
}

export async function getCachedAttachment(userId, conversationId, url) {
  if (!("caches" in window)) return null;
  const cache = await caches.open(cacheName(userId, conversationId));
  return cache.match(cacheUrl(url));
}

export async function cacheAttachment(userId, conversationId, url) {
  if (!("caches" in window)) return apiFetch(url);
  const cache = await caches.open(cacheName(userId, conversationId));
  const key = cacheUrl(url);
  const existing = await cache.match(key);
  if (existing) return existing;

  const response = await apiFetch(url);
  if (!response.ok) throw new Error("Could not save an attachment locally.");
  await cache.put(key, response.clone());
  return response;
}

export async function synchronizeAttachmentCache(userId, conversationId, messages) {
  if (!("caches" in window)) return;
  const cache = await caches.open(cacheName(userId, conversationId));
  const expectedUrls = new Set(
    messages
      .flatMap(messageAttachments)
      .filter((attachment) => attachment.url)
      .map((attachment) => cacheUrl(attachment.url)),
  );
  const cachedRequests = await cache.keys();

  await Promise.all(
    cachedRequests
      .filter((request) => !expectedUrls.has(request.url))
      .map((request) => cache.delete(request)),
  );

  await Promise.all(
    [...expectedUrls].map((url) => cacheAttachment(userId, conversationId, url)),
  );
}

export async function clearUserAttachmentCaches(userId) {
  if (!("caches" in window) || !userId) return;
  const prefix = `crushchat:attachments:${userId}:`;
  const names = await caches.keys();
  await Promise.all(names.filter((name) => name.startsWith(prefix)).map((name) => caches.delete(name)));
}
