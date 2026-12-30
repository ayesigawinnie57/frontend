import { useEffect, useRef, useState } from "react";
import {
  Download,
  Heart,
  MessageCircle,
  Repeat2,
  Plus,
  Send,
  Share2,
} from "lucide-react";
import { apiFetch, apiUrl } from "./api.js";

export default function PostsPage({ currentUser, onMessage }) {
  const [posts, setPosts] = useState([]);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState([]);
  const imageInput = useRef(null);

  useEffect(() => {
    apiFetch("/api/posts/")
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load posts.");
        const data = await response.json();
        setPosts(data.posts);
      })
      .catch(() => setPosts([]));
  }, []);

  function chooseImage(event) {
    const files = [...(event.target.files || [])].slice(0, 10);
    setAttachments(files);
  }

  async function createPost(event) {
    event.preventDefault();
    if (!text.trim() && !attachments.length) return;
    const formData = new FormData();
    formData.append("text", text.trim());
    attachments.forEach((file) => formData.append("files", file));
    const response = await apiFetch("/api/posts/", { method: "POST", body: formData });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not create post.");
    setPosts((current) => [data, ...current]);
    setText("");
    setAttachments([]);
    if (imageInput.current) imageInput.current.value = "";
  }

  async function toggleLike(postId) {
    const response = await apiFetch(`/api/posts/${postId}/like/`, { method: "POST" });
    if (response.ok) {
      const updated = await response.json();
      setPosts((current) => current.map((post) => post.id === postId ? updated : post));
    }
  }

  async function toggleRepost(postId) {
    const response = await apiFetch(`/api/posts/${postId}/repost/`, { method: "POST" });
    if (response.ok) {
      const updated = await response.json();
      setPosts((current) => current.map((post) => post.id === postId ? updated : post));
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
          files = [new File([blob], `crushchat-post-${post.id}.${extension}`, {
            type: blob.type,
          })];
        }
      }

      const nativeShareData = files.length ? { ...shareData, files } : shareData;
      if (navigator.share && (!files.length || navigator.canShare?.({ files }))) {
        await navigator.share(nativeShareData);
      } else if (post.image) {
        const response = await apiFetch(post.image);
        if (response.ok) {
          const blob = await response.blob();
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = `crushchat-post-${post.id}.${blob.type.split("/")[1] || "jpg"}`;
          link.click();
          URL.revokeObjectURL(url);
        }
      } else {
        await navigator.clipboard.writeText(`${shareData.text}\n${shareData.url}`);
      }
    } catch {
      // Sharing can be cancelled by the user.
    }
  }

  return (
    <main className="posts-page">
      <header className="posts-header">
        <div><p className="eyebrow">Your community</p><h1>Posts</h1></div>
      </header>
      <div className="posts-content">
        <form className="post-composer" onSubmit={createPost}>
          <textarea value={text} onChange={(event) => setText(event.target.value)} maxLength="1000" rows="3" placeholder="Share something with your people..." aria-label="Post text" />
          {attachments.length > 0 && <div className="post-composer-preview"><span>{attachments.length} file{attachments.length === 1 ? "" : "s"} selected</span><button type="button" onClick={() => { setAttachments([]); if (imageInput.current) imageInput.current.value = ""; }} aria-label="Remove post files">Remove</button></div>}
          <div className="post-composer-actions">
            <input ref={imageInput} type="file" multiple onChange={chooseImage} hidden />
            <button type="button" className="settings-secondary" onClick={() => imageInput.current?.click()} aria-label="Add files" title="Add files"><Plus aria-hidden="true" />Add files</button>
            <button type="submit" className="primary-button" disabled={!text.trim() && !attachments.length}><Send aria-hidden="true" />Post</button>
          </div>
        </form>
        <div className="post-feed">
          {posts.length ? posts.map((post) => (
            <article className="post-card" key={post.id}>
              <div className="post-author">
                <span className="avatar post-avatar">{post.author?.slice(0, 1).toUpperCase()}</span>
                <div><strong>{post.author}</strong><span>@{post.username}</span></div>
              </div>
              {post.text && <p className="post-text">{post.text}</p>}
              {post.image && <img className="post-image" src={apiUrl(post.image)} alt="Post attachment" />}
              <div className="post-actions">
                <button type="button" className={post.liked ? "active" : ""} onClick={() => toggleLike(post.id)} aria-label={post.liked ? "Unlike post" : "Like post"}><Heart aria-hidden="true" />{post.likes}</button>
                <button type="button" className={post.reposted ? "active" : ""} onClick={() => toggleRepost(post.id)} aria-label={post.reposted ? "Undo repost" : "Repost"}><Repeat2 aria-hidden="true" />{post.reposts}</button>
                <button type="button" onClick={() => onMessage(post.username)} disabled={post.username === currentUser.username} aria-label="Message post author"><MessageCircle aria-hidden="true" />Message</button>
                <button type="button" onClick={() => downloadPost(post)} aria-label="Download post"><Download aria-hidden="true" />Download</button>
                <button type="button" onClick={() => sharePost(post)} aria-label="Share post"><Share2 aria-hidden="true" />Share</button>
              </div>
            </article>
          )) : <div className="posts-empty"><Repeat2 aria-hidden="true" /><h2>No posts yet</h2><p>Share your first moment above.</p></div>}
        </div>
      </div>
    </main>
  );
}
