import { apiUrl, getAccessToken, refreshAccessToken } from "../api.js";

const INITIAL_RECONNECT_DELAY = 500;
const MAX_RECONNECT_DELAY = 30_000;

function websocketUrl() {
  const url = new URL(apiUrl("/ws/chat/"), window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

export class ChatSocket {
  constructor({ onMessage, onError, onOpen, getLastSyncedAt }) {
    this.onMessage = onMessage;
    this.onError = onError;
    this.onOpen = onOpen;
    this.getLastSyncedAt = getLastSyncedAt;
    this.socket = null;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.stopped = true;
    this.refreshingToken = false;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    window.addEventListener("online", this.handleOnline);
    window.addEventListener("offline", this.handleOffline);
    if (navigator.onLine) this.connect();
  }

  stop() {
    this.stopped = true;
    window.removeEventListener("online", this.handleOnline);
    window.removeEventListener("offline", this.handleOffline);
    window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      socket.close(1000, "Chat closed");
    }
  }

  handleOnline = () => {
    if (!this.stopped && !this.socket) this.connect();
  };

  handleOffline = () => {
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      socket.close();
    }
  };

  connect() {
    if (this.stopped || !navigator.onLine || this.socket || this.refreshingToken) return;
    const token = getAccessToken();
    if (!token) {
      this.scheduleReconnect();
      return;
    }

    const socket = new WebSocket(websocketUrl(), ["crushchat", `bearer.${token}`]);
    this.socket = socket;
    socket.onopen = async () => {
      if (this.socket !== socket || this.stopped) return;
      this.reconnectAttempt = 0;
      this.onOpen?.();
      try {
        const lastSyncedAt = await this.getLastSyncedAt?.();
        if (this.socket === socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "sync", last_synced_at: lastSyncedAt || null }));
        }
      } catch (error) {
        this.onError?.(error);
      }
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      try {
        this.onMessage?.(JSON.parse(event.data));
      } catch (error) {
        this.onError?.(error);
      }
    };
    socket.onclose = (event) => {
      if (this.socket === socket) this.socket = null;
      if (this.stopped || !navigator.onLine) return;
      if (event.code === 4401) {
        this.refreshAndReconnect();
        return;
      }
      this.scheduleReconnect();
    };
  }

  async refreshAndReconnect() {
    if (this.refreshingToken || this.stopped) return;
    this.refreshingToken = true;
    let token;
    try {
      token = await refreshAccessToken();
    } finally {
      this.refreshingToken = false;
    }
    if (this.stopped) return;
    if (token) {
      this.reconnectAttempt = 0;
      this.connect();
    } else {
      this.onError?.(new Error("Your session expired. Please sign in again."));
    }
  }

  scheduleReconnect() {
    if (this.stopped || this.reconnectTimer || !navigator.onLine) return;
    const delay = Math.min(
      INITIAL_RECONNECT_DELAY * (2 ** this.reconnectAttempt),
      MAX_RECONNECT_DELAY,
    );
    const jitteredDelay = delay * (0.8 + Math.random() * 0.4);
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, jitteredDelay);
  }
}
