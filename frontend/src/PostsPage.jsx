import { useEffect, useRef, useState } from "react";
import {
  CalendarDays,
  Download,
  Image as ImageIcon,
  MapPin,
  MessageCircle,
  Repeat2,
  Send,
  Share2,
  ThumbsUp,
  Video,
  X,
} from "lucide-react";
import { apiFetch, apiUrl } from "./api.js";

function PostVideo({ src }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        video.play().catch(() => {});
      } else {
        video.pause();
      }
    }, { threshold: 0.65 });
    observer.observe(video);
    return () => observer.disconnect();
  }, []);

  return <video ref={videoRef} className="post-video" src={src} controls loop muted playsInline preload="metadata" />;
}

export default function PostsPage({ currentUser, onMessage }) {
  const [posts, setPosts] = useState([]);
  const [expanded, setExpanded] = useState(false);
  const [eventOpen, setEventOpen] = useState(false);
  const [eventDetails, setEventDetails] = useState(null);
  const [editingEvent, setEditingEvent] = useState(null);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState([]);
  const [publishing, setPublishing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [notifications, setNotifications] = useState([]);
  const [postNotifications, setPostNotifications] = useState([]);
  const [openComments, setOpenComments] = useState({});
  const [commentTexts, setCommentTexts] = useState({});
  const [repostPost, setRepostPost] = useState(null);
  const [repostNote, setRepostNote] = useState("");
  const [event, setEvent] = useState({
    title: "",
    description: "",
    event_date: "",
    start_time: "",
    end_time: "",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    location: "",
    online_url: "",
    visibility: "public",
  });
  const [cover, setCover] = useState(null);
  const photoInput = useRef(null);
  const videoInput = useRef(null);

  useEffect(() => {
    loadPosts();
    apiFetch("/api/post-notifications/")
      .then(async (response) => response.ok ? response.json() : { notifications: [] })
      .then((data) => setPostNotifications(data.notifications))
      .catch(() => setPostNotifications([]));
    apiFetch("/api/event-notifications/")
      .then(async (response) => response.ok ? response.json() : { notifications: [] })
      .then((data) => setNotifications(data.notifications))
      .catch(() => setNotifications([]));
  }, []);

  async function loadPosts() {
    const response = await apiFetch("/api/posts/");
    if (!response.ok) return;
    setPosts((await response.json()).posts);
  }

  function chooseFiles(changeEvent, kind) {
    const files = [...(changeEvent.target.files || [])];
    const accepted = kind === "photo"
      ? files.filter((file) => file.type.startsWith("image/"))
      : kind === "video"
        ? files.filter((file) => file.type.startsWith("video/"))
        : files;
    setAttachments((current) => [...current, ...accepted].slice(0, 10));
  }

  async function createPost(formEvent) {
    formEvent.preventDefault();
    if (!text.trim() && !attachments.length) return;
    setPublishing(true);
    setFeedback("");
    try {
      const formData = new FormData();
      formData.append("text", text.trim());
      attachments.forEach((file) => formData.append("files", file));
      const response = await apiFetch("/api/posts/", { method: "POST", body: formData });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not publish post.");
      setPosts((current) => [data, ...current]);
      setText("");
      setAttachments([]);
      setExpanded(false);
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setPublishing(false);
    }
  }

  async function createEvent(formEvent) {
    formEvent.preventDefault();
    setPublishing(true);
    setFeedback("");
    try {
      const formData = new FormData();
      Object.entries(event).forEach(([key, value]) => formData.append(key, value));
      if (cover) formData.append("cover", cover);
      const response = await apiFetch("/api/events/", { method: "POST", body: formData });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not publish event.");
      setPosts((current) => [data, ...current]);
      setEventOpen(false);
      setExpanded(false);
      setCover(null);
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setPublishing(false);
    }
  }

  async function toggleLike(postId) {
    const previous = posts.find((post) => post.id === postId);
    if (!previous) return;
    setPosts((current) => current.map((post) => post.id === postId
      ? { ...post, liked: !post.liked, likes: post.likes + (post.liked ? -1 : 1) }
      : post));
    const response = await apiFetch(`/api/posts/${postId}/like/`, { method: "POST" });
    if (response.ok) {
      const updated = await response.json();
      setPosts((current) => current.map((post) => post.id === postId ? updated : post));
    } else {
      setPosts((current) => current.map((post) => post.id === postId ? previous : post));
    }
  }

  async function submitRepost(formEvent) {
    formEvent.preventDefault();
    if (!repostPost) return;
    const formData = new FormData();
    formData.append("note", repostNote);
    const response = await apiFetch(`/api/posts/${repostPost.id}/repost/`, {
      method: "POST",
      body: formData,
    });
    if (response.ok) {
      const updated = await response.json();
      setPosts((current) => current.map((post) => post.id === repostPost.id ? updated : post));
      setRepostPost(null);
      setRepostNote("");
    }
  }

  async function undoRepost(postId) {
    const response = await apiFetch(`/api/posts/${postId}/repost/`, { method: "POST" });
    if (response.ok) {
      const updated = await response.json();
      setPosts((current) => current.map((post) => post.id === postId ? updated : post));
    }
  }

  async function addComment(formEvent, postId) {
    formEvent.preventDefault();
    const comment = (commentTexts[postId] || "").trim();
    if (!comment) return;
    const formData = new FormData();
    formData.append("text", comment);
    const response = await apiFetch(`/api/posts/${postId}/comments/`, {
      method: "POST",
      body: formData,
    });
    if (response.ok) {
      const updated = await response.json();
      setPosts((current) => current.map((post) => post.id === postId ? updated : post));
      setCommentTexts((current) => ({ ...current, [postId]: "" }));
    }
  }

  async function setAttendance(eventId, status) {
    const formData = new FormData();
    formData.append("status", status);
    const response = await apiFetch(`/api/events/${eventId}/attendance/`, {
      method: "POST",
      body: formData,
    });
    if (response.ok) {
      const updated = await response.json();
      setPosts((current) => current.map((post) => post.event?.id === eventId
        ? { ...post, event: updated }
        : post));
      setEventDetails((current) => current?.event?.id === eventId
        ? { ...current, event: updated }
        : current);
    }
  }

  function openEventDetails(post) {
    setEventDetails(post);
  }

  async function saveEventChanges(formEvent) {
    formEvent.preventDefault();
    setPublishing(true);
    setFeedback("");
    try {
      const formData = new FormData();
      Object.entries(editingEvent).forEach(([key, value]) => {
        if (value !== null && value !== undefined) formData.append(key, value);
      });
      if (cover) formData.append("cover", cover);
      const response = await apiFetch(`/api/events/${editingEvent.id}/`, {
        method: "POST",
        body: formData,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not update event.");
      setPosts((current) => current.map((post) => post.event?.id === editingEvent.id
        ? { ...post, event: data }
        : post));
      setEventDetails((current) => current?.event?.id === editingEvent.id
        ? { ...current, event: data }
        : current);
      setEditingEvent(null);
      setCover(null);
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setPublishing(false);
    }
  }

  async function cancelEvent(eventId) {
    const formData = new FormData();
    formData.append("status", "cancelled");
    const response = await apiFetch(`/api/events/${eventId}/`, {
      method: "POST",
      body: formData,
    });
    if (response.ok) {
      const data = await response.json();
      setPosts((current) => current.map((post) => post.event?.id === eventId
        ? { ...post, event: data }
        : post));
      setEventDetails(null);
    }
  }

  async function deleteEvent(eventId) {
    if (!window.confirm("Delete this event permanently?")) return;
    const response = await apiFetch(`/api/events/${eventId}/`, { method: "DELETE" });
    if (response.ok) {
      setPosts((current) => current.filter((post) => post.event?.id !== eventId));
      setEventDetails(null);
    }
  }

  async function downloadPost(post) {
    const response = await apiFetch(`/api/posts/${post.id}/download/`);
    if (!response.ok) return;
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `crushchat-post-${post.id}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function sharePost(post) {
    try {
      const shareData = {
        title: `${post.author} on CrushChat`,
        text: post.text || "Check out this post",
        url: window.location.href,
      };
      let files = [];
      if (post.image) {
        const response = await apiFetch(post.image);
        if (response.ok) {
          const blob = await response.blob();
          const extension = blob.type.split("/")[1]?.split("+")[0] || "jpg";
          files = [new File([blob], `crushchat-post-${post.id}.${extension}`, { type: blob.type })];
        }
      }
      if (navigator.share && (!files.length || navigator.canShare?.({ files }))) {
        await navigator.share(files.length ? { ...shareData, files } : shareData);
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(`${shareData.text}\n${shareData.url}`);
      }
    } catch {
      // Native sharing can be cancelled by the user.
    }
  }

  const avatar = currentUser.avatar_url
    ? <img src={apiUrl(currentUser.avatar_url)} alt={`${currentUser.name || currentUser.username}'s profile`} />
    : <span>{(currentUser.name || currentUser.username || "?").slice(0, 1).toUpperCase()}</span>;

  return (
    <main className="posts-page">
      <header className="posts-header">
        <div><p className="eyebrow">Your community</p><h1>Posts</h1></div>
        {postNotifications.length > 0 && <div className="event-notification"><strong>{postNotifications.length}</strong><span>{postNotifications[0].message}</span></div>}
        {notifications.length > 0 && <div className="event-notification"><strong>{notifications.length}</strong><span>{notifications[0].message}</span></div>}
      </header>
      <div className="posts-content">
        <section className={`post-composer ${expanded ? "expanded" : ""}`}>
          <div className="post-composer-main">
            <span className="avatar post-avatar composer-avatar">{avatar}</span>
            {!expanded ? (
              <button type="button" className="post-trigger" onClick={() => setExpanded(true)}>Start a post...</button>
            ) : (
              <div className="post-editor">
                <div className="post-editor-heading">
                  <strong>{currentUser.name || currentUser.username}</strong>
                  <button type="button" onClick={() => setExpanded(false)} aria-label="Close post editor"><X /></button>
                </div>
                <textarea value={text} onChange={(event) => setText(event.target.value)} maxLength="1000" rows="5" placeholder="What do you want to talk about?" autoFocus />
                {attachments.length > 0 && <div className="post-attachment-previews">
                  {attachments.map((file, index) => <div key={`${file.name}-${index}`}>
                    {file.type.startsWith("image/")
                      ? <img src={URL.createObjectURL(file)} alt={file.name} />
                      : file.type.startsWith("video/")
                        ? <video src={URL.createObjectURL(file)} controls />
                        : <span>{file.name}</span>}
                    <button type="button" onClick={() => setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))} aria-label={`Remove ${file.name}`}><X /></button>
                  </div>)}
                </div>}
                {feedback && <p className="post-feedback" role="alert">{feedback}</p>}
                <div className="post-editor-footer">
                  <div>
                    <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(event) => chooseFiles(event, "photo")} />
                    <input ref={videoInput} type="file" accept="video/*" hidden onChange={(event) => chooseFiles(event, "video")} />
                    <button type="button" onClick={() => photoInput.current?.click()} aria-label="Add photos"><ImageIcon /></button>
                    <button type="button" onClick={() => videoInput.current?.click()} aria-label="Add video"><Video /></button>
                    <button type="button" onClick={() => setEventOpen(true)} aria-label="Create event"><CalendarDays /></button>
                  </div>
                  <button type="button" className="primary-button" onClick={createPost} disabled={publishing || (!text.trim() && !attachments.length)}>{publishing ? "Publishing..." : "Post"}</button>
                </div>
              </div>
            )}
          </div>
          {!expanded && <div className="post-composer-actions">
            <button type="button" onClick={() => { setExpanded(true); setTimeout(() => videoInput.current?.click(), 0); }}><Video aria-hidden="true" /><span>Video</span></button>
            <button type="button" onClick={() => { setExpanded(true); setTimeout(() => photoInput.current?.click(), 0); }}><ImageIcon aria-hidden="true" /><span>Photo</span></button>
            <button type="button" onClick={() => setEventOpen(true)}><CalendarDays aria-hidden="true" /><span>Event</span></button>
            <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(event) => chooseFiles(event, "photo")} />
            <input ref={videoInput} type="file" accept="video/*" hidden onChange={(event) => chooseFiles(event, "video")} />
          </div>}
        </section>

        <div className="post-feed">
          {posts.length ? posts.map((post) => (
            <article className="post-card" key={post.id}>
              <div className="post-author">
                <span className="avatar post-avatar">{post.avatar_url
                  ? <img src={apiUrl(post.avatar_url)} alt="" />
                  : post.author?.slice(0, 1).toUpperCase()}</span>
                <div><strong>{post.author}</strong><span>@{post.username}</span></div>
              </div>
              {post.text && <p className="post-text">{post.text}</p>}
              {post.image && <img className="post-image" src={apiUrl(post.image)} alt="Post attachment" />}
              {post.attachments?.filter((attachment) => attachment.content_type.startsWith("video/")).map((attachment) => <PostVideo key={attachment.id} src={apiUrl(attachment.url)} />)}
              {post.event && <section className="event-card" onClick={() => openEventDetails(post)}>
                {post.event.cover && <img src={apiUrl(post.event.cover)} alt={`${post.event.title} cover`} />}
                <div className="event-card-body">
                  <span className="event-label">Event</span>
                  <h2>{post.event.title}</h2>
                  <p>{post.event.description}</p>
                  <div><CalendarDays /><span>{post.event.event_date} · {post.event.start_time}–{post.event.end_time}</span></div>
                  {post.event.location && <div><MapPin /><span>{post.event.location}</span></div>}
                  <div className="event-attendance"><span>{post.event.interested} interested</span><span>{post.event.going} going</span></div>
                  <div className="event-attendance-actions">
                    <button type="button" onClick={() => setAttendance(post.event.id, "interested")}>Interested</button>
                    <button type="button" onClick={() => setAttendance(post.event.id, "going")}>Going</button>
                    {post.event.my_status && <button type="button" onClick={() => setAttendance(post.event.id, "")}>Cancel</button>}
                  </div>
                  {post.event.online_url && <a href={post.event.online_url} target="_blank" rel="noreferrer" onClick={(item) => item.stopPropagation()}>Join online event</a>}
                </div>
              </section>}
              {(post.like_summary || post.comment_summary) && <div className="post-social-summary">
                {post.like_summary && <span><ThumbsUp />{post.like_summary.name}{post.like_summary.others > 0 ? ` and ${post.like_summary.others} others` : ""} liked this</span>}
                {post.comment_summary && <span>{post.comment_summary.first_name}{post.comment_summary.others > 0 ? ` and ${post.comment_summary.others} others` : ""} commented</span>}
              </div>}
              <div className="post-actions">
                <button type="button" className={post.liked ? "active" : ""} onClick={() => toggleLike(post.id)} aria-label={post.liked ? "Unlike post" : "Like post"}><ThumbsUp />{post.likes}<span className="post-action-label">{post.likes === 1 ? "Like" : "Likes"}</span></button>
                <button type="button" className={post.reposted ? "active" : ""} onClick={() => post.reposted ? undoRepost(post.id) : setRepostPost(post)} aria-label={post.reposted ? "Undo repost" : "Repost"}><Repeat2 />{post.reposts}</button>
                <button type="button" onClick={() => setOpenComments((current) => ({ ...current, [post.id]: !current[post.id] }))} aria-label={openComments[post.id] ? "Hide comments" : "Show comments"} aria-expanded={Boolean(openComments[post.id])}><MessageCircle />{post.comments?.length || 0}<span className="post-action-label">{post.comments?.length === 1 ? "Comment" : "Comments"}</span></button>
                <button type="button" onClick={() => downloadPost(post)}><Download />Download</button>
                <button type="button" onClick={() => sharePost(post)}><Share2 />Share</button>
              </div>
              {openComments[post.id] && <section className="post-comments">
                <div className="post-comments-list">
                  {post.comments?.length ? post.comments.map((comment) => <div className="post-comment" key={comment.id}>
                    <span className="avatar post-avatar">{comment.avatar_url
                      ? <img src={apiUrl(comment.avatar_url)} alt="" />
                      : comment.author?.slice(0, 1).toUpperCase()}</span>
                    <div><strong>{comment.author}</strong><p>{comment.text}</p></div>
                  </div>) : <p className="post-comments-empty">No comments yet.</p>}
                </div>
                <form className="post-comment-form" onSubmit={(formEvent) => addComment(formEvent, post.id)}>
                  <input value={commentTexts[post.id] || ""} onChange={(event) => setCommentTexts((current) => ({ ...current, [post.id]: event.target.value }))} maxLength="2000" placeholder="Write a comment..." aria-label={`Comment on ${post.author}'s post`} />
                  <button type="submit" className="primary-button" disabled={!(commentTexts[post.id] || "").trim()}><Send />Comment</button>
                </form>
              </section>}
            </article>
          )) : <div className="posts-empty"><Repeat2 /><h2>No posts yet</h2><p>Share your first moment above.</p></div>}
        </div>
      </div>

      {repostPost && <div className="post-modal-backdrop" role="presentation" onMouseDown={(item) => item.target === item.currentTarget && setRepostPost(null)}>
        <section className="repost-modal" role="dialog" aria-modal="true" aria-labelledby="repost-title">
          <header><div><p className="eyebrow">Repost</p><h2 id="repost-title">Share this post</h2></div><button type="button" onClick={() => setRepostPost(null)} aria-label="Close repost editor"><X /></button></header>
          <form onSubmit={submitRepost}>
            <textarea value={repostNote} onChange={(event) => setRepostNote(event.target.value)} maxLength="1000" rows="4" placeholder="Add a note (optional)" />
            <div className="repost-preview"><strong>{repostPost.author}</strong><p>{repostPost.text || "Shared post"}</p></div>
            <div className="event-modal-actions"><button type="button" onClick={() => setRepostPost(null)}>Cancel</button><button type="submit" className="primary-button">Repost</button></div>
          </form>
        </section>
      </div>}

      {eventDetails && <div className="post-modal-backdrop" role="presentation" onMouseDown={(item) => item.target === item.currentTarget && setEventDetails(null)}>
        <section className="event-modal event-details-modal" role="dialog" aria-modal="true" aria-labelledby="event-details-title">
          <header><div><p className="eyebrow">Event details</p><h2 id="event-details-title">{eventDetails.event.title}</h2></div><button type="button" onClick={() => setEventDetails(null)} aria-label="Close event details"><X /></button></header>
          <div className="event-details-body">
            {eventDetails.event.cover && <img src={apiUrl(eventDetails.event.cover)} alt={`${eventDetails.event.title} cover`} />}
            <p>{eventDetails.event.description}</p>
            <div><CalendarDays /><span>{eventDetails.event.event_date} · {eventDetails.event.start_time}–{eventDetails.event.end_time} ({eventDetails.event.timezone})</span></div>
            {eventDetails.event.location && <div><MapPin /><span>{eventDetails.event.location}</span></div>}
            {eventDetails.event.online_url && <a href={eventDetails.event.online_url} target="_blank" rel="noreferrer">Join online event</a>}
            <div className="event-attendance"><span>{eventDetails.event.interested} interested</span><span>{eventDetails.event.going} going</span></div>
            <div className="event-attendance-actions">
              <button type="button" onClick={() => setAttendance(eventDetails.event.id, "interested")}>Interested</button>
              <button type="button" onClick={() => setAttendance(eventDetails.event.id, "going")}>Going</button>
              {eventDetails.event.my_status && <button type="button" onClick={() => setAttendance(eventDetails.event.id, "")}>Cancel</button>}
            </div>
            {eventDetails.event.can_manage && <div className="event-management">
              <button type="button" onClick={() => {
                setEditingEvent({ ...eventDetails.event });
                setEventDetails(null);
              }}>Edit event</button>
              <button type="button" onClick={() => cancelEvent(eventDetails.event.id)}>Cancel event</button>
              <button type="button" className="danger-button" onClick={() => deleteEvent(eventDetails.event.id)}>Delete event</button>
            </div>}
          </div>
        </section>
      </div>}

      {editingEvent && <div className="post-modal-backdrop" role="presentation" onMouseDown={(item) => item.target === item.currentTarget && setEditingEvent(null)}>
        <section className="event-modal" role="dialog" aria-modal="true" aria-labelledby="edit-event-title">
          <header><div><p className="eyebrow">Event management</p><h2 id="edit-event-title">Edit event</h2></div><button type="button" onClick={() => setEditingEvent(null)} aria-label="Close event editor"><X /></button></header>
          <form onSubmit={saveEventChanges}>
            <label className="event-cover-field"><span>{cover ? "Change cover image" : "Replace cover image"}</span><input type="file" accept="image/*" onChange={(item) => setCover(item.target.files?.[0] || null)} /><ImageIcon /></label>
            {cover && <img className="event-cover-preview" src={URL.createObjectURL(cover)} alt="Event cover preview" />}
            <label>Event name<input required maxLength="200" value={editingEvent.title} onChange={(item) => setEditingEvent({ ...editingEvent, title: item.target.value })} /></label>
            <label>Description<textarea rows="4" value={editingEvent.description} onChange={(item) => setEditingEvent({ ...editingEvent, description: item.target.value })} /></label>
            <div className="event-form-row"><label>Event date<input required type="date" value={editingEvent.event_date} onChange={(item) => setEditingEvent({ ...editingEvent, event_date: item.target.value })} /></label><label>Start time<input required type="time" value={editingEvent.start_time} onChange={(item) => setEditingEvent({ ...editingEvent, start_time: item.target.value })} /></label><label>End time<input required type="time" value={editingEvent.end_time} onChange={(item) => setEditingEvent({ ...editingEvent, end_time: item.target.value })} /></label></div>
            <label>Location<input value={editingEvent.location} onChange={(item) => setEditingEvent({ ...editingEvent, location: item.target.value })} /></label>
            <label>Online event link<input type="url" value={editingEvent.online_url} onChange={(item) => setEditingEvent({ ...editingEvent, online_url: item.target.value })} /></label>
            <label>Visibility<select value={editingEvent.visibility} onChange={(item) => setEditingEvent({ ...editingEvent, visibility: item.target.value })}><option value="public">Public</option><option value="connections">Connections</option><option value="private">Private</option></select></label>
            {feedback && <p className="post-feedback" role="alert">{feedback}</p>}
            <div className="event-modal-actions"><button type="button" onClick={() => setEditingEvent(null)}>Cancel</button><button type="submit" className="primary-button" disabled={publishing}>{publishing ? "Saving..." : "Save changes"}</button></div>
          </form>
        </section>
      </div>}

      {eventOpen && <div className="post-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setEventOpen(false)}>
        <section className="event-modal" role="dialog" aria-modal="true" aria-labelledby="event-title">
          <header><div><p className="eyebrow">Create a post</p><h2 id="event-title">Create an event</h2></div><button type="button" onClick={() => setEventOpen(false)} aria-label="Close event editor"><X /></button></header>
          <form onSubmit={createEvent}>
            <label className="event-cover-field"><span>{cover ? "Change cover image" : "Add cover image"}</span><input type="file" accept="image/*" onChange={(item) => setCover(item.target.files?.[0] || null)} /><ImageIcon /></label>
            {cover && <img className="event-cover-preview" src={URL.createObjectURL(cover)} alt="Event cover preview" />}
            <label>Event name<input required maxLength="200" value={event.title} onChange={(item) => setEvent({ ...event, title: item.target.value })} placeholder="Enter your event name" /></label>
            <label>Description<textarea rows="4" value={event.description} onChange={(item) => setEvent({ ...event, description: item.target.value })} placeholder="What is this event about?" /></label>
            <div className="event-form-row"><label>Event date<input required type="date" value={event.event_date} onChange={(item) => setEvent({ ...event, event_date: item.target.value })} /></label><label>Start time<input required type="time" value={event.start_time} onChange={(item) => setEvent({ ...event, start_time: item.target.value })} /></label><label>End time<input required type="time" value={event.end_time} onChange={(item) => setEvent({ ...event, end_time: item.target.value })} /></label></div>
            <label>Location<input value={event.location} onChange={(item) => setEvent({ ...event, location: item.target.value })} placeholder="Venue or city" /></label>
            <label>Online event link<input type="url" value={event.online_url} onChange={(item) => setEvent({ ...event, online_url: item.target.value })} placeholder="https://" /></label>
            <label>Visibility<select value={event.visibility} onChange={(item) => setEvent({ ...event, visibility: item.target.value })}><option value="public">Public</option><option value="connections">Connections</option><option value="private">Private</option></select></label>
            {feedback && <p className="post-feedback" role="alert">{feedback}</p>}
            <div className="event-modal-actions"><button type="button" onClick={() => setEventOpen(false)}>Cancel</button><button type="submit" className="primary-button" disabled={publishing}>{publishing ? "Publishing..." : "Publish event"}</button></div>
          </form>
        </section>
      </div>}
    </main>
  );
}
