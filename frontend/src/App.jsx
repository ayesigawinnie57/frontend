import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  CheckCheck,
  Download,
  Eye,
  EyeOff,
  File,
  Heart,
  Image,
  LockKeyhole,
  LogOut,
  MessageSquare,
  Mic,
  MoreHorizontal,
  Paperclip,
  Plus,
  Reply,
  Rss,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Smile,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  UsersRound,
  Video,
  X,
} from "lucide-react";
import LockedMessagesPage from "./LockedMessagesPage.jsx";
import ProfilePage from "./ProfilePage.jsx";
import PostsPage from "./PostsPage.jsx";
import SettingsPage from "./SettingsPage.jsx";
import ProtectedAsset from "./ProtectedAsset.jsx";
import { apiFetch, apiUrl, authenticate, clearTokens, getAccessToken, logoutApi } from "./api.js";
import {
  cacheAttachment,
  clearUserAttachmentCaches,
  getCachedAttachment,
  synchronizeAttachmentCache,
} from "./attachmentCache.js";
import {
  clearLocalUserData,
  deleteLocalMessage,
  latestLocalMessageCursor,
  latestLocalMessageTimestamp,
  loadCachedAppSnapshot,
  loadCachedMessageSyncState,
  loadCachedMessages,
  loadCachedUser,
  loadOutgoingMessages,
  mergeCachedMessages,
  removeOutgoingMessage,
  replaceCachedMessages,
  saveAppSnapshot,
  saveLastActiveConversation,
  saveLocalMessage,
  saveOutgoingMessage,
} from "./storage/chatDatabase.js";
import { ChatSocket } from "./realtime/chatSocket.js";
import { clearAppPin, hasAppPin, setAppPin, verifyAppPin } from "./appLock.js";

const EmojiPicker = lazy(() => import("emoji-picker-react"));
const REACTIONS = ["❤️", "👍", "😂", "😮", "✨"];
const VIEW_ONCE_MEDIA_TYPES = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/ogg",
  "video/webm",
]);
const INLINE_DOCUMENT_TYPES = new Set(["application/pdf", "text/plain"]);
const DOCX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAX_CHAT_IMAGE_DIMENSION = 1200;
const MAX_CHAT_IMAGE_SIZE = 1024 * 1024;
const MAX_ATTACHMENTS_PER_MESSAGE = 10;
const MAX_ATTACHMENT_TOTAL_SIZE = 25 * 1024 * 1024;

function isDocxAttachment(message) {
  return message.attachment_content_type === DOCX_CONTENT_TYPE
    || message.attachment_name?.toLowerCase().endsWith(".docx");
}

function isPdfAttachment(message) {
  return message.attachment_content_type === "application/pdf"
    || message.attachment_name?.toLowerCase().endsWith(".pdf");
}

function initials(text = "") {
  return text.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "?";
}

async function optimizeChatImage(file) {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  if (typeof createImageBitmap !== "function") {
    throw new Error("Image resizing is not supported in this browser.");
  }

  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_CHAT_IMAGE_DIMENSION / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= MAX_CHAT_IMAGE_SIZE) return file;

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare this image for sending.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error("Could not compress this image for sending."));
      }, "image/webp", 0.82);
    });
    if (scale === 1 && blob.size >= file.size) return file;

    const extension = blob.type === "image/webp" ? "webp" : "png";
    return new globalThis.File([blob], `${file.name.replace(/\.[^.]+$/, "")}.${extension}`, {
      type: blob.type,
      lastModified: file.lastModified,
    });
  } finally {
    bitmap.close();
  }
}

async function createImageThumbnail(file) {
  if (!file.type.startsWith("image/") || typeof createImageBitmap !== "function") return "";
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 48 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return "";
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.28);
  } finally {
    bitmap.close();
  }
}

function shortTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function ChatImageAsset({ src, preview, local, userId, conversationId, alt }) {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => setLoaded(false), [src]);
  const imageProps = {
    className: "message-image-full",
    alt,
    loading: "lazy",
    decoding: "async",
    onLoad: () => setLoaded(true),
  };

  return (
    <span className={`message-image-frame ${loaded ? "loaded" : ""}`}>
      {preview && <img className="message-image-thumbnail" src={preview} alt="" aria-hidden="true" />}
      {local
        ? <img src={src} {...imageProps} />
        : <ProtectedAsset
          as="img"
          src={src}
          userId={userId}
          conversationId={conversationId}
          {...imageProps}
        />}
    </span>
  );
}

function MessageAttachmentView({
  attachment,
  voiceNote,
  userId,
  conversationId,
  onImagePreview,
  onDocumentPreview,
  onDownload,
}) {
  const {
    url,
    local_url: localUrl,
    local_file: localFile,
    name,
    content_type: contentType,
    preview,
  } = attachment;
  const label = name || "Attachment";
  const fileDetails = {
    attachment_content_type: contentType,
    attachment_name: name,
  };

  if (localUrl && voiceNote) {
    return <audio className="message-attachment audio" src={localUrl} controls />;
  }
  if (localUrl && VIEW_ONCE_MEDIA_TYPES.has(contentType)) {
    return contentType.startsWith("video/")
      ? <video className="message-media-video" controls preload="metadata" src={localUrl} />
      : <button type="button" className="message-media-image" onClick={() => onImagePreview({ src: localUrl, alt: label })} aria-label={`Preview ${label}`}><ChatImageAsset src={localUrl} preview={preview} local alt="" /></button>;
  }
  if (voiceNote) {
    return <ProtectedAsset as="audio" className="message-attachment audio" src={url} userId={userId} conversationId={conversationId} controls />;
  }
  if (VIEW_ONCE_MEDIA_TYPES.has(contentType)) {
    return contentType.startsWith("video/")
      ? <ProtectedAsset as="video" className="message-media-video" controls preload="metadata" src={url} userId={userId} conversationId={conversationId} />
      : <button type="button" className="message-media-image" onClick={() => onImagePreview({ src: url, alt: label })} aria-label={`Preview ${label}`}><ChatImageAsset src={url} preview={preview} userId={userId} conversationId={conversationId} alt="" /></button>;
  }
  if (isPdfAttachment(fileDetails)) {
    return (
      <div className="message-attachment pdf-attachment">
        <div className="document-card-content">
          <File aria-hidden="true" />
          <div className="docx-attachment-details">
            <strong>{label}</strong>
            {preview
              ? <p>{preview}</p>
              : localUrl
                ? <iframe className="pdf-page-preview" src={`${localUrl}#page=1&toolbar=0&navpanes=0&scrollbar=0`} title={`First page preview of ${label}`} loading="lazy" tabIndex="-1" aria-hidden="true" />
                : <ProtectedAsset
                  as="iframe"
                  className="pdf-page-preview"
                  src={`${url}#page=1&toolbar=0&navpanes=0&scrollbar=0`}
                  userId={userId}
                  conversationId={conversationId}
                  title={`First page preview of ${label}`}
                  loading="lazy"
                  tabIndex="-1"
                  aria-hidden="true"
                />}
          </div>
        </div>
        <div className="document-actions">
          <button type="button" className="document-open" onClick={() => onDocumentPreview({ url, name: label, type: "pdf" })}><Eye aria-hidden="true" />Preview</button>
          <button type="button" className="document-download" onClick={() => onDownload(url, name || "attachment.pdf")} aria-label={`Download ${label}`}><Download aria-hidden="true" />Download</button>
        </div>
      </div>
    );
  }
  if (isDocxAttachment(fileDetails)) {
    return (
      <div className="message-attachment docx-attachment">
        <div className="document-card-content">
          <File aria-hidden="true" />
          <div className="docx-attachment-details">
            <strong>{label}</strong>
            <p>{preview || "No text preview available."}</p>
          </div>
        </div>
        <div className="document-actions">
          <button type="button" className="document-open" onClick={() => onDocumentPreview({ url, name: label, type: "docx", file: localFile })}><Eye aria-hidden="true" />Preview</button>
          <button type="button" className="document-download" onClick={() => onDownload(url, name || "attachment")} aria-label={`Download ${label}`}><Download aria-hidden="true" />Download</button>
        </div>
      </div>
    );
  }
  if (INLINE_DOCUMENT_TYPES.has(contentType)) {
    return (
      <div className="message-attachment document-attachment">
        <File aria-hidden="true" />
        <span>{label}</span>
        <button type="button" className="document-open" onClick={() => onDocumentPreview({ url, name: label, type: "text" })}><Eye aria-hidden="true" />View</button>
        <button type="button" className="document-download" onClick={() => onDownload(url, name || "attachment")} aria-label={`Download ${label}`}><Download aria-hidden="true" /></button>
      </div>
    );
  }
  return <button type="button" className="message-attachment" onClick={() => onDownload(url, name || "attachment")}><Download aria-hidden="true" />{name || "Download attachment"}</button>;
}

function MessageStatusTicks({ message }) {
  if (!message.mine || message.send_status) return null;
  const deliveryTotal = message.delivery_total || 0;
  const deliveredTo = message.delivered_to || 0;
  const allDelivered = deliveryTotal > 0 && deliveredTo >= deliveryTotal;
  const allRead = allDelivered && message.seen_by >= deliveryTotal;
  const status = allRead ? "read" : allDelivered ? "delivered" : "sent";
  const label = allRead
    ? "Read"
    : allDelivered
      ? "Delivered"
      : deliveredTo > 0
        ? `Delivered to ${deliveredTo} of ${deliveryTotal}`
        : "Sent";

  return (
    <span className={`message-status-ticks ${status}`} role="img" aria-label={label} title={label}>
      {status === "sent" ? <Check aria-hidden="true" /> : <CheckCheck aria-hidden="true" />}
    </span>
  );
}

function isImageOnlyMessage(message) {
  const attachments = message.attachments?.length
    ? message.attachments
    : message.attachment
      ? [{ content_type: message.attachment_content_type }]
      : [];
  return Boolean(
    !message.text
    && !message.reply
    && !message.locked
    && !message.view_once
    && attachments.length
    && attachments.every((attachment) => attachment.content_type?.startsWith("image/")),
  );
}

function AppLockScreen({ onUnlock, onSignOut, onResetPin, pinConfigured }) {
  const [credential, setCredential] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onUnlock(credential);
      setCredential("");
    } catch (unlockError) {
      setError(unlockError.message);
    } finally {
      setBusy(false);
    }
  }

  async function resetPin() {
    setError("");
    try {
      await onResetPin();
    } catch (resetError) {
      setError(resetError.message);
    }
  }

  return (
    <main className="auth-page lock-page">
      <section className="auth-card">
        <div className="auth-art" aria-hidden="true"><LockKeyhole /><Sparkles /></div>
        <p className="eyebrow">Your conversations are protected</p>
        <h1>CrushChat is<br /><em>locked.</em></h1>
        <p className="auth-copy">{pinConfigured ? "Enter your six-digit app PIN to continue." : "Enter your account password to continue."}</p>
        <form className="auth-form" onSubmit={submit}>
          <label className="field-label" htmlFor="unlock-credential">{pinConfigured ? "App PIN" : "Account password"}</label>
          <input
            id="unlock-credential"
            type="password"
            inputMode={pinConfigured ? "numeric" : undefined}
            autoComplete={pinConfigured ? "one-time-code" : "current-password"}
            maxLength={pinConfigured ? 6 : undefined}
            pattern={pinConfigured ? "[0-9]{6}" : undefined}
            value={credential}
            onChange={(event) => setCredential(event.target.value)}
            required
            autoFocus
          />
          {error && <p className="form-errors" role="alert">{error}</p>}
          <button className="primary-button auth-submit" type="submit" disabled={busy}>Unlock app <ArrowRight aria-hidden="true" /></button>
        </form>
        {pinConfigured && <button className="logout-button lock-signout" type="button" onClick={resetPin}>Forgot PIN? Sign out and reset it</button>}
        <button className="logout-button lock-signout" type="button" onClick={onSignOut}><LogOut aria-hidden="true" />Sign out instead</button>
      </section>
    </main>
  );
}

