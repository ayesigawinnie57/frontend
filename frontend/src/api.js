const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
const ACCESS_TOKEN_KEY = "crushchat:access";
const REFRESH_TOKEN_KEY = "crushchat:refresh";
let refreshRequest;

export function apiUrl(path) {
  if (/^[a-z][a-z\d+.-]*:/i.test(path)) return path;
  return `${API_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

export function clearTokens() {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}

export function getAccessToken() {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

function saveTokens(data) {
  localStorage.setItem(ACCESS_TOKEN_KEY, data.access);
  if (data.refresh) localStorage.setItem(REFRESH_TOKEN_KEY, data.refresh);
}

export async function refreshAccessToken() {
  if (!refreshRequest) {
    refreshRequest = (async () => {
      const refresh = localStorage.getItem(REFRESH_TOKEN_KEY);
      if (!refresh) return null;

      try {
        const response = await fetch(apiUrl("/api/auth/refresh/"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refresh }),
          credentials: "omit",
        });
        if (!response.ok) {
          clearTokens();
          return null;
        }
        const tokens = await response.json();
        saveTokens(tokens);
        return tokens.access;
      } catch {
        clearTokens();
        return null;
      } finally {
        refreshRequest = undefined;
      }
    })();
  }
  return refreshRequest;
}

async function fetchWithToken(path, options, token) {
  const headers = new Headers(options.headers || {});
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(apiUrl(path), {
    ...options,
    headers,
    credentials: "omit",
  });
}

export async function apiFetch(path, options = {}) {
  const token = localStorage.getItem(ACCESS_TOKEN_KEY);
  const response = await fetchWithToken(path, options, token);
  if (response.status !== 401 || !token || path === "/api/auth/refresh/") {
    return response;
  }

  const refreshedToken = await refreshAccessToken();
  if (!refreshedToken) return response;
  const retriedResponse = await fetchWithToken(path, options, refreshedToken);
  if (retriedResponse.status === 401) clearTokens();
  return retriedResponse;
}

export async function authenticate(path, data) {
  const response = await fetchWithToken(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.error || "Could not authenticate. Please try again.");
  }
  saveTokens(result);
  return result;
}

export async function logoutApi() {
  const refresh = localStorage.getItem(REFRESH_TOKEN_KEY);
  if (!refresh) {
    clearTokens();
    return;
  }
  try {
    const access = localStorage.getItem(ACCESS_TOKEN_KEY);
    const headers = new Headers({ "Content-Type": "application/json" });
    if (access) headers.set("Authorization", `Bearer ${access}`);
    const response = await fetch(apiUrl("/api/auth/logout/"), {
      method: "POST",
      headers,
      body: JSON.stringify({ refresh }),
      credentials: "omit",
    });
    if (!response.ok) throw new Error("Could not revoke the refresh token.");
  } finally {
    clearTokens();
  }
}
