import { useEffect, useState } from "react";
import { apiFetch } from "./api.js";
import { cacheAttachment, getCachedAttachment } from "./attachmentCache.js";

export default function ProtectedAsset({
  src,
  userId,
  conversationId,
  as: Element = "img",
  ...props
}) {
  const [objectUrl, setObjectUrl] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let createdUrl = "";
    setObjectUrl("");
    setError("");

    const load = async () => {
      const cached = userId && conversationId
        ? await getCachedAttachment(userId, conversationId, src)
        : null;
      const response = cached || (
        userId && conversationId
          ? await cacheAttachment(userId, conversationId, src)
          : await apiFetch(src)
      );
      if (!response.ok) throw new Error("Could not load this attachment.");
      const blob = await response.blob();
      return blob;
    };

    load()
      .then((blob) => {
        createdUrl = URL.createObjectURL(blob);
        if (cancelled) URL.revokeObjectURL(createdUrl);
        else setObjectUrl(createdUrl);
      })
      .catch((loadError) => {
        if (!cancelled) setError(loadError.message);
      });

    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [src, userId, conversationId]);

  if (error) return <span role="alert">{error}</span>;
  return objectUrl ? <Element src={objectUrl} {...props} /> : null;
}