export default function App() {
  const root = document.getElementById("root");
  const [currentUser, setCurrentUser] = useState(root.dataset.currentUser ? {
    username: root.dataset.currentUser,
    name: root.dataset.currentName,
  } : null);
  const [sessionLoaded, setSessionLoaded] = useState(Boolean(root.dataset.currentUser));
  const [authMode, setAuthMode] = useState("login");
  const [authUsername, setAuthUsername] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authPasswordConfirm, setAuthPasswordConfirm] = useState("");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [people, setPeople] = useState([]);
  const [active, setActive] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messagesConversationId, setMessagesConversationId] = useState(null);
  const [reply, setReply] = useState(null);
  const [query, setQuery] = useState("");
  const [peopleQuery, setPeopleQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [messageText, setMessageText] = useState("");
  const [files, setFiles] = useState([]);
  const [filePreviewUrls, setFilePreviewUrls] = useState([]);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [mobileReactionFor, setMobileReactionFor] = useState(null);
  const [viewOnce, setViewOnce] = useState(false);
  const [viewOnceViewer, setViewOnceViewer] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [documentPreview, setDocumentPreview] = useState(null);
  const [documentPreviewLoading, setDocumentPreviewLoading] = useState(false);
  const [documentPreviewError, setDocumentPreviewError] = useState("");
  const [deletePrompt, setDeletePrompt] = useState(null);
  const [voiceBlob, setVoiceBlob] = useState(null);
  const [recording, setRecording] = useState(false);
  const [toast, setToast] = useState("");
  const [mobilePane, setMobilePane] = useState("chats");
  const [page, setPage] = useState("chat");
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState("");
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [installHint, setInstallHint] = useState(false);
  const [installReady, setInstallReady] = useState(false);
  const [installPromptOpen, setInstallPromptOpen] = useState(false);
  const [installPromptDismissed, setInstallPromptDismissed] = useState(false);
  const [appInstalled, setAppInstalled] = useState(false);
  const installDialog = useRef(null);
  const [settingsData, setSettingsData] = useState(null);
  const [lockedMessages, setLockedMessages] = useState([]);
  const [appLocked, setAppLocked] = useState(false);
  const [appPinConfigured, setAppPinConfigured] = useState(false);
  const newChatDialog = useRef(null);
  const groupDialog = useRef(null);
  const menuRef = useRef(null);
  const emojiPickerRef = useRef(null);
  const messageTouchRef = useRef(null);
  const suppressMessageClickRef = useRef(null);
  const virtuosoRef = useRef(null);
  const isAtBottomRef = useRef(true);
  const documentPreviewContent = useRef(null);
  const fileInput = useRef(null);
  const textarea = useRef(null);
  const recorder = useRef(null);
  const scrollToBottomRef = useRef(false);
  const activeConversationIdRef = useRef(null);
  const syncVersionsRef = useRef(new Map());
  const conversationVersionsRef = useRef(new Map());
  const attachmentCacheErrorRef = useRef(false);
  const outgoingSendsRef = useRef(new Map());
  const file = files[0] || null;
  const viewOnceEligible = files.length === 1
    && VIEW_ONCE_MEDIA_TYPES.has(files[0].type);

  useEffect(() => {
    if (!currentUser?.id) {
      setAppPinConfigured(false);
      return;
    }
    try {
      setAppPinConfigured(hasAppPin(currentUser.id));
    } catch (error) {
      setAppPinConfigured(false);
      notify(error.message);
    }
  }, [currentUser?.id]);

  useEffect(() => {
    function captureInstallPrompt(event) {
      event.preventDefault();
      setInstallPrompt(event);
    }
    function markInstalled() {
      setAppInstalled(true);
      setInstallPrompt(null);
      setInstallPromptOpen(false);
    }

    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent)
      || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
    setAppInstalled(Boolean(isStandalone));
    setInstallHint(isIos && !isStandalone);
    window.addEventListener("beforeinstallprompt", captureInstallPrompt);
    window.addEventListener("appinstalled", markInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", captureInstallPrompt);
      window.removeEventListener("appinstalled", markInstalled);
    };
  }, []);

  useEffect(() => {
    setInstallReady(false);
    setInstallPromptOpen(false);
    setInstallPromptDismissed(false);
    if (!currentUser?.username || appInstalled) return undefined;
    const timer = window.setTimeout(() => setInstallReady(true), 60_000);
    return () => window.clearTimeout(timer);
  }, [currentUser?.username, appInstalled]);

  useEffect(() => {
    if (installReady && !installPromptDismissed && !appInstalled && (installPrompt || installHint)) {
      setInstallPromptOpen(true);
    }
  }, [installReady, installPrompt, installHint, installPromptDismissed, appInstalled]);

  useEffect(() => {
    const dialog = installDialog.current;
    if (!dialog) return;
    if (installPromptOpen && !dialog.open) dialog.showModal();
    else if (!installPromptOpen && dialog.open) dialog.close();
  }, [installPromptOpen]);

  async function installApp() {
    if (installPrompt) {
      const promptEvent = installPrompt;
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        setInstallPromptOpen(false);
        if (choice.outcome === "dismissed") setInstallPromptDismissed(true);
      } catch (error) {
        console.error("Could not open the app install prompt.", error);
        setInstallPromptOpen(false);
        notify("Could not start the install prompt. Please try again.");
      } finally {
        setInstallPrompt(null);
      }
      return;
    }
    if (installHint) {
      setInstallPromptOpen(true);
    }
  }
  const visibleMessages = chatSearchQuery.trim()
    ? messages.filter((message) => (
      message.text?.toLowerCase().includes(chatSearchQuery.trim().toLowerCase())
      || message.sender?.name?.toLowerCase().includes(chatSearchQuery.trim().toLowerCase())
      || message.attachment_name?.toLowerCase().includes(chatSearchQuery.trim().toLowerCase())
    ))
    : messages;

  useEffect(() => {
    const previewUrls = files.map((selectedFile) => {
      const fileDetails = {
        attachment_content_type: selectedFile.type,
        attachment_name: selectedFile.name,
      };
      const previewable = selectedFile.type.startsWith("image/")
        || selectedFile.type.startsWith("video/")
        || isPdfAttachment(fileDetails)
        || isDocxAttachment(fileDetails);
      return previewable ? URL.createObjectURL(selectedFile) : "";
    });
    setFilePreviewUrls(previewUrls);
    return () => previewUrls.forEach((url) => url && URL.revokeObjectURL(url));
  }, [files]);

  async function request(url, options = {}) {
    const response = await apiFetch(url, options);
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      clearAuthState();
      throw new Error(data.error || "Your session expired. Please sign in again.");
    }
    if (!response.ok) {
      const error = new Error(data.error || "Something went wrong. Please try again.");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function applyMessageSnapshot(conversationId, data) {
    if (activeConversationIdRef.current !== conversationId) return false;
    syncVersionsRef.current.set(conversationId, data.sync_version);
    conversationVersionsRef.current.set(conversationId, data.sync_version);
    setMessagesConversationId(conversationId);
    const pendingJobs = [...outgoingSendsRef.current.values()].filter(
      (job) => String(job.conversationId) === String(conversationId),
    );
    setMessages((current) => {
      const combined = new Map();
      const addMessage = (message) => combined.set(
        message.client_id ? `client:${message.client_id}` : `id:${message.id}`,
        message,
      );
      if (data.is_incremental) current.forEach(addMessage);
      data.messages.forEach(addMessage);
      const knownClientIds = new Set(
        [...combined.values()].map((message) => message.client_id).filter(Boolean),
      );
      pendingJobs
        .filter((job) => !knownClientIds.has(job.clientId))
        .forEach((job) => addMessage(job.optimisticMessage));
      return [...combined.values()].sort(
        (first, second) => new Date(first.created_at) - new Date(second.created_at),
      );
    });
    if (currentUser?.id) {
      const cacheUpdate = data.is_incremental
        ? mergeCachedMessages(
          currentUser.id,
          conversationId,
          data.messages,
          data.sync_version,
          data.history_version,
        )
        : replaceCachedMessages(
          currentUser.id,
          conversationId,
          data.messages,
          data.sync_version,
          data.history_version,
        );
      cacheUpdate
        .catch((error) => notify(`Could not update local message storage: ${error.message}`));
    }
    return true;
  }

  function persistLocalMessage(message, conversationId = active?.id) {
    if (!currentUser?.id || !conversationId) return;
    saveLocalMessage(currentUser.id, conversationId, message)
      .catch((error) => notify(`Could not save the message locally: ${error.message}`));
  }

  function rememberConversationVersions(items) {
    conversationVersionsRef.current = new Map(
      items.map((conversation) => [conversation.id, conversation.sync_version]),
    );
  }

  function notify(message) {
    setToast(message);
    window.clearTimeout(notify.timeout);
    notify.timeout = window.setTimeout(() => setToast(""), 2800);
  }

  async function refreshConversations() {
    const data = await request("/api/conversations/");
    rememberConversationVersions(data.conversations);
    setConversations(data.conversations);
    if (currentUser?.id) {
      await saveAppSnapshot(currentUser.id, currentUser, data.conversations, people);
    }
    return data.conversations;
  }

  async function hydrateCachedAppData(user, restoreActiveConversation = false) {
    if (!user?.id) return;
    const cached = await loadCachedAppSnapshot(user.id);
    if (cached.currentUser) {
      rememberConversationVersions(cached.conversations);
      setConversations(cached.conversations);
      setPeople(cached.people);
      const lastActive = cached.conversations.find(
        (conversation) => String(conversation.id) === String(cached.lastActiveConversationId),
      );
      if (
        lastActive
        && restoreActiveConversation
        && activeConversationIdRef.current === null
        && !appLocked
        && localStorage.getItem("crushchat:locked") !== "true"
      ) {
        selectConversation(lastActive);
      }
    }
  }

  async function loadAppData(user = currentUser) {
    await hydrateCachedAppData(user, true);
    const [conversationData, peopleData] = await Promise.all([
      request("/api/conversations/"),
      request("/api/users/"),
    ]);
    rememberConversationVersions(conversationData.conversations);
    setConversations(conversationData.conversations);
    setPeople(peopleData.users);
    if (user?.id) {
      await saveAppSnapshot(
        user.id,
        user,
        conversationData.conversations,
        peopleData.users,
      );
    }
  }

  useEffect(() => {
    let cancelled = false;
    let serverResolved = false;
    if (getAccessToken()) {
      loadCachedUser()
        .then(async (cachedUser) => {
          if (!cachedUser || cancelled || serverResolved) return;
          setCurrentUser(cachedUser);
          setAppLocked(localStorage.getItem("crushchat:locked") === "true");
          setSessionLoaded(true);
          await hydrateCachedAppData(
            cachedUser,
            localStorage.getItem("crushchat:locked") !== "true",
          );
        })
        .catch((error) => notify(`Could not load cached chat data: ${error.message}`));
    }
    request("/api/session/")
      .then(async (session) => {
        serverResolved = true;
        if (cancelled) return;
        const locked = localStorage.getItem("crushchat:locked") === "true";
        setCurrentUser(session.user);
        setAppLocked(locked);
        setSessionLoaded(true);
        if (session.user && !locked) await loadAppData(session.user);
      })
      .catch(async (error) => {
        serverResolved = true;
        if (cancelled) return;
        if (error.status === 401) {
          setCurrentUser(null);
          setConversations([]);
          setPeople([]);
          setMessages([]);
          setMessagesConversationId(null);
          setActive(null);
          activeConversationIdRef.current = null;
          setSessionLoaded(true);
          return;
        }
        try {
          if (getAccessToken() && navigator.onLine === false) {
            const cachedUser = await loadCachedUser();
            if (cachedUser) {
              setCurrentUser(cachedUser);
              setSessionLoaded(true);
              setAppLocked(localStorage.getItem("crushchat:locked") === "true");
              await hydrateCachedAppData(
                cachedUser,
                localStorage.getItem("crushchat:locked") !== "true",
              );
              return;
            }
          }
        } catch (cacheError) {
          notify(`Could not load the offline session: ${cacheError.message}`);
        }
        setSessionLoaded(true);
        notify(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function submitAuthentication(event) {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    try {
      const result = await authenticate(
        authMode === "signup" ? "/api/auth/signup/" : "/api/auth/login/",
        authMode === "signup"
          ? {
              username: authUsername,
              password1: authPassword,
              password2: authPasswordConfirm,
            }
          : { username: authUsername, password: authPassword },
      );
      setCurrentUser(result.user);
      setAppLocked(false);
      localStorage.removeItem("crushchat:locked");
      await loadAppData(result.user);
    } catch (error) {
      setAuthError(error.message);
    } finally {
      setAuthBusy(false);
    }
  }

  async function signOut() {
    try {
      await logoutApi();
    } catch (error) {
      notify(error.message);
    } finally {
      clearAuthState();
    }
  }

  async function resetAppPin() {
    clearAppPin(currentUser.id);
    setAppPinConfigured(false);
    await signOut();
  }

  function clearAuthState() {
    for (const job of outgoingSendsRef.current.values()) {
      job.localUrls.forEach((url) => URL.revokeObjectURL(url));
    }
    outgoingSendsRef.current.clear();
    if (currentUser?.id) {
      clearUserAttachmentCaches(currentUser.id).catch(() => {
        notify("Could not clear locally cached attachments.");
      });
      clearLocalUserData(currentUser.id).catch((error) => {
        notify(`Could not clear locally stored chat data: ${error.message}`);
      });
    }
    clearTokens();
    localStorage.removeItem("crushchat:locked");
    setCurrentUser(null);
    setAppLocked(false);
    setConversations([]);
    setPeople([]);
    setMessages([]);
    setMessagesConversationId(null);
    setActive(null);
    activeConversationIdRef.current = null;
  }

  async function downloadAttachment(url, name) {
    try {
      const cached = !url.startsWith("blob:") && currentUser?.id && active?.id
        ? await getCachedAttachment(currentUser.id, active.id, url)
        : null;
      const response = cached || (
        url.startsWith("blob:")
          ? await fetch(url)
          : currentUser?.id && active?.id
          ? await cacheAttachment(currentUser.id, active.id, url)
          : await apiFetch(url)
      );
      if (!response.ok) throw new Error("Could not download this attachment.");
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      notify(error.message);
    }
  }

  useEffect(() => {
    if (!menuOpen) return undefined;
    function closeMenu(event) {
      if (event.key === "Escape" || !menuRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("pointerdown", closeMenu);
    document.addEventListener("keydown", closeMenu);
    return () => {
      document.removeEventListener("pointerdown", closeMenu);
      document.removeEventListener("keydown", closeMenu);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!emojiPickerOpen) return undefined;
    function closeEmojiPicker(event) {
      if (event.type === "keydown") {
        if (event.key === "Escape") setEmojiPickerOpen(false);
        return;
      }
      if (!emojiPickerRef.current?.contains(event.target)) {
        setEmojiPickerOpen(false);
      }
    }
    document.addEventListener("pointerdown", closeEmojiPicker);
    document.addEventListener("keydown", closeEmojiPicker);
    return () => {
      document.removeEventListener("pointerdown", closeEmojiPicker);
      document.removeEventListener("keydown", closeEmojiPicker);
    };
  }, [emojiPickerOpen]);

  useEffect(() => {
    if (mobileReactionFor === null) return undefined;
    function closeMobileReactions(event) {
      if (event.type === "keydown") {
        if (event.key === "Escape") setMobileReactionFor(null);
        return;
      }
      if (!event.target.closest?.(".mobile-reaction-bar")) {
        setMobileReactionFor(null);
      }
    }
    document.addEventListener("pointerdown", closeMobileReactions);
    document.addEventListener("keydown", closeMobileReactions);
    return () => {
      document.removeEventListener("pointerdown", closeMobileReactions);
      document.removeEventListener("keydown", closeMobileReactions);
    };
  }, [mobileReactionFor]);

  useEffect(() => () => {
    if (messageTouchRef.current?.timer) {
      window.clearTimeout(messageTouchRef.current.timer);
    }
  }, []);

  useEffect(() => {
    if (!messages.length) return;
    if (scrollToBottomRef.current || isAtBottomRef.current) {
      virtuosoRef.current?.scrollToIndex({
        index: messages.length - 1,
        align: "end",
        behavior: "auto",
      });
    }
    scrollToBottomRef.current = false;
  }, [messages]);

  useEffect(() => {
    if (!currentUser || page !== "chat" || appLocked) return undefined;
    const conversationId = active?.id;
    let cancelled = false;
    let inFlight = false;
    const synchronize = async () => {
      if (cancelled || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      try {
        const syncData = await request("/api/conversations/sync/");
        if (cancelled) return;
        const serverVersions = new Map(
          syncData.conversations.map(({ id, sync_version }) => [id, sync_version]),
        );
        const knownVersions = conversationVersionsRef.current;
        const activeVersionChanged = conversationId !== undefined
          && knownVersions.has(conversationId)
          && serverVersions.get(conversationId) !== knownVersions.get(conversationId);
        const listChanged = serverVersions.size !== knownVersions.size
          || [...serverVersions].some(([id, version]) => knownVersions.get(id) !== version);
        if (!listChanged) return;

        await refreshConversations();
        if (
          activeVersionChanged
          && !cancelled
          && activeConversationIdRef.current === conversationId
        ) {
          const messageData = await request(`/api/conversations/${conversationId}/messages/`);
          applyMessageSnapshot(conversationId, messageData);
        }
      } catch (error) {
        if (!cancelled) notify(error.message);
      } finally {
        inFlight = false;
      }
    };
    const interval = window.setInterval(synchronize, 30_000);
    window.addEventListener("crushchat:sync", synchronize);
    document.addEventListener("visibilitychange", synchronize);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("crushchat:sync", synchronize);
      document.removeEventListener("visibilitychange", synchronize);
    };
  }, [active?.id, currentUser?.id, page, appLocked]);

  useEffect(() => {
    if (!currentUser?.id || appLocked) return undefined;
    const socket = new ChatSocket({
      getLastSyncedAt: () => latestLocalMessageTimestamp(currentUser.id),
      onOpen: flushOutgoingQueue,
      onMessage: (event) => {
        if (event.type === "sync" || event.type === "conversation.updated") {
          window.dispatchEvent(new Event("crushchat:sync"));
        } else if (event.type === "error") {
          notify(event.message || "The real-time connection reported an error.");
        }
      },
      onError: (error) => notify(error.message),
    });
    socket.start();
    return () => socket.stop();
  }, [currentUser?.id, appLocked]);

  useEffect(() => {
    if (!currentUser?.id) return undefined;
    let cancelled = false;
    loadOutgoingMessages(currentUser.id)
      .then(async (queuedMessages) => {
        if (cancelled) return;
        for (const record of queuedMessages.sort(
          (first, second) => new Date(first.createdAt) - new Date(second.createdAt),
        )) {
          if (outgoingSendsRef.current.has(record.clientId)) continue;
          const attachments = record.files.map((selectedFile, index) => {
            const localUrl = URL.createObjectURL(selectedFile);
            return {
              id: `${record.clientId}-${index}`,
              url: localUrl,
              local_url: localUrl,
              local_file: selectedFile,
              name: selectedFile.type.startsWith("image/")
                ? "CrushChat image"
                : selectedFile.name,
              content_type: selectedFile.type || "application/octet-stream",
              preview: "",
            };
          });
          const optimisticMessage = {
            ...record.optimisticMessage,
            attachments,
            attachment: attachments[0]?.url || null,
            send_status: "failed",
            send_error: "Queued locally; waiting to reconnect.",
          };
          outgoingSendsRef.current.set(record.clientId, {
            ...record,
            optimisticMessage,
            localUrls: attachments.map((attachment) => attachment.local_url),
            sending: false,
          });
          if (String(activeConversationIdRef.current) === String(record.conversationId)) {
            setMessages((items) => (
              items.some((message) => message.client_id === record.clientId)
                ? items.map((message) => (
                  message.client_id === record.clientId ? optimisticMessage : message
                ))
                : [...items, optimisticMessage].sort(
                  (first, second) => new Date(first.created_at) - new Date(second.created_at),
                )
            ));
          }
        }
        if (navigator.onLine) await flushOutgoingQueue();
      })
      .catch((error) => notify(`Could not restore queued messages: ${error.message}`));
    return () => {
      cancelled = true;
    };
  }, [currentUser?.id]);

  useEffect(() => {
    if (
      !currentUser?.id
      || !active?.id
      || messagesConversationId !== active.id
      || appLocked
    ) return undefined;
    let cancelled = false;
    synchronizeAttachmentCache(
      currentUser.id,
      active.id,
      messages.filter((message) => !message.client_id),
    )
      .then(() => {
        attachmentCacheErrorRef.current = false;
      })
      .catch(() => {
        if (!cancelled && !attachmentCacheErrorRef.current) {
          attachmentCacheErrorRef.current = true;
          notify("Some attachments could not be saved locally.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser?.id, active?.id, messagesConversationId, messages, appLocked]);

  useEffect(() => {
    if (!viewOnceViewer) return undefined;
    const closeOnBackground = () => {
      if (document.visibilityState !== "visible") setViewOnceViewer(null);
    };
    const closeOnBlur = () => setViewOnceViewer(null);
    document.addEventListener("visibilitychange", closeOnBackground);
    window.addEventListener("blur", closeOnBlur);
    return () => {
      document.removeEventListener("visibilitychange", closeOnBackground);
      window.removeEventListener("blur", closeOnBlur);
      URL.revokeObjectURL(viewOnceViewer.url);
    };
  }, [viewOnceViewer]);

  useEffect(() => {
    if (!imagePreview && !documentPreview) return undefined;
    function closeOnEscape(event) {
      if (event.key === "Escape") {
        setImagePreview(null);
        setDocumentPreview(null);
      }
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [imagePreview, documentPreview]);

  useEffect(() => {
    if (!documentPreview || documentPreview.type !== "docx") {
      setDocumentPreviewLoading(false);
      setDocumentPreviewError("");
      return undefined;
    }

    const container = documentPreviewContent.current;
    if (!container) return undefined;
    let cancelled = false;
    container.replaceChildren();
    setDocumentPreviewLoading(true);
    setDocumentPreviewError("");

    async function renderDocument() {
      try {
        let content;
        if (documentPreview.file) {
          content = await documentPreview.file.arrayBuffer();
        } else {
          const cached = !documentPreview.url.startsWith("blob:") && currentUser?.id && active?.id
            ? await getCachedAttachment(currentUser.id, active.id, documentPreview.url)
            : null;
          const response = cached || (
            documentPreview.url.startsWith("blob:")
              ? await fetch(documentPreview.url)
              : currentUser?.id && active?.id
              ? await cacheAttachment(currentUser.id, active.id, documentPreview.url)
              : await apiFetch(documentPreview.url)
          );
          if (!response.ok) throw new Error("Could not load this document.");
          content = await response.arrayBuffer();
        }
        if (cancelled) return;
        const { renderAsync } = await import("docx-preview");
        await renderAsync(content, container, container, {
          className: "crushchat-docx",
          useBase64URL: true,
        });
        if (!cancelled) setDocumentPreviewLoading(false);
      } catch (error) {
        if (cancelled) return;
        setDocumentPreviewError(error.message || "Could not preview this document.");
        setDocumentPreviewLoading(false);
      }
    }

    renderDocument();
    return () => {
      cancelled = true;
      container.replaceChildren();
    };
  }, [documentPreview]);

  function renderConversation(conversation, index) {
    const last = conversation.last_message;
    const preview = last ? `${last.sender === currentUser?.username ? "You: " : ""}${last.text}` : "Start a conversation";
    return (
      <button
        className={`conversation-item ${active?.id === conversation.id ? "active" : ""}`}
        key={conversation.id}
        onClick={() => selectConversation(conversation)}
      >
        <span className={`avatar conversation-avatar ${conversation.is_group ? "group-avatar" : `tone-${index % 4}`}`}>{conversation.initials}</span>
        <span className="conversation-copy">
          <span className="conversation-topline"><strong>{conversation.title}</strong><span className="conversation-meta">{conversation.unread_count > 0 && <span className="unread-badge">{conversation.unread_count}</span>}<time>{last ? shortTime(last.created_at) : ""}</time></span></span>
          <span className="conversation-preview">{preview}</span>
        </span>
      </button>
    );
  }

  async function selectConversation(conversation) {
    activeConversationIdRef.current = conversation.id;
    setActive(conversation);
    if (currentUser?.id) {
      saveLastActiveConversation(currentUser.id, conversation.id)
        .catch((error) => notify(`Could not save the active conversation locally: ${error.message}`));
    }
    setMessagesConversationId(null);
    setMessages([]);
    scrollToBottomRef.current = true;
    setReply(null);
    setEmojiPickerOpen(false);
    setMobileReactionFor(null);
    setFiles([]);
    setViewOnce(false);
    setViewOnceViewer(null);
    setVoiceBlob(null);
    setMobilePane("chat");
    let incrementalQuery = "";
    if (currentUser?.id) {
      try {
        const [cachedMessages, cachedSyncState] = await Promise.all([
          loadCachedMessages(currentUser.id, conversation.id),
          loadCachedMessageSyncState(currentUser.id, conversation.id),
        ]);
        if (activeConversationIdRef.current !== conversation.id) return;
        const cachedClientIds = new Set(
          cachedMessages.map((message) => message.client_id).filter(Boolean),
        );
        const pendingMessages = [...outgoingSendsRef.current.values()]
          .filter((job) => (
            String(job.conversationId) === String(conversation.id)
            && !cachedClientIds.has(job.clientId)
          ))
          .map((job) => job.optimisticMessage);
        setMessagesConversationId(conversation.id);
        setMessages([...cachedMessages, ...pendingMessages].sort(
          (first, second) => new Date(first.created_at) - new Date(second.created_at),
        ));

        if (
          Number.isSafeInteger(cachedSyncState?.historyVersion)
          && cachedSyncState.historyVersion >= 0
        ) {
          const cursor = await latestLocalMessageCursor(currentUser.id, conversation.id);
          if (cursor) {
            const query = new URLSearchParams({
              since_history_version: String(cachedSyncState.historyVersion),
              after: cursor.timestamp,
              after_id: String(cursor.id),
            });
            incrementalQuery = `?${query.toString()}`;
          }
        }
      } catch (error) {
        notify(`Could not load local messages: ${error.message}`);
      }
    }
    if (activeConversationIdRef.current !== conversation.id) return;
    try {
      const data = await request(
        `/api/conversations/${conversation.id}/messages/${incrementalQuery}`,
      );
      if (activeConversationIdRef.current !== conversation.id) return;
      scrollToBottomRef.current = true;
      applyMessageSnapshot(conversation.id, data);
      await refreshConversations();
    } catch (error) {
      notify(error.message);
    }
  }

  async function startDirect(username) {
    try {
      const data = await request("/api/conversations/direct/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username }),
      });
      const updated = await refreshConversations();
      newChatDialog.current.close();
      await selectConversation(updated.find((item) => item.id === data.conversation.id) || data.conversation);
    } catch (error) {
      notify(error.message);
    }
  }

  async function createGroup(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const usernames = form.getAll("members");
    try {
      const data = await request("/api/conversations/group/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.get("name"), usernames }),
      });
      const updated = await refreshConversations();
      groupDialog.current.close();
      formElement.reset();
      await selectConversation(updated.find((item) => item.id === data.conversation.id) || data.conversation);
    } catch (error) {
      notify(error.message);
    }
  }

  async function toggleReaction(messageId, emoji) {
    try {
      const data = await request(`/api/messages/${messageId}/react/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emoji }),
      });
      setMessages((items) => items.map((item) => item.id === Number(messageId) ? data.message : item));
      persistLocalMessage(data.message);
    } catch (error) {
      notify(error.message);
    }
  }

  function insertEmoji(emoji) {
    const input = textarea.current;
    const start = input?.selectionStart ?? messageText.length;
    const end = input?.selectionEnd ?? start;
    const updatedText = `${messageText.slice(0, start)}${emoji}${messageText.slice(end)}`;
    setMessageText(updatedText);
    setEmojiPickerOpen(false);
    requestAnimationFrame(() => {
      if (!input) return;
      input.focus();
      const cursor = start + emoji.length;
      input.setSelectionRange(cursor, cursor);
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
    });
  }

  function startMessageTouch(event, message) {
    if (event.touches.length !== 1) return;
    if (event.target.closest?.(".message-actions, .mobile-reaction-bar, input, textarea, audio, video")) return;
    if (messageTouchRef.current?.timer) {
      window.clearTimeout(messageTouchRef.current.timer);
    }
    const touch = event.touches[0];
    const gesture = {
      message,
      target: event.target,
      startX: touch.clientX,
      startY: touch.clientY,
      deltaX: 0,
      deltaY: 0,
      longPressed: false,
      timer: null,
    };
    gesture.timer = window.setTimeout(() => {
      if (messageTouchRef.current !== gesture) return;
      gesture.longPressed = true;
      setMobileReactionFor(message.id);
      navigator.vibrate?.(12);
    }, 480);
    messageTouchRef.current = gesture;
  }

  function moveMessageTouch(event) {
    const gesture = messageTouchRef.current;
    const touch = event.touches[0];
    if (!gesture || !touch) return;
    gesture.deltaX = touch.clientX - gesture.startX;
    gesture.deltaY = touch.clientY - gesture.startY;
    if (Math.abs(gesture.deltaX) > 10 || Math.abs(gesture.deltaY) > 10) {
      window.clearTimeout(gesture.timer);
    }
  }

  function endMessageTouch(message, event) {
    const gesture = messageTouchRef.current;
    if (!gesture) return;
    window.clearTimeout(gesture.timer);
    const swipedRight = !gesture.longPressed && gesture.message.id === message.id
      && gesture.deltaX > 64 && gesture.deltaX > Math.abs(gesture.deltaY) * 1.3;
    const clickableTarget = gesture.target.closest?.("button, a");
    if (clickableTarget && (gesture.longPressed || swipedRight)) {
      suppressMessageClickRef.current = clickableTarget;
      window.setTimeout(() => {
        if (suppressMessageClickRef.current === clickableTarget) {
          suppressMessageClickRef.current = null;
        }
      }, 500);
    }
    if (gesture.longPressed || swipedRight) {
      event.preventDefault();
    }
    if (swipedRight) {
      setReply(message);
      setMobileReactionFor(null);
      requestAnimationFrame(() => textarea.current?.focus());
    }
    messageTouchRef.current = null;
  }

  function suppressGestureClick(event) {
    const target = suppressMessageClickRef.current;
    if (!target || (target !== event.target && !target.contains(event.target))) return;
    event.preventDefault();
    event.stopPropagation();
    suppressMessageClickRef.current = null;
  }

  function cancelMessageTouch() {
    if (messageTouchRef.current?.timer) {
      window.clearTimeout(messageTouchRef.current.timer);
    }
    messageTouchRef.current = null;
  }

  async function toggleMessageLock(messageId) {
    try {
      const data = await request(`/api/messages/${messageId}/lock/`, { method: "POST" });
      setMessages((items) => items.map((item) => item.id === Number(messageId) ? data.message : item));
      persistLocalMessage(data.message);
      await refreshConversations();
      return data.locked;
    } catch (error) {
      notify(error.message);
      return undefined;
    }
  }

  function scrollToMessage(messageId) {
    const index = messages.findIndex(
      (message) => String(message.id) === String(messageId),
    );
    if (index !== -1) {
      virtuosoRef.current?.scrollToIndex({
        index,
        align: "center",
        behavior: "smooth",
      });
    }
  }

  async function openViewOnce(messageId) {
    try {
      const response = await apiFetch(`/api/messages/${messageId}/view-once/`, {
        method: "POST",
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "This media is no longer available.");
      }
      const media = await response.blob();
      const url = URL.createObjectURL(media);
      setViewOnceViewer({ url, type: media.type });
      const data = await request(`/api/conversations/${active.id}/messages/`);
      scrollToBottomRef.current = false;
      applyMessageSnapshot(active.id, data);
    } catch (error) {
      notify(error.message);
    }
  }

  async function confirmDeleteMessage(scope) {
    if (!deletePrompt) return;
    try {
      const result = await request(`/api/messages/${deletePrompt.id}/delete/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
      });
      if (scope === "me") {
        setMessages((items) => items.filter((item) => item.id !== deletePrompt.id));
        if (currentUser?.id && active?.id) {
          deleteLocalMessage(currentUser.id, active.id, deletePrompt.id)
            .catch((error) => notify(`Could not remove the deleted message locally: ${error.message}`));
        }
      } else {
        setMessages((items) => items.map((item) => (
          item.id === deletePrompt.id ? result.message : item
        )));
        persistLocalMessage(result.message);
      }
      setDeletePrompt(null);
      await refreshConversations();
      notify(scope === "me" ? "Message deleted for you." : "Message deleted for everyone.");
    } catch (error) {
      notify(error.message);
    }
  }

  async function updateSettings(changes) {
    const data = await request("/api/settings/update/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changes),
    });
    setSettingsData(data);
    setCurrentUser((user) => ({
      ...user,
      ...data.profile,
      initials: initials(data.profile.name),
      ...data.privacy,
    }));
    return data;
  }

  async function openSettings() {
    setMenuOpen(false);
    try {
      const data = await request("/api/settings/");
      setSettingsData(data);
      setPage("settings");
    } catch (error) {
      notify(error.message);
    }
  }

  async function openProfile() {
    setMenuOpen(false);
    try {
      const data = await request("/api/settings/");
      setSettingsData(data);
      setPage("profile");
    } catch (error) {
      notify(error.message);
    }
  }

  async function uploadProfilePhoto(file) {
    const formData = new FormData();
    formData.append("avatar", file);
    const data = await request("/api/settings/avatar/", {
      method: "POST",
      body: formData,
    });
    setSettingsData(data);
    setCurrentUser((user) => ({
      ...user,
      ...data.profile,
      initials: initials(data.profile.name),
      ...data.privacy,
    }));
    return data;
  }

  async function openLockedMessages() {
    setMenuOpen(false);
    try {
      const data = await request("/api/locked-messages/");
      setLockedMessages(data.locked_messages);
      setPage("locked");
    } catch (error) {
      notify(error.message);
    }
  }

  async function hideProfile() {
    setMenuOpen(false);
    try {
      await updateSettings({ is_discoverable: !currentUser.is_discoverable });
      notify(currentUser.is_discoverable ? "Your profile is hidden from people search." : "Your profile is discoverable again.");
    } catch (error) {
      notify(error.message);
    }
  }

  async function markAllRead() {
    setMenuOpen(false);
    try {
      await request("/api/conversations/read-all/", { method: "POST" });
      await refreshConversations();
      notify("All conversations marked as read.");
    } catch (error) {
      notify(error.message);
    }
  }

  async function lockApp() {
    setMenuOpen(false);
    if (!appPinConfigured) {
      await openSettings();
      notify("Set an app PIN in Security settings before locking CrushChat.");
      return;
    }
    try {
      localStorage.setItem("crushchat:locked", "true");
      setAppLocked(true);
    } catch (error) {
      notify(error.message);
    }
  }

  async function unlockApp(credential) {
    if (appPinConfigured) {
      if (!(await verifyAppPin(currentUser.id, credential))) {
        throw new Error("That app PIN is incorrect.");
      }
    } else {
      await request("/api/app/unlock/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: credential }),
      });
    }
    localStorage.removeItem("crushchat:locked");
    setAppLocked(false);
    try {
      if (navigator.onLine) await loadAppData();
      else await hydrateCachedAppData(currentUser, true);
    } catch (error) {
      notify(`Could not refresh chat data: ${error.message}`);
    }
  }

  async function saveAppPin({ pin, currentPin }) {
    await setAppPin(currentUser.id, pin, currentPin);
    setAppPinConfigured(true);
  }

  async function changeUsername(data) {
    const result = await request("/api/settings/username/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    setCurrentUser((user) => ({ ...user, username: result.username }));
    setSettingsData((current) => ({
      ...current,
      profile: { ...current.profile, username: result.username },
    }));
  }

  async function changePassword(data) {
    await request("/api/settings/password/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    clearAuthState();
    setAuthMode("login");
    setAuthError("Password changed. Sign in again with your new password.");
  }

  async function closeAccount(password) {
    await request("/api/account/close/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    clearAuthState();
  }

  async function deleteAccount(data) {
    await request("/api/account/delete/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    clearAuthState();
  }

  async function unlockMessage(messageId) {
    const changed = await toggleMessageLock(messageId);
    if (changed === undefined) return;
    try {
      const data = await request("/api/locked-messages/");
      setLockedMessages(data.locked_messages);
    } catch (error) {
      notify(error.message);
    }
  }

  async function flushOutgoingQueue() {
    if (!navigator.onLine) return;
    const jobs = [...outgoingSendsRef.current.values()].sort(
      (first, second) => new Date(first.createdAt) - new Date(second.createdAt),
    );
    for (const job of jobs) {
      if (!navigator.onLine) break;
      await uploadOutgoingMessage(job.clientId);
    }
  }

  async function uploadOutgoingMessage(clientId) {
    const job = outgoingSendsRef.current.get(clientId);
    if (!job || job.sending) return;
    job.sending = true;
    job.optimisticMessage.send_status = "sending";
    job.optimisticMessage.send_error = "";
    if (String(activeConversationIdRef.current) === String(job.conversationId)) {
      setMessages((items) => items.map((item) => (
        item.client_id === clientId ? { ...item, send_status: "sending", send_error: "" } : item
      )));
    }

    try {
      const uploads = await Promise.all(job.files.map(async (selectedFile) => {
        if (!selectedFile.type.startsWith("image/") || selectedFile.type === "image/gif") {
          return selectedFile;
        }
        try {
          return await optimizeChatImage(selectedFile);
        } catch (error) {
          notify(error.message || "Could not optimize this image; uploading the original.");
          return selectedFile;
        }
      }));
      const totalSize = uploads.reduce((size, selectedFile) => size + selectedFile.size, 0);
      if (totalSize > MAX_ATTACHMENT_TOTAL_SIZE) {
        throw new Error("Attachments must total 25 MB or less.");
      }
      const thumbnails = await Promise.all(job.files.map(async (selectedFile) => {
        try {
          return await createImageThumbnail(selectedFile);
        } catch (error) {
          notify(error.message || "Could not create an image preview.");
          return "";
        }
      }));
      job.optimisticMessage.attachments = job.optimisticMessage.attachments.map(
        (attachment, index) => ({ ...attachment, preview: thumbnails[index] || "" }),
      );
      if (String(activeConversationIdRef.current) === String(job.conversationId)) {
        setMessages((items) => items.map((item) => (
          item.client_id === clientId ? job.optimisticMessage : item
        )));
      }

      const formData = new FormData();
      formData.append("client_id", clientId);
      formData.append("text", job.text);
      if (job.replyId) formData.append("reply_to", job.replyId);
      if (job.viewOnce) formData.append("is_view_once", "true");
      if (job.voiceNote) formData.append("is_voice_note", "true");
      uploads.forEach((selectedFile) => formData.append("files", selectedFile));
      thumbnails.forEach((thumbnail) => formData.append("image_previews", thumbnail));

      const data = await request(
        `/api/conversations/${job.conversationId}/messages/send/`,
        { method: "POST", body: formData },
      );
      await removeOutgoingMessage(clientId).catch((error) => {
        notify(`The message sent, but its local queue entry could not be removed: ${error.message}`);
      });
      await saveLocalMessage(currentUser.id, job.conversationId, data.message).catch((error) => {
        notify(`The message sent, but could not be saved locally: ${error.message}`);
      });
      outgoingSendsRef.current.delete(clientId);
      job.localUrls.forEach((url) => URL.revokeObjectURL(url));
      if (String(activeConversationIdRef.current) === String(job.conversationId)) {
        setMessages((items) => {
          const next = items.filter((item) => (
            item.client_id !== clientId && item.id !== data.message.id
          ));
          next.push(data.message);
          return next.sort(
            (first, second) => new Date(first.created_at) - new Date(second.created_at),
          );
        });
      }
      refreshConversations().catch((error) => notify(error.message));
    } catch (error) {
      job.sending = false;
      job.optimisticMessage.send_status = "failed";
      job.optimisticMessage.send_error = error.message;
      await saveLocalMessage(currentUser.id, job.conversationId, job.optimisticMessage)
        .catch((storageError) => notify(`Could not save the failed message locally: ${storageError.message}`));
      if (String(activeConversationIdRef.current) === String(job.conversationId)) {
        setMessages((items) => items.map((item) => (
          item.client_id === clientId
            ? { ...item, send_status: "failed", send_error: error.message }
            : item
        )));
      }
    }
  }

  async function sendMessage(event) {
    event.preventDefault();
    if (!active || (!messageText.trim() && !files.length && !voiceBlob)) return;
    const clientId = crypto.randomUUID();
    const voiceNote = Boolean(voiceBlob);
    const selectedFiles = voiceNote
      ? [new globalThis.File([voiceBlob], "voice-note.webm", { type: voiceBlob.type || "audio/webm" })]
      : files;
    const localAttachments = selectedFiles.map((selectedFile, index) => {
      const localUrl = URL.createObjectURL(selectedFile);
      return {
        id: `${clientId}-${index}`,
        url: localUrl,
        local_url: localUrl,
        local_file: selectedFile,
        name: selectedFile.type.startsWith("image/") ? "CrushChat image" : selectedFile.name,
        content_type: selectedFile.type || "application/octet-stream",
        preview: "",
      };
    });
    const optimisticMessage = {
      id: `local-${clientId}`,
      client_id: clientId,
      sender: currentUser,
      created_at: new Date().toISOString(),
      mine: true,
      locked: false,
      seen_by: 0,
      text: messageText.trim(),
      attachment: localAttachments[0]?.url || null,
      attachments: localAttachments,
      is_voice_note: voiceNote,
      view_once: viewOnce,
      view_once_available: false,
      view_once_opened: false,
      view_once_media_type: selectedFiles[0]?.type.startsWith("video/") ? "video" : "image",
      is_deleted_for_everyone: false,
      reply: reply ? {
        id: reply.id,
        sender: reply.mine ? "You" : reply.sender.name,
        view_once: reply.view_once,
        text: reply.text,
      } : null,
      reactions: [],
      send_status: navigator.onLine ? "sending" : "failed",
      send_error: navigator.onLine ? "" : "Queued locally; waiting to reconnect.",
    };
    const createdAt = optimisticMessage.created_at;
    const job = {
      clientId,
      userId: String(currentUser.id),
      conversationId: String(active.id),
      createdAt,
      text: messageText.trim(),
      files: selectedFiles,
      replyId: reply?.id,
      viewOnce,
      voiceNote,
      optimisticMessage,
      localUrls: localAttachments.map((attachment) => attachment.local_url),
      sending: false,
    };
    const durableMessage = {
      ...optimisticMessage,
      attachment: null,
      attachments: localAttachments.map(({ local_file: _localFile, ...attachment }) => ({
        ...attachment,
        url: "",
        local_url: "",
      })),
    };
    try {
      await saveOutgoingMessage({
        clientId,
        userId: String(currentUser.id),
        conversationId: String(active.id),
        createdAt,
        text: job.text,
        files: selectedFiles,
        replyId: job.replyId,
        viewOnce,
        voiceNote,
        optimisticMessage: durableMessage,
      });
    } catch (error) {
      localAttachments.forEach((attachment) => URL.revokeObjectURL(attachment.local_url));
      notify(`Could not queue this message locally: ${error.message}`);
      return;
    }
    outgoingSendsRef.current.set(clientId, job);
    scrollToBottomRef.current = true;
    setMessages((items) => [...items, optimisticMessage]);
    setMessageText("");
    setReply(null);
    setFiles([]);
    setEmojiPickerOpen(false);
    setViewOnce(false);
    setVoiceBlob(null);
    if (fileInput.current) fileInput.current.value = "";
    if (textarea.current) textarea.current.style.height = "auto";
    if (navigator.onLine) uploadOutgoingMessage(clientId);
  }

  function selectAttachment(event) {
    const selectedFiles = Array.from(event.target.files || []);
    event.target.value = "";
    if (!selectedFiles.length) return;
    if (selectedFiles.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      notify("You can attach up to 10 files to one message.");
      return;
    }
    const totalSize = selectedFiles.reduce((size, selectedFile) => size + selectedFile.size, 0);
    if (totalSize > MAX_ATTACHMENT_TOTAL_SIZE) {
      notify("Attachments must total 25 MB or less.");
      return;
    }
    setFiles(selectedFiles);
    setVoiceBlob(null);
    if (selectedFiles.length !== 1 || !VIEW_ONCE_MEDIA_TYPES.has(selectedFiles[0].type)) {
      setViewOnce(false);
    }
  }

  async function toggleRecording() {
    if (recorder.current) {
      recorder.current.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      notify("Voice recording is not supported in this browser.");
      return;
    }
    setFiles([]);
    if (fileInput.current) fileInput.current.value = "";
    setViewOnce(false);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const activeRecorder = new MediaRecorder(stream);
      const chunks = [];
      activeRecorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      activeRecorder.onstop = () => {
        setVoiceBlob(new Blob(chunks, { type: activeRecorder.mimeType || "audio/webm" }));
        stream.getTracks().forEach((track) => track.stop());
        recorder.current = null;
        setRecording(false);
      };
      activeRecorder.start();
      recorder.current = activeRecorder;
      setRecording(true);
    } catch {
      notify("Microphone access was not allowed.");
    }
  }

  const visibleConversations = conversations.filter((conversation) =>
    (filter !== "groups" || conversation.is_group)
    && conversation.title.toLowerCase().includes(query.trim().toLowerCase())
  );
  const visiblePeople = people.filter((person) =>
    `${person.name} ${person.username}`.toLowerCase().includes(peopleQuery.trim().toLowerCase())
  );

  function openNewChat() {
    setPeopleQuery("");
    newChatDialog.current.showModal();
  }

  function showGroups() {
    setFilter("groups");
    setMobilePane(active ? "chat" : "chats");
  }

  if (!sessionLoaded) {
    return <main className="auth-page"><section className="auth-card"><a className="brand auth-brand" href={import.meta.env.BASE_URL}><span className="brand-mark">c</span><span>crush<span className="brand-light">chat</span></span></a><p className="auth-copy">Connecting to your conversations...</p></section></main>;
  }

  if (!currentUser) {
    const isSignup = authMode === "signup";
    return (
      <main className="auth-page">
        <section className="auth-card">
          <a className="brand auth-brand" href={window.location.pathname}><span className="brand-mark">c</span><span>crush<span className="brand-light">chat</span></span></a>
          <div className="auth-art" aria-hidden="true"><Heart /><Sparkles /><Sparkles /></div>
          <p className="eyebrow">{isSignup ? "Your people are waiting" : "A little closer, every day"}</p>
          <h1>{isSignup ? <>Find your people.<br /><em>Stay close.</em></> : <>Welcome back.<br /><em>We saved you a seat.</em></>}</h1>
          <p className="auth-copy">{isSignup ? "Create your account and start sharing the little things." : "Sign in and pick up right where you left off."}</p>
          <form className="auth-form" onSubmit={submitAuthentication}>
            <label className="field-label" htmlFor="auth-username">Username</label>
            <input id="auth-username" autoComplete="username" value={authUsername} onChange={(event) => setAuthUsername(event.target.value)} required />
            <label className="field-label" htmlFor="auth-password">Password</label>
            <input id="auth-password" type="password" autoComplete={isSignup ? "new-password" : "current-password"} value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} required />
            {isSignup && <>
              <label className="field-label" htmlFor="auth-password-confirm">Confirm password</label>
              <input id="auth-password-confirm" type="password" autoComplete="new-password" value={authPasswordConfirm} onChange={(event) => setAuthPasswordConfirm(event.target.value)} required />
            </>}
            {authError && <div className="form-errors" role="alert">{authError}</div>}
            <button className="primary-button auth-submit" type="submit" disabled={authBusy}>
              {authBusy ? "Please wait..." : isSignup ? "Create your account" : "Sign in"}
              <ArrowRight aria-hidden="true" />
            </button>
          </form>
          <p className="auth-switch">
            {isSignup
              ? <>Already one of us? <button type="button" onClick={() => { setAuthMode("login"); setAuthError(""); }}>Sign in</button></>
              : <>New around here? <button type="button" onClick={() => { setAuthMode("signup"); setAuthError(""); }}>Create an account</button></>}
          </p>
        </section>
      </main>
    );
  }

  if (appLocked) {
    return <AppLockScreen onUnlock={unlockApp} onSignOut={signOut} onResetPin={resetAppPin} pinConfigured={appPinConfigured} />;
  }

  return (
    <>
      <main className={`app-shell ${mobilePane === "chat" ? "mobile-chat-open" : ""} ${page !== "chat" ? "mobile-page-open" : ""} ${active ? "has-active-conversation" : ""}`}>
        <nav className="desktop-rail" aria-label="Main navigation">
          <a className="rail-brand" href={import.meta.env.BASE_URL} aria-label="CrushChat home">c</a>
          <button className={`rail-button ${page === "chat" && filter === "all" ? "active" : ""}`} onClick={() => { setPage("chat"); setFilter("all"); }} aria-label="Chats" title="Chats"><MessageSquare aria-hidden="true" /></button>
          <button className={`rail-button ${page === "chat" && filter === "groups" ? "active" : ""}`} onClick={() => { setPage("chat"); showGroups(); }} aria-label="Groups" title="Groups"><UsersRound aria-hidden="true" /></button>
          <button className="rail-button rail-new" onClick={openNewChat} aria-label="New chat" title="New chat"><Plus aria-hidden="true" /></button>
          <button className={`rail-button ${page === "posts" ? "active" : ""}`} onClick={() => setPage("posts")} aria-label="Posts" title="Posts"><Rss aria-hidden="true" /></button>
          <button className={`rail-button ${page === "settings" ? "active" : ""}`} onClick={openSettings} aria-label="Settings" title="Settings"><Settings aria-hidden="true" /></button>
          {(installPrompt || installHint) && <button className="rail-button" onClick={installApp} aria-label="Install CrushChat" title="Install app"><Download aria-hidden="true" /></button>}
          <span className="rail-spacer" />
          <button className="rail-avatar" type="button" onClick={openProfile} aria-label="Open profile" title="Open profile">
            {currentUser.avatar_url && <img src={apiUrl(currentUser.avatar_url)} alt="" />}
            <span>{currentUser.initials}</span>
          </button>
        </nav>
        <aside className="sidebar">
          <div className="brand-row">
            <a className="brand" href={import.meta.env.BASE_URL} aria-label="CrushChat home"><span className="brand-mark">c</span><span>crush<span className="brand-light">chat</span></span></a>
            <div className="brand-actions">
              <button className="icon-button camera-button" onClick={openProfile} aria-label="Open profile" title="Open profile"><Camera aria-hidden="true" /></button>
              <button className="text-button desktop-create" onClick={openNewChat} aria-label="Start a new chat" title="Start a new chat"><Plus aria-hidden="true" /></button>
              <button className="icon-button more-button" onClick={() => setMenuOpen((open) => !open)} aria-label="More chat options" title="More options" aria-haspopup="menu" aria-expanded={menuOpen}><MoreHorizontal aria-hidden="true" /></button>
              {menuOpen && <div className="chat-menu" role="menu" ref={menuRef}>
                <button role="menuitem" onClick={openLockedMessages}><LockKeyhole aria-hidden="true" />Locked messages</button>
                <button role="menuitem" onClick={hideProfile}>{currentUser.is_discoverable ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}{currentUser.is_discoverable ? "Hide profile" : "Show profile"}</button>
                <button role="menuitem" onClick={openSettings}><Settings aria-hidden="true" />Settings</button>
                <button role="menuitem" onClick={markAllRead}><CheckCheck aria-hidden="true" />Mark all read</button>
                <button role="menuitem" onClick={lockApp}><LockKeyhole aria-hidden="true" />Lock app</button>
                {(installPrompt || installHint) && <button role="menuitem" onClick={() => { setMenuOpen(false); installApp(); }}><Download aria-hidden="true" />Install app</button>}
              </div>}
            </div>
          </div>
          <div className="section-heading"><span>Chats</span><button className="text-button mobile-create" onClick={openNewChat} aria-label="Start a new chat" title="Start a new chat"><Plus aria-hidden="true" /></button></div>
          <label className="search-box"><span><Search aria-hidden="true" /></span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search or start a new chat" /></label>
          <div className="filter-tabs" role="tablist">
            <button className={`filter-tab ${filter === "all" ? "active" : ""}`} onClick={() => setFilter("all")}>All <span>{conversations.length}</span></button>
            <button className={`filter-tab ${filter === "groups" ? "active" : ""}`} onClick={() => setFilter("groups")}>Groups</button>
          </div>
          <nav className="conversation-list" aria-label="Conversations">
            {visibleConversations.length
              ? visibleConversations.map(renderConversation)
              : <div className="empty-list">{query ? "No conversations match that search." : filter === "groups" ? "Your groups will show up here." : "Your conversations will show up here. Start with a hello."}</div>}
          </nav>
          <div className="sidebar-bottom">
            <div className="sidebar-note"><span className="note-spark"><Sparkles aria-hidden="true" /></span><span>Little moments make<br />the best conversations.</span></div>
            {(installPrompt || installHint) && <button className="install-app-button" type="button" onClick={installApp}><Download aria-hidden="true" />Install app</button>}
            <button className="logout-button" type="button" onClick={signOut}><LogOut aria-hidden="true" />Sign out</button>
          </div>
        </aside>

        <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
          <button className={page === "chat" && filter === "all" ? "active" : ""} onClick={() => { setPage("chat"); setFilter("all"); setMobilePane("chats"); }}><span><MessageSquare aria-hidden="true" /></span>Chats</button>
          <button className={page === "chat" && filter === "groups" ? "active" : ""} onClick={() => { setPage("chat"); showGroups(); }}><span><UsersRound aria-hidden="true" /></span>Groups</button>
          <button onClick={openNewChat}><span><Plus aria-hidden="true" /></span>New chat</button>
          <button className={page === "posts" ? "active" : ""} onClick={() => setPage("posts")}><span><Rss aria-hidden="true" /></span>Posts</button>
          <button className={page === "settings" ? "active" : ""} onClick={openSettings}><span><Settings aria-hidden="true" /></span>Settings</button>
        </nav>

        <section className="main-panel">
          {page === "posts" ? (
            <PostsPage currentUser={currentUser} onMessage={startDirect} />
          ) : page === "settings" && settingsData ? (
            <SettingsPage
              settings={settingsData}
              inviteLink={`${window.location.origin}${window.location.pathname}`}
              onBack={() => setPage("chat")}
              onUpdateSettings={updateSettings}
              onChangeUsername={changeUsername}
              onChangePassword={changePassword}
              appPinSet={appPinConfigured}
              onSaveAppPin={saveAppPin}
              onCloseAccount={closeAccount}
              onDeleteAccount={deleteAccount}
            />
          ) : page === "profile" && settingsData ? (
            <ProfilePage
              settings={settingsData}
              onUpdateSettings={updateSettings}
              onUploadPhoto={uploadProfilePhoto}
            />
          ) : page === "locked" ? (
            <LockedMessagesPage
              items={lockedMessages}
              onBack={() => setPage("chat")}
              onUnlock={unlockMessage}
              onOpenConversation={(conversationId) => {
                const conversation = conversations.find((item) => item.id === conversationId);
                setPage("chat");
                if (conversation) selectConversation(conversation);
              }}
            />
          ) : (
          <>
          <header className="topbar">
            <div className="breadcrumb">Your space <span>/</span> <b>{active?.title || "Messages"}</b></div>
            <div className="topbar-right"><span className="secure-label"><ShieldCheck aria-hidden="true" /> A little more personal</span><button className="avatar avatar-small avatar-lilac profile-avatar-button" type="button" onClick={openProfile} aria-label="Open profile" title="Open profile">{currentUser.avatar_url && <img src={apiUrl(currentUser.avatar_url)} alt="" />}<span>{currentUser.initials}</span></button></div>
          </header>

          {!active ? (
            <section className="welcome-state">
              <div className="welcome-art" aria-hidden="true"><div className="art-orbit orbit-one" /><div className="art-orbit orbit-two" /><Heart className="art-heart" /><Sparkles className="art-star star-one" /><Sparkles className="art-star star-two" /><span className="art-dot" /></div>
              <p className="eyebrow">A space for your people</p>
              <h1>Good chats start<br />with <em>hello.</em></h1>
              <p className="welcome-copy">Catch up, share a little something, or just say hi.<br />Your next favorite conversation is one message away.</p>
              <button className="primary-button" onClick={openNewChat}><Plus aria-hidden="true" /> Start a conversation</button>
              <div className="welcome-foot"><Sparkles aria-hidden="true" /> Your people are just a message away</div>
            </section>
          ) : (
            <section className="chat-view">
              <header className="chat-header">
                <div className="chat-person"><button className="icon-button mobile-back" onClick={() => setMobilePane("chats")} aria-label="Back to chats"><ArrowLeft aria-hidden="true" /></button><div className={`avatar avatar-chat ${active.is_group ? "group-avatar" : ""}`}>{active.initials}</div><div><h2>{active.title}</h2><p>{active.subtitle}</p></div></div>
                {chatSearchOpen && <label className="chat-header-search"><Search aria-hidden="true" /><input type="search" value={chatSearchQuery} onChange={(event) => setChatSearchQuery(event.target.value)} placeholder="Search this chat" autoFocus /></label>}
                <div className="chat-header-actions">
                  <button className="icon-button" onClick={() => { setChatSearchOpen((open) => !open); setChatSearchQuery(""); }} aria-label={chatSearchOpen ? "Close message search" : "Search messages"} title={chatSearchOpen ? "Close search" : "Search messages"}><Search aria-hidden="true" /></button>
                  <button className="icon-button" onClick={() => setChatMenuOpen((open) => !open)} aria-label="More conversation options" title="More options" aria-haspopup="menu" aria-expanded={chatMenuOpen}><MoreHorizontal aria-hidden="true" /></button>
                  {chatMenuOpen && <div className="chat-menu chat-header-menu" role="menu">
                    <button role="menuitem" onClick={() => { setChatMenuOpen(false); openProfile(); }}><UserRound aria-hidden="true" />Open profile</button>
                    <button role="menuitem" onClick={() => { setChatMenuOpen(false); markAllRead(); }}><CheckCheck aria-hidden="true" />Mark all read</button>
                  </div>}
                </div>
              </header>
              <div className="messages-area">
                <div className="message-intro"><Sparkles className="intro-icon" aria-hidden="true" /><p>{chatSearchQuery.trim() ? `${visibleMessages.length} matching message${visibleMessages.length === 1 ? "" : "s"}` : messages.length ? "A little space for your conversation." : "This is the beginning of something good."}</p></div>
                <Virtuoso
                  ref={virtuosoRef}
                  className="message-virtual-list"
                  listClassName="message-list"
                  style={{ height: "100%", flex: 1 }}
                  data={visibleMessages}
                  computeItemKey={(index, message) => message.client_id || message.id}
                  initialTopMostItemIndex={Math.max(0, messages.length - 1)}
                  atBottomThreshold={100}
                  atBottomStateChange={(atBottom) => { isAtBottomRef.current = atBottom; }}
                  itemContent={(index, message) => (
                    <article id={`message-${message.id}`} className={`message-row ${message.mine ? "mine" : ""} ${active.is_group ? "group-message" : ""} ${message.send_status ? `message-row-${message.send_status}` : ""}`} key={message.client_id || message.id}>
                      {!message.mine && <span className="avatar message-avatar" title={message.sender.name} aria-label={`${message.sender.name}'s profile`}>
                        {message.sender.avatar_url && <img src={apiUrl(message.sender.avatar_url)} alt="" onError={(event) => { event.currentTarget.hidden = true; event.currentTarget.nextElementSibling.hidden = false; }} />}
                        <span hidden={Boolean(message.sender.avatar_url)}>{(message.sender.name?.trim()?.[0] || "?").toUpperCase()}</span>
                      </span>}
                      <div
                        className="message-content"
                        onTouchStart={(event) => startMessageTouch(event, message)}
                        onTouchMove={moveMessageTouch}
                        onTouchEnd={(event) => endMessageTouch(message, event)}
                        onTouchCancel={cancelMessageTouch}
                        onClickCapture={suppressGestureClick}
                      >
                        {mobileReactionFor === message.id && <div className="mobile-reaction-bar" role="toolbar" aria-label="React to message">
                          {REACTIONS.map((emoji) => <button key={emoji} type="button" aria-label={`React ${emoji}`} onClick={() => { toggleReaction(message.id, emoji); setMobileReactionFor(null); }}>{emoji}</button>)}
                          <button type="button" aria-label="Reply to message" onClick={() => { setReply(message); setMobileReactionFor(null); }}><Reply aria-hidden="true" /></button>
                        </div>}
                        <div className="message-meta">{(message.mine || active.is_group) && <strong>{message.mine ? "You" : message.sender.name}</strong>}<time>{shortTime(message.created_at)}</time>{message.send_status && <span className="message-send-status" role="status" title={message.send_error}>{message.send_status === "sending" ? "Sending…" : <>Not sent · <button type="button" onClick={() => uploadOutgoingMessage(message.client_id)}>Retry</button></>}</span>}</div>
                        {message.is_deleted_for_everyone ? (
                          <div className="deleted-message"><Trash2 aria-hidden="true" /><span>{message.mine ? "You deleted this message" : "This message was deleted"}</span></div>
                        ) : (
                          <>
                            <div className={`message-bubble message-bubble-message ${isImageOnlyMessage(message) ? "message-bubble-images-only" : ""}`}>
                              {message.reply && <>
                                <button className="message-reply" onClick={() => scrollToMessage(message.reply.id)} title="Jump to replied message">
                                  <strong>{message.reply.sender}</strong>
                                  <span>{message.reply.text || (message.reply.view_once ? "View-once media" : "Attachment")}</span>
                                </button>
                                {message.locked
                                  ? <div className="locked-message-bubble"><LockKeyhole aria-hidden="true" /><span>This message is locked</span></div>
                                  : message.text && <div className="message-reply-text">{message.text}</div>}
                              </>}
                              {!message.reply && (message.locked
                                ? <div className="locked-message-bubble"><LockKeyhole aria-hidden="true" /><span>This message is locked</span></div>
                                : message.text)}
                              {!message.locked && message.view_once && <div className="view-once-card">
                                <span className="view-once-icon">{message.view_once_media_type === "video" ? <Video aria-hidden="true" /> : <Image aria-hidden="true" />}</span>
                                <span className="view-once-copy"><strong>View-once {message.view_once_media_type}</strong><small>{message.mine ? "Sent to this chat" : message.view_once_opened ? "Already opened" : "Disappears after you open it"}</small></span>
                                {!message.mine && message.view_once_available && <button className="view-once-open" onClick={() => openViewOnce(message.id)}><Eye aria-hidden="true" />Open</button>}
                              </div>}
                              {!message.locked && !message.view_once && (
                                (message.attachments?.length
                                  ? message.attachments
                                  : message.attachment
                                    ? [{
                                      url: message.attachment,
                                      name: message.attachment_name,
                                      content_type: message.attachment_content_type,
                                      preview: message.attachment_preview,
                                    }]
                                    : []
                                ).map((attachment) => (
                                  <MessageAttachmentView
                                    key={attachment.id ?? attachment.url}
                                    attachment={attachment}
                                    voiceNote={message.is_voice_note}
                                    userId={currentUser.id}
                                    conversationId={active.id}
                                    onImagePreview={setImagePreview}
                                    onDocumentPreview={setDocumentPreview}
                                    onDownload={downloadAttachment}
                                  />
                                ))
                              )}
                              <MessageStatusTicks message={message} />
                            </div>
                            {message.reactions.length > 0 && <div className="message-reactions">{message.reactions.map((reaction) => <button className={`reaction-chip ${reaction.mine ? "mine" : ""}`} key={reaction.emoji} onClick={() => toggleReaction(message.id, reaction.emoji)}>{reaction.emoji} {reaction.count}</button>)}</div>}
                          </>
                        )}
                        {!message.is_deleted_for_everyone && !message.client_id && <div className="message-actions">
                          <button className="message-action" onClick={() => setReply(message)}><Reply aria-hidden="true" />Reply</button>
                          <button className="message-action lock-action" onClick={() => toggleMessageLock(message.id)}>{message.locked ? <Eye aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}{message.locked ? "Unlock" : "Lock"}</button>
                          <div className="reaction-picker">{REACTIONS.map((emoji) => <button className="message-action" key={emoji} aria-label={`React ${emoji}`} onClick={() => toggleReaction(message.id, emoji)}>{emoji}</button>)}</div>
                          <button className="message-action delete-action" onClick={() => setDeletePrompt({ id: message.id, mine: message.mine })} aria-label="Delete message"><Trash2 aria-hidden="true" />Delete</button>
                        </div>}
                      </div>
                    </article>
                  )}
                />
              </div>
              <div className="composer-wrap">
                {reply && <div className="reply-preview"><Reply aria-hidden="true" /><div><strong>Replying to {reply.mine ? "your message" : reply.sender.name}</strong><p>{reply.text || (reply.view_once ? "View-once media" : "Attachment")}</p></div><button className="icon-button" onClick={() => setReply(null)} aria-label="Cancel reply"><X aria-hidden="true" /></button></div>}
                {(files.length > 0 || voiceBlob) && <div className="file-preview">
                  <div className="file-preview-list">
                    {files.map((selectedFile, index) => {
                      const fileDetails = {
                        attachment_content_type: selectedFile.type,
                        attachment_name: selectedFile.name,
                      };
                      const previewUrl = filePreviewUrls[index];
                      const isImage = selectedFile.type.startsWith("image/");
                      const isVideo = selectedFile.type.startsWith("video/");
                      const isPdf = isPdfAttachment(fileDetails);
                      const isDocx = isDocxAttachment(fileDetails);
                      return (
                        <div className="file-preview-item" key={`${selectedFile.name}-${selectedFile.lastModified}-${index}`}>
                          {previewUrl && isVideo
                            ? <video className="file-preview-media" src={previewUrl} muted playsInline />
                            : previewUrl && isImage
                              ? <img className="file-preview-media" src={previewUrl} alt={`Preview of ${isImage ? "CrushChat image" : selectedFile.name}`} />
                              : <File className="file-preview-file-icon" aria-hidden="true" />}
                          <span className="file-preview-name" title={isImage ? "CrushChat image" : selectedFile.name}>{isImage ? "CrushChat image" : selectedFile.name}</span>
                          {(isPdf || isDocx) && <button type="button" className="file-preview-action" disabled={!previewUrl} onClick={() => setDocumentPreview({
                            url: previewUrl,
                            name: selectedFile.name,
                            type: isDocx ? "docx" : "pdf",
                            file: isDocx ? selectedFile : undefined,
                          })}><Eye aria-hidden="true" />Preview</button>}
                          <button type="button" className="file-preview-remove" onClick={() => { setFiles((current) => current.filter((_, selectedIndex) => selectedIndex !== index)); setViewOnce(false); }} aria-label={`Remove ${isImage ? "CrushChat image" : selectedFile.name}`}><X aria-hidden="true" /></button>
                        </div>
                      );
                    })}
                    {voiceBlob && <div className="file-preview-item">
                      <Mic aria-hidden="true" />
                      <span className="file-preview-name">Voice note ready to send</span>
                      <button type="button" className="file-preview-remove" onClick={() => setVoiceBlob(null)} aria-label="Remove voice note"><X aria-hidden="true" /></button>
                    </div>}
                  </div>
                  {files.length > 0 && <div className="file-preview-footer">
                    <label className="view-once-toggle" title={viewOnceEligible ? "This photo or video can be opened once per recipient" : files.length > 1 ? "View once is available for one photo or video at a time" : "View once supports photos and videos only"}><input type="checkbox" checked={viewOnce} disabled={!viewOnceEligible} onChange={(event) => setViewOnce(event.target.checked)} /><Eye aria-hidden="true" /><span>View once</span></label>
                    <span>{files.length}/10 files · {(files.reduce((size, selectedFile) => size + selectedFile.size, 0) / (1024 * 1024)).toFixed(1)} MB / 25 MB</span>
                  </div>}
                </div>}
                <form className="composer" onSubmit={sendMessage}>
                  <input ref={fileInput} type="file" hidden multiple onChange={selectAttachment} />
                  <button type="button" className="composer-action" onClick={() => fileInput.current.click()} aria-label="Attach files" title="Attach up to 10 files (25 MB total)"><Paperclip aria-hidden="true" /></button>
                  <div className="emoji-picker-container" ref={emojiPickerRef}>
                    <button type="button" className="composer-action" onClick={() => setEmojiPickerOpen((open) => !open)} aria-label="Choose emoji" title="Choose emoji" aria-expanded={emojiPickerOpen}><Smile aria-hidden="true" /></button>
                    {emojiPickerOpen && <div className="emoji-picker-popover" role="dialog" aria-label="Emoji picker">
                      <Suspense fallback={<div className="emoji-picker-loading" role="status">Loading emojis...</div>}>
                        <EmojiPicker
                          className="crushchat-emoji-picker"
                          width="100%"
                          height="min(360px, calc(100vh - 160px))"
                          searchPlaceholder="Search emojis by mood or situation..."
                          previewConfig={{ showPreview: false }}
                          onEmojiClick={(emojiData) => insertEmoji(emojiData.emoji)}
                        />
                      </Suspense>
                    </div>}
                  </div>
                  <textarea ref={textarea} rows="1" value={messageText} onChange={(event) => { setMessageText(event.target.value); event.target.style.height = "auto"; event.target.style.height = `${Math.min(event.target.scrollHeight, 120)}px`; }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form.requestSubmit(); } }} placeholder={files.length === 1 ? `Add a message with ${file.name}...` : files.length > 1 ? `Add a message with ${files.length} files...` : "Write something nice..."} aria-label="Message" />
                  <div className="composer-tools"><button type="button" className="composer-action" onClick={toggleRecording} aria-label={recording ? "Stop recording" : "Record a voice note"} title={recording ? "Stop recording" : "Record a voice note"}>{recording ? <Square aria-hidden="true" /> : <Mic aria-hidden="true" />}</button><button className="send-button" type="submit" disabled={!messageText.trim() && !files.length && !voiceBlob} aria-label="Send message" title="Send message"><Send aria-hidden="true" /></button></div>
                </form>
                <div className="composer-hint">Press <kbd>Enter</kbd> to send <span>·</span> <kbd>Shift + Enter</kbd> for a new line</div>
              </div>
            </section>
          )}
          </>
          )}
        </section>
      </main>

      <dialog className="modal" ref={newChatDialog}>
        <form method="dialog" className="modal-close-row"><button className="icon-button" aria-label="Close"><X aria-hidden="true" /></button></form>
        <div className="modal-icon"><MessageSquare aria-hidden="true" /></div><p className="eyebrow">Make someone's day</p><h2>Start a conversation</h2><p className="modal-copy">Find a person by their username and say hello.</p>
        <label className="modal-search"><span><Search aria-hidden="true" /></span><input type="search" value={peopleQuery} onChange={(event) => setPeopleQuery(event.target.value)} placeholder="Search people..." /></label>
        <div className="people-list">
          {visiblePeople.length ? visiblePeople.map((person) => <button className="person-option" key={person.id} onClick={() => startDirect(person.username)}><span className="avatar person-avatar">{person.initials}</span><span className="person-info"><strong>{person.name}</strong><span>@{person.username}</span></span><ArrowRight className="person-arrow" aria-hidden="true" /></button>) : <div className="people-empty">{people.length ? "No people found. Try another name." : "No other people yet—invite them to create an account."}</div>}
        </div>
        <button className="secondary-button group-open" onClick={() => { newChatDialog.current.close(); groupDialog.current.showModal(); }}><Plus aria-hidden="true" />Create a group instead</button>
      </dialog>

      <dialog className="modal group-modal" ref={groupDialog}>
        <form method="dialog" className="modal-close-row"><button className="icon-button" aria-label="Close"><X aria-hidden="true" /></button></form>
        <div className="modal-icon"><UsersRound aria-hidden="true" /></div><p className="eyebrow">Better together</p><h2>Create a group</h2><p className="modal-copy">Give your group a name, then pick your people.</p>
        <form onSubmit={createGroup}><label className="field-label" htmlFor="group-name">Group name</label><input className="text-field" id="group-name" name="name" maxLength="100" placeholder="Sunday catch-up" required /><label className="field-label people-label">Add people</label>
          <div className="people-list group-people-list">{people.length ? people.map((person) => <label className="group-person" key={person.id}><input type="checkbox" name="members" value={person.username} /><span className="avatar person-avatar">{person.initials}</span><span className="person-info"><strong>{person.name}</strong><span>@{person.username}</span></span></label>) : <div className="people-empty">Create another account first to add group members.</div>}</div>
          <button className="primary-button group-submit" type="submit">Create group <ArrowRight aria-hidden="true" /></button>
        </form>
      </dialog>
      <dialog className="modal install-app-modal" ref={installDialog} onClose={() => {
        setInstallPromptOpen(false);
        setInstallPromptDismissed(true);
      }}>
        <form method="dialog" className="modal-close-row"><button className="icon-button" aria-label="Close install prompt"><X aria-hidden="true" /></button></form>
        <div className="modal-icon"><Download aria-hidden="true" /></div>
        <p className="eyebrow">CrushChat, wherever you are</p>
        <h2>Make it feel like an app</h2>
        {installHint ? (
          <div className="install-app-instructions">
            <p>Install CrushChat on your iPhone or iPad for a full-screen experience.</p>
            <ol>
              <li>Tap the <strong>Share</strong> button in Safari.</li>
              <li>Choose <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li>
            </ol>
          </div>
        ) : (
          <>
            <p className="modal-copy">Add CrushChat to your home screen for a full-screen app experience and quicker access to your chats.</p>
            {installPrompt && <button className="primary-button install-app-action" type="button" onClick={installApp}><Download aria-hidden="true" />Install CrushChat</button>}
          </>
        )}
        <form method="dialog"><button className="secondary-button install-app-later" type="submit">Maybe later</button></form>
      </dialog>
      {viewOnceViewer && <div className="view-once-backdrop" onContextMenu={(event) => event.preventDefault()} onDragStart={(event) => event.preventDefault()}>
        <section className="view-once-panel" role="dialog" aria-modal="true" aria-labelledby="view-once-title">
          <button className="icon-button view-once-close" onClick={() => setViewOnceViewer(null)} aria-label="Close view-once media"><X aria-hidden="true" /></button>
          <p className="view-once-title" id="view-once-title">View-once media</p>
          <p className="view-once-note">This media is removed from your chat after viewing. Screenshots and screen recording cannot be blocked by this browser.</p>
          {viewOnceViewer.type.startsWith("video/")
            ? <video className="view-once-media" src={viewOnceViewer.url} controls autoPlay playsInline onContextMenu={(event) => event.preventDefault()} />
            : <img className="view-once-media" src={viewOnceViewer.url} alt="View-once attachment" draggable="false" />}
        </section>
      </div>}
      {imagePreview && <div className="image-preview-backdrop">
        <section className="image-preview-panel" role="dialog" aria-modal="true" aria-label="Image preview">
          <button className="icon-button image-preview-close" onClick={() => setImagePreview(null)} aria-label="Close image preview" autoFocus><X aria-hidden="true" /></button>
          {imagePreview.src.startsWith("blob:")
            ? <img className="image-preview-media" src={imagePreview.src} alt={imagePreview.alt} />
            : <ProtectedAsset className="image-preview-media" src={imagePreview.src} alt={imagePreview.alt} userId={currentUser?.id} conversationId={active?.id} />}
        </section>
      </div>}
      {documentPreview && <div className="document-preview-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setDocumentPreview(null); }}>
        <section className="document-preview-panel" role="dialog" aria-modal="true" aria-label={`Document preview: ${documentPreview.name}`}>
          <header className="document-preview-header">
            <strong title={documentPreview.name}>{documentPreview.name}</strong>
            <button type="button" className="document-preview-download" onClick={() => downloadAttachment(documentPreview.url, documentPreview.name)} aria-label={`Download ${documentPreview.name}`}><Download aria-hidden="true" />Download</button>
            <button className="icon-button document-preview-close" onClick={() => setDocumentPreview(null)} aria-label="Close document preview" autoFocus><X aria-hidden="true" /></button>
          </header>
          {documentPreview.type === "docx"
            ? <div className="document-preview-body">
              {documentPreviewLoading && <p className="document-preview-status" role="status">Preparing document preview...</p>}
              {documentPreviewError && <p className="document-preview-error" role="alert">{documentPreviewError}</p>}
              <div className="document-preview-docx" ref={documentPreviewContent} />
            </div>
            : documentPreview.url.startsWith("blob:")
              ? <iframe className="document-preview-frame" src={documentPreview.url} title={documentPreview.name} />
              : <ProtectedAsset as="iframe" className="document-preview-frame" src={documentPreview.url} title={documentPreview.name} userId={currentUser?.id} conversationId={active?.id} />}
        </section>
      </div>}
      {deletePrompt && <div className="message-action-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setDeletePrompt(null); }}>
        <section className="message-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-message-title">
          <button className="icon-button message-delete-close" onClick={() => setDeletePrompt(null)} aria-label="Cancel delete"><X aria-hidden="true" /></button>
          <h2 id="delete-message-title">Delete message?</h2>
          <p>Delete it just for you, or remove it for everyone in this {active?.is_group ? "group" : "chat"}.</p>
          <div className="delete-options">
            <button onClick={() => confirmDeleteMessage("me")}><Trash2 aria-hidden="true" />Delete for me</button>
            {deletePrompt.mine && <button className="delete-everyone-option" onClick={() => confirmDeleteMessage("everyone")}><Trash2 aria-hidden="true" />Delete for everyone</button>}
          </div>
        </section>
      </div>}
      <div className={`toast ${toast ? "show" : ""}`} role="status" aria-live="polite">{toast}</div>
    </>
  );
}
