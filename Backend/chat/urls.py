from django.contrib.auth import views as auth_views
from django.urls import path

from . import views


urlpatterns = [
    path("manifest.webmanifest", views.pwa_manifest, name="pwa-manifest"),
    path("sw.js", views.pwa_service_worker, name="pwa-service-worker"),
    path("", views.home, name="home"),
    path("signup/", views.signup, name="signup"),
    path("login/", views.ReactivatingLoginView.as_view(template_name="auth.html"), name="login"),
    path("logout/", auth_views.LogoutView.as_view(), name="logout"),
    path("api/users/", views.users, name="api-users"),
    path("api/session/", views.session, name="api-session"),
    path("api/auth/login/", views.api_login, name="api-auth-login"),
    path("api/auth/signup/", views.api_signup, name="api-auth-signup"),
    path("api/auth/refresh/", views.api_refresh, name="api-auth-refresh"),
    path("api/auth/logout/", views.api_logout, name="api-auth-logout"),
    path("api/settings/", views.settings, name="api-settings"),
    path("api/settings/update/", views.update_settings, name="api-settings-update"),
    path("api/settings/avatar/", views.update_avatar, name="api-settings-avatar"),
    path("api/posts/", views.posts, name="api-posts"),
    path("api/posts/<int:post_id>/like/", views.toggle_post_like, name="api-post-like"),
    path("api/posts/<int:post_id>/repost/", views.toggle_post_repost, name="api-post-repost"),
    path("api/posts/<int:post_id>/comments/", views.add_post_comment, name="api-post-comments"),
    path("api/post-notifications/", views.post_notifications, name="api-post-notifications"),
    path("api/posts/<int:post_id>/download/", views.download_post, name="api-post-download"),
    path("api/events/", views.events, name="api-events"),
    path("api/events/<int:event_id>/attendance/", views.event_attendance, name="api-event-attendance"),
    path("api/events/<int:event_id>/", views.event_detail, name="api-event-detail"),
    path("api/event-notifications/", views.event_notifications, name="api-event-notifications"),
    path("api/settings/username/", views.change_username, name="api-change-username"),
    path("api/settings/password/", views.change_password, name="api-change-password"),
    path("api/account/close/", views.close_account, name="api-close-account"),
    path("api/account/delete/", views.delete_account, name="api-delete-account"),
    path("api/app/lock/", views.lock_app, name="api-lock-app"),
    path("api/app/unlock/", views.unlock_app, name="api-unlock-app"),
    path("api/conversations/read-all/", views.mark_all_read, name="api-mark-all-read"),
    path("api/locked-messages/", views.locked_messages, name="api-locked-messages"),
    path(
        "api/conversations/sync/",
        views.conversation_sync_states,
        name="api-conversation-sync-states",
    ),
    path("api/conversations/", views.conversations, name="api-conversations"),
    path("api/conversations/direct/", views.create_direct, name="api-create-direct"),
    path("api/conversations/group/", views.create_group, name="api-create-group"),
    path(
        "api/conversations/<int:conversation_id>/messages/",
        views.messages,
        name="api-messages",
    ),
    path(
        "api/conversations/<int:conversation_id>/sync/",
        views.conversation_sync,
        name="api-conversation-sync",
    ),
    path(
        "api/conversations/<int:conversation_id>/messages/send/",
        views.send_message,
        name="api-send-message",
    ),
    path(
        "api/messages/<int:message_id>/react/",
        views.react,
        name="api-react",
    ),
    path(
        "api/messages/<int:message_id>/delete/",
        views.delete_message,
        name="api-delete-message",
    ),
    path(
        "api/messages/<int:message_id>/view-once/",
        views.view_once_attachment,
        name="api-view-once-attachment",
    ),
    path(
        "api/messages/<int:message_id>/lock/",
        views.toggle_message_lock,
        name="api-toggle-message-lock",
    ),
    path(
        "api/messages/<int:message_id>/attachments/<int:attachment_id>/",
        views.attachment,
        name="api-attachment-detail",
    ),
    path(
        "api/messages/<int:message_id>/attachment/",
        views.attachment,
        name="api-attachment",
    ),
]
