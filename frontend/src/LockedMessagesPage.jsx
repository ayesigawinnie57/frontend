import { ArrowLeft, LockKeyhole } from "lucide-react";

export default function LockedMessagesPage({ items, onBack, onUnlock, onOpenConversation }) {
  return (
    <main className="settings-screen">
      <header className="settings-header">
        <button className="icon-button settings-back" onClick={onBack} aria-label="Back to chats"><ArrowLeft aria-hidden="true" /></button>
        <div><p className="eyebrow">Private to you</p><h1>Locked messages</h1></div>
      </header>
      <div className="settings-content locked-list">
        <p className="locked-explainer">Only you can see these messages in this folder. They remain part of the original conversation for its other members.</p>
        {items.length ? items.map(({ conversation, message }) => (
          <article className="locked-item" key={message.id}>
            <div className="locked-item-heading"><span className="locked-badge"><LockKeyhole aria-hidden="true" /></span><div><strong>{conversation.title}</strong><time>{new Date(message.created_at).toLocaleString()}</time></div></div>
            <p>{message.text || message.attachment_name || (message.is_voice_note ? "Voice note" : "Attachment")}</p>
            <div className="locked-item-actions"><button className="settings-secondary" onClick={() => onOpenConversation(conversation.id)}>Open chat</button><button className="settings-secondary" onClick={() => onUnlock(message.id)}>Unlock message</button></div>
          </article>
        )) : <div className="locked-empty"><LockKeyhole aria-hidden="true" /><h2>No locked messages yet</h2><p>Lock a message from its message actions to keep it private in this view.</p></div>}
      </div>
    </main>
  );
}
