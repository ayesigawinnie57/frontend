import { useEffect, useState } from "react";
import {
  ArrowLeft,
  Copy,
  Eye,
  LockKeyhole,
  ShieldCheck,
  TriangleAlert,
  UserPlus,
  UserRound,
} from "lucide-react";

export default function SettingsPage({
  settings,
  inviteLink,
  onBack,
  onUpdateSettings,
  onChangeUsername,
  onChangePassword,
  appPinSet,
  onSaveAppPin,
  onCloseAccount,
  onDeleteAccount,
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [currentAppPin, setCurrentAppPin] = useState("");
  const [newAppPin, setNewAppPin] = useState("");
  const [confirmAppPin, setConfirmAppPin] = useState("");
  const [appPinConfigured, setAppPinConfigured] = useState(appPinSet);
  const [closePassword, setClosePassword] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [confirmUsername, setConfirmUsername] = useState("");
  const [closeConfirmed, setCloseConfirmed] = useState(false);
  const [showUsernameForm, setShowUsernameForm] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(settings.profile.name);
    setEmail(settings.profile.email || "");
    setUsername(settings.profile.username);
  }, [settings.profile.name, settings.profile.email, settings.profile.username]);

  useEffect(() => {
    setAppPinConfigured(appPinSet);
  }, [appPinSet]);

  async function run(action, successMessage) {
    setBusy(true);
    setFeedback("");
    try {
      await action();
      setFeedback(successMessage);
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile(event) {
    event.preventDefault();
    await run(() => onUpdateSettings({ name, email }), "Profile updated.");
  }

  async function saveUsername(event) {
    event.preventDefault();
    await run(async () => {
      await onChangeUsername({ username, password: currentPassword });
      setCurrentPassword("");
      setShowUsernameForm(false);
    }, "Username updated.");
  }

  async function savePassword(event) {
    event.preventDefault();
    await run(async () => {
      await onChangePassword({
        current_password: currentPassword,
        new_password: newPassword,
        confirm_password: confirmPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    }, "Password changed.");
  }

  async function saveAppPin(event) {
    event.preventDefault();
    if (newAppPin !== confirmAppPin) {
      setFeedback("The new PINs do not match.");
      return;
    }
    await run(async () => {
      await onSaveAppPin({
        pin: newAppPin,
        currentPin: appPinConfigured ? currentAppPin : "",
      });
      setAppPinConfigured(true);
      setCurrentAppPin("");
      setNewAppPin("");
      setConfirmAppPin("");
    }, appPinConfigured ? "App PIN changed on this device." : "App PIN set on this device.");
  }

  async function closeAccount(event) {
    event.preventDefault();
    await run(() => onCloseAccount(closePassword), "");
  }

  async function deleteAccount(event) {
    event.preventDefault();
    await run(() => onDeleteAccount({
      password: deletePassword,
      confirm_username: confirmUsername,
    }), "");
  }

  async function copyInviteLink() {
    try {
      await navigator.clipboard.writeText(inviteLink);
      setFeedback("Invite link copied.");
    } catch {
      setFeedback("Copy is unavailable here. Select and copy the invite link.");
    }
  }

  return (
    <main className="settings-screen">
      <header className="settings-header">
        <button className="icon-button settings-back" onClick={onBack} aria-label="Back to chats"><ArrowLeft aria-hidden="true" /></button>
        <div><p className="eyebrow">Your account</p><h1>Settings</h1></div>
      </header>
      <div className="settings-content">
        <section className="settings-card">
          <div className="settings-card-heading"><span className="settings-icon"><UserRound aria-hidden="true" /></span><div><h2>My profile</h2><p>Your name and contact details.</p></div></div>
          <form className="settings-form" onSubmit={saveProfile}>
            <label className="settings-field"><span>Name</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength="150" required /></label>
            <label className="settings-field"><span>Email</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength="254" placeholder="you@example.com" /></label>
            <div className="settings-field"><span>Username</span><div className="settings-inline"><input value={settings.profile.username} readOnly /><button className="settings-secondary" type="button" onClick={() => setShowUsernameForm((open) => !open)}>Change</button></div></div>
            {showUsernameForm && <div className="settings-subform">
              <label className="settings-field"><span>New username</span><input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required /></label>
              <label className="settings-field"><span>Current password</span><input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" required /></label>
              <button className="settings-secondary" type="button" onClick={saveUsername} disabled={busy}>Save username</button>
            </div>}
            <button className="primary-button settings-submit" type="submit" disabled={busy}>Save profile</button>
          </form>
        </section>

        <section className="settings-card">
          <div className="settings-card-heading"><span className="settings-icon"><Eye aria-hidden="true" /></span><div><h2>Visibility & privacy</h2><p>Choose what other people can see.</p></div></div>
          <label className="settings-toggle"><span><strong>Discoverable profile</strong><small>Let people find you and start a new chat.</small></span><input type="checkbox" checked={settings.privacy.is_discoverable} disabled={busy} onChange={(event) => run(() => onUpdateSettings({ is_discoverable: event.target.checked }), "Visibility updated.")} /></label>
          <label className="settings-toggle"><span><strong>Read receipts</strong><small>Let other participants know when you have read messages.</small></span><input type="checkbox" checked={settings.privacy.read_receipts} disabled={busy} onChange={(event) => run(() => onUpdateSettings({ read_receipts: event.target.checked }), "Privacy updated.")} /></label>
        </section>

        <section className="settings-card">
          <div className="settings-card-heading"><span className="settings-icon"><UserPlus aria-hidden="true" /></span><div><h2>Invite friends</h2><p>Share CrushChat with someone you know.</p></div></div>
          <div className="settings-inline invite-link"><input value={inviteLink} readOnly aria-label="Invite link" /><button className="settings-secondary" type="button" onClick={copyInviteLink}><Copy aria-hidden="true" />Copy link</button></div>
        </section>

        <section className="settings-card">
          <div className="settings-card-heading"><span className="settings-icon"><ShieldCheck aria-hidden="true" /></span><div><h2>Security</h2><p>Keep your account protected.</p></div></div>
          <div className="app-pin-heading"><LockKeyhole aria-hidden="true" /><div><strong>App lock PIN</strong><small>{appPinConfigured ? "A PIN is set for this device." : "Set a PIN before using Lock app."}</small></div></div>
          <p className="app-pin-note">Your six-digit PIN is stored on this device as a salted verifier. It protects the app screen only; it does not replace your account password or secure a browser session someone has already accessed.</p>
          <form className="settings-form app-pin-form" onSubmit={saveAppPin}>
            {appPinConfigured && <label className="settings-field"><span>Current app PIN</span><input type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength="6" value={currentAppPin} onChange={(event) => setCurrentAppPin(event.target.value)} autoComplete="off" required /></label>}
            <label className="settings-field"><span>New six-digit PIN</span><input type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength="6" value={newAppPin} onChange={(event) => setNewAppPin(event.target.value)} autoComplete="new-password" required /></label>
            <label className="settings-field"><span>Confirm new PIN</span><input type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength="6" value={confirmAppPin} onChange={(event) => setConfirmAppPin(event.target.value)} autoComplete="new-password" required /></label>
            <button className="settings-secondary" type="submit" disabled={busy}>{appPinConfigured ? "Change app PIN" : "Set app PIN"}</button>
          </form>
          <form className="settings-form" onSubmit={savePassword}>
            <label className="settings-field"><span>Current password</span><input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" required /></label>
            <label className="settings-field"><span>New password</span><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" required /></label>
            <label className="settings-field"><span>Confirm new password</span><input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" required /></label>
            <button className="settings-secondary" type="submit" disabled={busy}>Change password</button>
          </form>
        </section>

        <section className="settings-card danger-card">
          <div className="settings-card-heading"><span className="settings-icon danger-icon"><TriangleAlert aria-hidden="true" /></span><div><h2>Account actions</h2><p>Close temporarily or permanently delete your account.</p></div></div>
          <form className="settings-danger-form" onSubmit={closeAccount}>
            <div><strong>Close account</strong><small>Sign out and hide your profile. Sign in again to reactivate.</small></div>
            <label className="settings-field"><span>Confirm with your password</span><input type="password" value={closePassword} onChange={(event) => setClosePassword(event.target.value)} autoComplete="current-password" required /></label>
            <label className="confirm-check"><input type="checkbox" checked={closeConfirmed} onChange={(event) => setCloseConfirmed(event.target.checked)} required /><span>I understand my account will be closed until I sign in again.</span></label>
            <button className="danger-button" type="submit" disabled={busy}>Close account</button>
          </form>
          <form className="settings-danger-form delete-form" onSubmit={deleteAccount}>
            <div><strong>Delete account</strong><small>Permanently erase your account, messages, and attachments. This cannot be undone.</small></div>
            <label className="settings-field"><span>Type <b>{settings.profile.username}</b> to confirm</span><input value={confirmUsername} onChange={(event) => setConfirmUsername(event.target.value)} autoComplete="off" required /></label>
            <label className="settings-field"><span>Confirm with your password</span><input type="password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} autoComplete="current-password" required /></label>
            <button className="danger-button" type="submit" disabled={busy}>Delete account permanently</button>
          </form>
        </section>
        {feedback && <p className="settings-feedback" role="status">{feedback}</p>}
      </div>
    </main>
  );
}
