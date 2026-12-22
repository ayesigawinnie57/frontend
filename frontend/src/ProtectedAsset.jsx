import { useEffect, useState } from "react";
import { apiFetch } from "./api.js";

export default function ProtectedAsset({ src, as: Element = "img", ...props }) {
  const [objectUrl, setObjectUrl] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let createdUrl = "";
    setObjectUrl("");
    setError("");

    apiFetch(src)
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load this attachment.");
        return response.blob();
      })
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
  }, [src]);

  if (error) return <span role="alert">{error}</span>;
  return objectUrl ? <Element src={objectUrl} {...props} /> : null;
}
