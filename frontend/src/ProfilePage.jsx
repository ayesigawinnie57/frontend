import { useEffect, useRef, useState } from "react";
import { Camera, UserRound } from "lucide-react";
import { apiUrl } from "./api.js";

export default function ProfilePage({ settings, onUpdateSettings, onUploadPhoto }) {
  const [name, setName] = useState(settings.profile.name);
  const [email, setEmail] = useState(settings.profile.email || "");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const photoInput = useRef(null);

  useEffect(() => {
    setName(settings.profile.name);
    setEmail(settings.profile.email || "");
  }, [settings.profile.name, settings.profile.email]);

  async function saveProfile(event) {
    event.preventDefault();
    setBusy(true);
    setFeedback("");
    try {
      await onUpdateSettings({ name, email });
      setFeedback("Profile updated.");
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function changePhoto(event) {
    const file = event.target.files[0];
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/gif", "image/webp"].includes(file.type)) {
      setFeedback("Choose a valid JPG, PNG, GIF, or WebP image.");
      event.target.value = "";
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setFeedback("Profile photos must be 5 MB or smaller.");
      event.target.value = "";
      return;
    }
    setBusy(true);
    setFeedback("");
    try {
      await onUploadPhoto(file);
      setFeedback("Profile photo updated.");
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setBusy(false);
      event.target.value = "";
    }
  }

  return (
    <main className="settings-screen profile-screen">
      <header className="settings-header">
        <div><p className="eyebrow">Your account</p><h1>Your profile</h1></div>
      </header>
      <div className="settings-content">
        <section className="settings-card">
          <div className="settings-card-heading"><span className="settings-icon"><UserRound aria-hidden="true" /></span><div><h2>Profile information</h2><p>Choose how people see and reach you.</p></div></div>
          <div className="profile-photo-row">
            <div className="profile-photo">
              {settings.profile.avatar_url
                ? <img src={apiUrl(settings.profile.avatar_url)} alt="Your profile" />
                : <span>{name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "?"}</span>}
            </div>
            <div className="profile-photo-actions">
              <strong>Profile photo</strong>
              <small>JPG, PNG, GIF, or WebP. Maximum 5 MB.</small>
              <input ref={photoInput} className="profile-photo-input" type="file" accept="image/jpeg,image/png,image/gif,image/webp" onChange={changePhoto} />
              <button className="settings-secondary" type="button" onClick={() => photoInput.current.click()} disabled={busy}><Camera aria-hidden="true" />Change photo</button>
            </div>
          </div>
          <form className="settings-form" onSubmit={saveProfile}>
            <label className="settings-field"><span>Name</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength="150" required /></label>
            <label className="settings-field"><span>Email</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength="254" placeholder="you@example.com" /></label>
            <label className="settings-field"><span>Username</span><input value={settings.profile.username} readOnly /></label>
            <button className="primary-button settings-submit" type="submit" disabled={busy}>Save profile</button>
          </form>
        </section>
        {feedback && <p className="settings-feedback" role="status">{feedback}</p>}
      </div>
    </main>
  );
}
