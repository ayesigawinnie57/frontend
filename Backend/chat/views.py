import base64
import binascii
import json
import logging
import uuid
import zlib
import zipfile
from xml.etree import ElementTree

from django.contrib.auth import login
from django.contrib.auth import logout
from django.contrib.auth.decorators import login_required
from django.contrib.auth import get_user_model
from django.contrib.auth.forms import AuthenticationForm, SetPasswordForm, UserCreationForm
from django.contrib.auth.views import LoginView
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import transaction
from django.db.models import Count, F, Q
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.http import FileResponse, HttpResponse, JsonResponse
from django.middleware.csrf import get_token
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils.dateparse import parse_datetime
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_POST
from pypdf import PdfReader
from pypdf.errors import PdfReadError
from rest_framework.exceptions import ValidationError as RestValidationError
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken
from redis.exceptions import RedisError

from .models import (
    Conversation,
    ConversationRead,
    Event,
    EventAttendance,
    EventNotification,
    LockedMessage,
    Message,
    MessageAttachment,
    MessageDelivery,
    MessageHiddenForUser,
    MessageViewedBy,
    Post,
    PostAttachment,
    PostComment,
    PostNotification,
    PostLike,
    PostRepost,
    Reaction,
    UserPreferences,
)
from .tokens import NonExpiringRefreshToken, NonExpiringTokenRefreshSerializer


MAX_UPLOAD_SIZE = 25 * 1024 * 1024
MAX_ATTACHMENTS_PER_MESSAGE = 10
logger = logging.getLogger(__name__)
IMAGE_ATTACHMENT_EXTENSIONS = {
    "image/avif": ".avif",
    "image/gif": ".gif",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}
ALLOWED_REACTIONS = {"❤️", "👍", "😂", "😮", "✨"}
VIEW_ONCE_MEDIA_TYPES = {
    "image/avif",
    "image/gif",
    "image/jpeg",
    "image/png",
    "image/webp",
    "video/mp4",
    "video/ogg",
    "video/webm",
}
INLINE_DOCUMENT_TYPES = {"application/pdf", "text/plain"}
DOCX_CONTENT_TYPE = (
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
)
MAX_DOCX_XML_SIZE = 2 * 1024 * 1024
DOCX_PREVIEW_LENGTH = 400
MAX_IMAGE_THUMBNAIL_BYTES = 12 * 1024
IMAGE_THUMBNAIL_PREFIX = "data:image/jpeg;base64,"


def _attachment_preview_text(text):
    text = " ".join(text.split())
    if len(text) > DOCX_PREVIEW_LENGTH:
        excerpt = text[:DOCX_PREVIEW_LENGTH - 1]
        text = f"{excerpt.rsplit(' ', 1)[0] if ' ' in excerpt else excerpt}…"
    return text


def _docx_preview(upload):
    try:
        upload.seek(0)
        with zipfile.ZipFile(upload) as document:
            info = document.getinfo("word/document.xml")
            if info.file_size > MAX_DOCX_XML_SIZE:
                return ""
            with document.open(info) as content:
                xml = content.read(MAX_DOCX_XML_SIZE + 1)
            if len(xml) > MAX_DOCX_XML_SIZE:
                return ""
        root = ElementTree.fromstring(xml)
    except (
        ElementTree.ParseError,
        KeyError,
        NotImplementedError,
        OSError,
        ValueError,
        zipfile.BadZipFile,
        zlib.error,
    ):
        return ""
    finally:
        upload.seek(0)

    namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    paragraphs = (
        "".join(node.text or "" for node in paragraph.iter(f"{namespace}t")).strip()
        for paragraph in root.iter(f"{namespace}p")
    )
    return _attachment_preview_text(" ".join(paragraph for paragraph in paragraphs if paragraph))


def _pdf_preview(upload):
    try:
        upload.seek(0)
        reader = PdfReader(upload, strict=False)
        if reader.is_encrypted:
            return ""
        page_text = []
        for page_number in range(min(len(reader.pages), 2)):
            text = reader.pages[page_number].extract_text()
            if text:
                page_text.append(text)
        return _attachment_preview_text(" ".join(page_text))
    except (EOFError, NotImplementedError, OSError, PdfReadError, ValueError, zlib.error):
        return ""
    finally:
        upload.seek(0)


def _attachment_preview(upload):
    if upload.content_type == "application/pdf":
        return _pdf_preview(upload)
    if (
        upload.content_type == DOCX_CONTENT_TYPE
        or upload.name.lower().endswith(".docx")
    ):
        return _docx_preview(upload)
    return ""


def _image_thumbnail_preview(upload, value):
    if not upload.content_type.startswith("image/"):
        return ""
    if (
        not isinstance(value, str)
        or not value.startswith(IMAGE_THUMBNAIL_PREFIX)
        or len(value) > MAX_IMAGE_THUMBNAIL_BYTES * 2
    ):
        return ""
    try:
        thumbnail = base64.b64decode(
            value[len(IMAGE_THUMBNAIL_PREFIX):],
            validate=True,
        )
    except (binascii.Error, ValueError):
        return ""
    return value if thumbnail and len(thumbnail) <= MAX_IMAGE_THUMBNAIL_BYTES else ""


def home(request):
    if not request.user.is_authenticated:
        return redirect("login")
    return render(request, "chat.html")


def pwa_manifest(request):
    return JsonResponse({
        "name": "CrushChat",
        "short_name": "CrushChat",
        "id": "/",
        "description": "Your people, closer.",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "display_override": ["standalone", "minimal-ui"],
        "orientation": "portrait-primary",
        "background_color": "#f8f7f4",
        "theme_color": "#16a66a",
        "icons": [
            {
                "src": "/static/chat/icons/icon-192.png",
                "sizes": "192x192",
                "type": "image/png",
                "purpose": "any maskable",
            },
            {
                "src": "/static/chat/icons/icon-512.png",
                "sizes": "512x512",
                "type": "image/png",
                "purpose": "any maskable",
            },
            {
                "src": "/static/chat/icons/icon.svg",
                "sizes": "any",
                "type": "image/svg+xml",
                "purpose": "maskable",
            },
        ],
    })


def pwa_service_worker(request):
    content = """
const CACHE_NAME = "crushchat-pwa-v1";
const APP_SHELL = ["/", "/static/chat/app.css", "/static/chat/build/app.js", "/manifest.webmanifest"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws/")) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && url.origin === self.location.origin) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || caches.match("/")))
  );
});
"""
    return HttpResponse(content, content_type="application/javascript")


class ReactivatingLoginView(LoginView):
    def form_valid(self, form):
        user = form.get_user()
        UserPreferences.objects.filter(user=user, is_closed=True).update(is_closed=False)
        return super().form_valid(form)


def signup(request):
    if request.user.is_authenticated:
        return redirect("home")
    form = UserCreationForm(request.POST or None)
    if request.method == "POST" and form.is_valid():
        user = form.save()
        UserPreferences.objects.create(user=user, display_name=user.username)
        login(request, user)
        return redirect("home")
    return render(request, "auth.html", {"form": form, "is_signup": True})


def _json_body(request):
    try:
        data = json.loads(request.body or "{}")
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    return data if isinstance(data, dict) else None


def _token_response(user, status=200):
    refresh = NonExpiringRefreshToken.for_user(user)
    return JsonResponse(
        {
            "access": str(refresh.access_token),
            "refresh": str(refresh),
            "user": _user_payload(user),
        },
        status=status,
    )


@csrf_exempt
@require_POST
def api_login(request):
    data = _json_body(request)
    if data is None:
        return _error("Invalid sign-in request.")
    form = AuthenticationForm(request=request, data=data)
    if not form.is_valid():
        return _error("The username or password is incorrect.", 401)
    user = form.get_user()
    UserPreferences.objects.filter(user=user, is_closed=True).update(is_closed=False)
    return _token_response(user)


@csrf_exempt
@require_POST
def api_signup(request):
    data = _json_body(request)
    if data is None:
        return _error("Invalid sign-up request.")
    form = UserCreationForm(data)
    if not form.is_valid():
        errors = [
            message
            for field_errors in form.errors.get_json_data().values()
            for message in (error["message"] for error in field_errors)
        ]
        return _error(" ".join(errors))
    user = form.save()
    UserPreferences.objects.create(user=user, display_name=user.username)
    return _token_response(user, status=201)


@csrf_exempt
@require_POST
def api_refresh(request):
    data = _json_body(request)
    if data is None or not isinstance(data.get("refresh"), str):
        return _error("A refresh token is required.", 400)
    serializer = NonExpiringTokenRefreshSerializer(data={"refresh": data["refresh"]})
    try:
        serializer.is_valid(raise_exception=True)
    except (RestValidationError, TokenError):
        return _error("Your session expired. Please sign in again.", 401)
    return JsonResponse(serializer.validated_data)


@csrf_exempt
@require_POST
def api_logout(request):
    data = _json_body(request)
    if data and isinstance(data.get("refresh"), str):
        try:
            NonExpiringRefreshToken(data["refresh"]).blacklist()
        except TokenError:
            return JsonResponse({"logged_out": True})
    return JsonResponse({"logged_out": True})


def _close_user_sockets(user_id):
    channel_layer = get_channel_layer()
    if channel_layer is None:
        return
    try:
        async_to_sync(channel_layer.group_send)(
            f"chat.user.{user_id}", {"type": "auth.revoked"}
        )
    except (RedisError, OSError, RuntimeError) as error:
        logger.warning(
            "Could not close active chat sockets after password change for user %s: %s",
            user_id,
            error,
        )


def _error(message, status=400):
    return JsonResponse({"error": message}, status=status)


def _preferences(user):
    preferences, _ = UserPreferences.objects.get_or_create(
        user=user,
        defaults={"display_name": user.get_full_name() or user.username},
    )
    return preferences


def _post_payload(post, user):
    author = _user_payload(post.author)
    comments = list(post.comments.select_related("author").all())
    recent_likes = list(
        post.likes.select_related("user").order_by("-created_at")[:3]
    )
    return {
        "id": post.id,
        "author": author["name"],
        "username": author["username"],
        "avatar_url": author["avatar_url"],
        "text": post.text,
        "image": post.image.url if post.image else "",
        "attachments": [
            {
                "id": attachment.id,
                "name": attachment.name,
                "content_type": attachment.content_type,
                "url": attachment.file.url,
            }
            for attachment in post.attachments.all()
        ],
        "created_at": post.created_at.isoformat(),
        "liked": post.likes.filter(user=user).exists(),
        "likes": post.likes.count(),
        "reposted": post.reposts.filter(user=user).exists(),
        "reposts": post.reposts.count(),
        "repost_note": (
            post.reposts.filter(user=user).values_list("note", flat=True).first() or ""
        ),
        "comments": [
            {
                "id": comment.id,
                "author": _user_payload(comment.author)["name"],
                "username": comment.author.username,
                "avatar_url": _user_payload(comment.author)["avatar_url"],
                "text": comment.text,
                "created_at": comment.created_at.isoformat(),
            }
            for comment in comments
        ],
        "comment_summary": (
            {
                "first_name": comments[-1].author.get_full_name().split()[0]
                if comments[-1].author.get_full_name()
                else comments[-1].author.username,
                "others": max(0, len(comments) - 1),
            }
            if comments
            else None
        ),
        "like_summary": (
            {
                "name": (
                    recent_likes[0].user.get_full_name().split()[0]
                    if recent_likes[0].user.get_full_name()
                    else recent_likes[0].user.username
                ),
                "others": max(0, post.likes.count() - 1),
            }
            if recent_likes
            else None
        ),
        "event": _event_payload(post.event, user) if hasattr(post, "event") else None,
    }


def _event_payload(event, user):
    attendance = event.attendance.all()
    return {
        "id": event.id,
        "title": event.title,
        "description": event.description,
        "cover": event.cover.url if event.cover else "",
        "event_date": event.event_date.isoformat(),
        "start_time": event.start_time.strftime("%H:%M"),
        "end_time": event.end_time.strftime("%H:%M"),
        "timezone": event.timezone,
        "location": event.location,
        "online_url": event.online_url,
        "visibility": event.visibility,
        "status": event.status,
        "interested": attendance.filter(status="interested").count(),
        "going": attendance.filter(status="going").count(),
        "my_status": attendance.filter(user=user).values_list("status", flat=True).first() or "",
        "can_manage": event.post.author_id == user.id,
    }


@login_required
def posts(request):
    if request.method == "GET":
        items = Post.objects.select_related("author").prefetch_related(
            "attachments", "likes", "reposts", "event__attendance"
        )[:100]
        return JsonResponse({"posts": [_post_payload(post, request.user) for post in items]})

    text = request.POST.get("text", "").strip()
    files = request.FILES.getlist("files")
    if not text and not files:
        return _error("Write something or add files.")
    if len(text) > 1000:
        return _error("Posts must be 1000 characters or fewer.")
    if len(files) > 10:
        return _error("Add up to 10 files per post.")
    if sum(file.size for file in files) > 25 * 1024 * 1024:
        return _error("Post files must total 25 MB or less.")
    post = Post.objects.create(author=request.user, text=text)
    for upload in files:
        upload.seek(0)
        PostAttachment.objects.create(
            post=post,
            file=upload,
            name=upload.name,
            content_type=upload.content_type or "",
        )
        if not post.image and (upload.content_type or "").startswith("image/"):
            upload.seek(0)
            post.image.save(upload.name, upload, save=True)
    return JsonResponse(_post_payload(post, request.user), status=201)


@login_required
@require_POST
def toggle_post_like(request, post_id):
    post = get_object_or_404(Post, id=post_id)
    like, created = PostLike.objects.get_or_create(post=post, user=request.user)
    if not created:
        like.delete()
    return JsonResponse(_post_payload(post, request.user))


@login_required
@require_POST
def toggle_post_repost(request, post_id):
    post = get_object_or_404(Post, id=post_id)
    note = request.POST.get("note", "").strip()
    repost, created = PostRepost.objects.get_or_create(
        post=post,
        user=request.user,
        defaults={"note": note},
    )
    if not created:
        if note:
            repost.note = note
            repost.save(update_fields=["note"])
        else:
            repost.delete()
    return JsonResponse(_post_payload(post, request.user))


@login_required
@require_POST
def add_post_comment(request, post_id):
    post = get_object_or_404(Post, id=post_id)
    text = request.POST.get("text", "").strip()
    if not text:
        return _error("Write a comment first.")
    if len(text) > 2000:
        return _error("Comments must be 2000 characters or fewer.")
    PostComment.objects.create(post=post, author=request.user, text=text)
    if post.author_id != request.user.id:
        actor_name = request.user.get_full_name() or request.user.username
        PostNotification.objects.create(
            post=post,
            recipient=post.author,
            actor=request.user,
            kind="comment",
            message=f"{actor_name} commented on your post",
        )
    return JsonResponse(_post_payload(post, request.user))


@login_required
@require_GET
def post_notifications(request):
    items = PostNotification.objects.filter(recipient=request.user).select_related(
        "post", "actor"
    )[:50]
    return JsonResponse({
        "notifications": [
            {
                "id": item.id,
                "post_id": item.post_id,
                "kind": item.kind,
                "message": item.message,
                "is_read": item.is_read,
                "created_at": item.created_at.isoformat(),
            }
            for item in items
        ]
    })


@login_required
def events(request):
    if request.method == "GET":
        items = Event.objects.select_related("post__author").prefetch_related("attendance")[:100]
        return JsonResponse({"events": [_event_payload(event, request.user) for event in items]})

    title = request.POST.get("title", "").strip()
    event_date = request.POST.get("event_date", "")
    start_time = request.POST.get("start_time", "")
    end_time = request.POST.get("end_time", "")
    location = request.POST.get("location", "").strip()
    online_url = request.POST.get("online_url", "").strip()
    if not title or not event_date or not start_time or not end_time:
        return _error("Event name, date, start time and end time are required.")
    if not location and not online_url:
        return _error("Add a physical location or online event link.")
    try:
        post = Post.objects.create(author=request.user, text=request.POST.get("description", "").strip())
        event = Event.objects.create(
            post=post,
            title=title,
            description=request.POST.get("description", "").strip(),
            event_date=event_date,
            start_time=start_time,
            end_time=end_time,
            timezone=request.POST.get("timezone", "UTC"),
            location=location,
            online_url=online_url,
            visibility=request.POST.get("visibility", "public"),
        )
        cover = request.FILES.get("cover")
        if cover:
            event.cover.save(cover.name, cover, save=True)
    except (ValueError, ValidationError):
        return _error("Enter a valid event date and time.")
    return JsonResponse(_post_payload(post, request.user), status=201)


@login_required
@require_POST
def event_attendance(request, event_id):
    event = get_object_or_404(Event, id=event_id)
    status = request.POST.get("status", "").strip()
    if status not in {"interested", "going", ""}:
        return _error("Choose interested, going or cancel.")
    attendance = EventAttendance.objects.filter(event=event, user=request.user).first()
    if not status:
        if attendance:
            attendance.delete()
    elif attendance:
        attendance.status = status
        attendance.save(update_fields=["status", "updated_at"])
    else:
        EventAttendance.objects.create(event=event, user=request.user, status=status)
        if event.post.author_id != request.user.id:
            kind = "attendance"
            message = f"{request.user.get_full_name() or request.user.username} is {status} for {event.title}"
            EventNotification.objects.get_or_create(
                event=event,
                recipient=event.post.author,
                kind=kind,
                defaults={"message": message},
            )
    return JsonResponse(_event_payload(event, request.user))


@login_required
@require_GET
def event_notifications(request):
    items = EventNotification.objects.filter(recipient=request.user).select_related("event")[:50]
    return JsonResponse({
        "notifications": [
            {
                "id": item.id,
                "event_id": item.event_id,
                "kind": item.kind,
                "message": item.message,
                "is_read": item.is_read,
                "created_at": item.created_at.isoformat(),
            }
            for item in items
        ]
    })


@login_required
def event_detail(request, event_id):
    event = get_object_or_404(Event.objects.select_related("post__author"), id=event_id)
    if request.method == "GET":
        return JsonResponse(_event_payload(event, request.user))
    if event.post.author_id != request.user.id:
        return _error("Only the event creator can modify this event.", status=403)
    if request.method == "DELETE":
        event.post.delete()
        return JsonResponse({"deleted": True})

    event.title = request.POST.get("title", event.title).strip() or event.title
    event.description = request.POST.get("description", event.description)
    event.event_date = request.POST.get("event_date", event.event_date)
    event.start_time = request.POST.get("start_time", event.start_time)
    event.end_time = request.POST.get("end_time", event.end_time)
    event.timezone = request.POST.get("timezone", event.timezone)
    event.location = request.POST.get("location", event.location)
    event.online_url = request.POST.get("online_url", event.online_url)
    event.visibility = request.POST.get("visibility", event.visibility)
    event.status = request.POST.get("status", event.status)
    try:
        if event.start_time >= event.end_time:
            return _error("End time must be after start time.")
        event.full_clean()
        cover = request.FILES.get("cover")
        if cover:
            event.cover.save(cover.name, cover, save=False)
        event.save()
        event.post.text = event.description
        event.post.save(update_fields=["text"])
    except (ValueError, ValidationError):
        return _error("Enter valid event details.")
    if event.status == "cancelled":
        recipients = event.attendance.exclude(user=request.user).values_list("user", flat=True)
        for recipient_id in recipients:
            EventNotification.objects.update_or_create(
                event=event,
                recipient_id=recipient_id,
                kind="cancelled",
                defaults={
                    "message": f"{event.title} was cancelled",
                    "is_read": False,
                },
            )
    else:
        recipients = event.attendance.exclude(user=request.user).values_list("user", flat=True)
        for recipient_id in recipients:
            EventNotification.objects.update_or_create(
                event=event,
                recipient_id=recipient_id,
                kind="updated",
                defaults={
                    "message": f"{event.title} was updated",
                    "is_read": False,
                },
            )
    return JsonResponse(_event_payload(event, request.user))


@login_required
@require_GET
def download_post(request, post_id):
    post = get_object_or_404(Post, id=post_id)
    content = f"{post.author.username}\n\n{post.text}"
    response = FileResponse(
        iter([content.encode("utf-8")]),
        as_attachment=True,
        filename=f"crushchat-post-{post.id}.txt",
        content_type="text/plain",
    )
    return response


def _user_payload(user):
    preferences = _preferences(user)
    name = preferences.display_name.strip() or user.get_full_name() or user.username
    return {
        "id": user.id,
        "username": user.username,
        "name": name,
        "email": user.email,
        "initials": "".join(part[0] for part in name.split()[:2]).upper(),
        "avatar_url": preferences.avatar.url if preferences.avatar else "",
        "is_discoverable": preferences.is_discoverable,
        "read_receipts": preferences.read_receipts,
    }


@require_GET
def session(request):
    user = request.user
    if user.is_authenticated and _preferences(user).is_closed:
        logout(request)
        user = request.user
    response = JsonResponse(
        {
            "user": _user_payload(user) if user.is_authenticated else None,
            "csrf_token": get_token(request),
            "locked": bool(request.session.get("app_locked")),
        }
    )
    response["Cache-Control"] = "no-store"
    return response


def _message_payload(message, current_user_id):
    reply = message.reply_to
    deleted_for_everyone = message.is_deleted_for_everyone
    is_locked = LockedMessage.objects.filter(
        message=message, user_id=current_user_id
    ).exists()
    reveal_locked = getattr(message, "reveal_locked", False)
    hidden = is_locked and not reveal_locked
    view_once_opened = (
        message.is_view_once
        and message.sender_id != current_user_id
        and MessageViewedBy.objects.filter(
            message=message, user_id=current_user_id
        ).exists()
    )
    seen_by = 0
    if message.sender_id == current_user_id:
        seen_by = ConversationRead.objects.filter(
            conversation=message.conversation,
            last_read_at__gte=message.created_at,
            user__preferences__read_receipts=True,
        ).exclude(user_id=current_user_id).count()
    delivered_to = getattr(message, "_delivered_to", None)
    if delivered_to is None:
        delivered_to = len(message.deliveries.all())
    delivery_total = getattr(message, "_delivery_total", None)
    if delivery_total is None:
        delivery_total = (
            max(message.conversation.members.count() - 1, 0)
            if message.sender_id == current_user_id
            else 0
        )
    reaction_groups = {}
    for reaction in message.reactions.all():
        group = reaction_groups.setdefault(
            reaction.emoji, {"emoji": reaction.emoji, "count": 0, "user_ids": []}
        )
        group["count"] += 1
        group["user_ids"].append(reaction.user_id)
    reply_deleted = reply and reply.is_deleted_for_everyone
    reply_hidden = reply and (
        MessageHiddenForUser.objects.filter(
            message=reply, user_id=current_user_id
        ).exists()
        or LockedMessage.objects.filter(message=reply, user_id=current_user_id).exists()
    )
    attachment_records = list(message.attachments.all())
    attachment_payloads = []
    if message.attachment:
        attachment_payloads.append(
            {
                "id": None,
                "url": reverse("api-attachment", args=[message.id]),
                "name": message.attachment_name
                or message.attachment.name.rsplit("/", 1)[-1],
                "content_type": message.attachment_content_type,
                "preview": message.attachment_preview,
            }
        )
    attachment_payloads.extend(
        {
            "id": attachment.id,
            "url": reverse(
                "api-attachment-detail", args=[message.id, attachment.id]
            ),
            "name": attachment.name or attachment.file.name.rsplit("/", 1)[-1],
            "content_type": attachment.content_type,
            "preview": attachment.preview,
        }
        for attachment in attachment_records
    )
    if hidden or deleted_for_everyone or message.is_view_once:
        attachment_payloads = []
    first_attachment = attachment_payloads[0] if attachment_payloads else None
    view_once_content_type = (
        attachment_records[0].content_type
        if attachment_records
        else message.attachment_content_type
    )
    return {
        "id": message.id,
        "client_id": (
            str(message.client_id)
            if message.sender_id == current_user_id and message.client_id
            else None
        ),
        "sender": _user_payload(message.sender),
        "created_at": message.created_at.isoformat(),
        "mine": message.sender_id == current_user_id,
        "locked": is_locked,
        "seen_by": seen_by,
        "delivered_to": delivered_to,
        "delivery_total": delivery_total,
        "text": "" if hidden or deleted_for_everyone else message.text,
        "attachment": first_attachment["url"] if first_attachment else None,
        "attachment_name": first_attachment["name"] if first_attachment else None,
        "attachment_content_type": (
            first_attachment["content_type"] if first_attachment else None
        ),
        "attachment_preview": first_attachment["preview"] if first_attachment else "",
        "attachments": attachment_payloads,
        "is_voice_note": message.is_voice_note and not hidden and not deleted_for_everyone,
        "view_once": message.is_view_once and not deleted_for_everyone,
        "view_once_available": (
            message.is_view_once
            and not deleted_for_everyone
            and message.sender_id != current_user_id
            and not view_once_opened
        ),
        "view_once_opened": view_once_opened,
        "view_once_media_type": (
            "video"
            if view_once_content_type.startswith("video/")
            else "image"
        ) if message.is_view_once and not deleted_for_everyone else None,
        "is_deleted_for_everyone": deleted_for_everyone,
        "reply": (
            {
                "id": reply.id,
                "sender": _user_payload(reply.sender)["name"],
                "view_once": reply.is_view_once,
                "text": (
                    "Message deleted" if reply_deleted
                    else "Message unavailable" if reply_hidden
                    else reply.text
                ),
            }
            if reply
            else None
        ),
        "reactions": [
            {
                "emoji": reaction["emoji"],
                "count": reaction["count"],
                "mine": current_user_id in reaction["user_ids"],
            }
            for reaction in reaction_groups.values()
        ],
    }


def _conversation_payload(conversation, user):
    members = list(conversation.members.exclude(id=user.id))
    if conversation.is_group:
        title = conversation.name
        initials = "".join(word[0] for word in title.split()[:2]).upper() or "GC"
        subtitle = f"{conversation.members.count()} members"
    else:
        person = members[0] if members else user
        person_payload = _user_payload(person)
        title = person_payload["name"]
        initials = person_payload["initials"]
        subtitle = "Direct message"
    visible_messages = conversation.messages.exclude(hidden_for_users__user=user)
    last_message = visible_messages.order_by("-created_at").first()
    read_state = ConversationRead.objects.filter(
        conversation=conversation, user=user
    ).first()
    unread_messages = visible_messages.exclude(sender=user)
    if read_state:
        unread_messages = unread_messages.filter(created_at__gt=read_state.last_read_at)
    last_is_locked = last_message and LockedMessage.objects.filter(
        message=last_message, user=user
    ).exists()
    return {
        "id": conversation.id,
        "sync_version": conversation.sync_version,
        "title": title,
        "initials": initials,
        "is_group": conversation.is_group,
        "subtitle": subtitle,
        "members": [_user_payload(member) for member in members],
        "unread_count": unread_messages.count(),
        "message_history_version": conversation.message_history_version,
        "last_message": (
            {
                "text": (
                    "Message deleted"
                    if last_message.is_deleted_for_everyone
                    else "Locked message"
                    if last_is_locked
                    else last_message.text
                    or ("View-once media" if last_message.is_view_once else "Voice note" if last_message.is_voice_note else "Attachment")
                ),
                "created_at": last_message.created_at.isoformat(),
                "sender": last_message.sender.username,
            }
            if last_message
            else None
        ),
    }


def _bump_conversation_sync(conversation_id, message_history=False):
    fields = {"sync_version": F("sync_version") + 1}
    if message_history:
        fields["message_history_version"] = F("message_history_version") + 1
    updated = Conversation.objects.filter(id=conversation_id).update(**fields)
    if updated:
        transaction.on_commit(
            lambda: _publish_conversation_update(conversation_id)
        )


def _publish_conversation_update(conversation_id):
    channel_layer = get_channel_layer()
    conversation = Conversation.objects.filter(id=conversation_id).first()
    if channel_layer is None or conversation is None:
        return
    event = {
        "type": "conversation.updated",
        "conversation_id": conversation_id,
        "sync_version": conversation.sync_version,
    }
    for user_id in conversation.members.values_list("id", flat=True):
        try:
            async_to_sync(channel_layer.group_send)(f"chat.user.{user_id}", event)
        except RedisError:
            logger.exception(
                "Could not publish conversation update for conversation %s",
                conversation_id,
            )


@login_required
@require_GET
def users(request):
    people = get_user_model().objects.exclude(id=request.user.id).filter(
        is_active=True,
        preferences__is_discoverable=True,
        preferences__is_closed=False,
    ).order_by("username")
    return JsonResponse({"users": [_user_payload(person) for person in people]})


@login_required
@require_GET
def conversations(request):
    items = Conversation.objects.filter(members=request.user).distinct()
    return JsonResponse(
        {"conversations": [_conversation_payload(item, request.user) for item in items]}
    )


@login_required
@require_GET
def conversation_sync_states(request):
    states = Conversation.objects.filter(members=request.user).values(
        "id", "sync_version"
    )
    return JsonResponse({"conversations": list(states)})


@login_required
@require_POST
def create_direct(request):
    data = _json_body(request)
    if data is None or not isinstance(data.get("username"), str):
        return _error("Enter a valid username.")
    from django.contrib.auth import get_user_model

    person = get_user_model().objects.filter(
        username=data["username"].strip(), is_active=True
    ).first()
    if not person:
        return _error("That user could not be found.", 404)
    if person == request.user:
        return _error("Choose someone else to start a conversation.")
    conversation = (
        Conversation.objects.filter(is_group=False)
        .annotate(member_count=Count("members", distinct=True))
        .filter(member_count=2, members=request.user)
        .filter(members=person)
        .distinct()
        .first()
    )
    person_preferences = _preferences(person)
    if conversation is None and (
        person_preferences.is_closed or not person_preferences.is_discoverable
    ):
        return _error("That user is not accepting new conversations.", 404)
    if conversation is None:
        conversation = Conversation.objects.create()
        conversation.members.add(request.user, person)
    return JsonResponse({"conversation": _conversation_payload(conversation, request.user)})


@login_required
@require_POST
def create_group(request):
    data = _json_body(request)
    if data is None:
        return _error("Send valid group details.")
    name = data.get("name", "")
    if not isinstance(name, str):
        return _error("Group names must be between 1 and 100 characters.")
    name = name.strip()
    usernames = data.get("usernames", [])
    if not name or len(name) > 100:
        return _error("Group names must be between 1 and 100 characters.")
    if (
        not isinstance(usernames, list)
        or not usernames
        or not all(isinstance(username, str) and username.strip() for username in usernames)
    ):
        return _error("Add at least one other person to the group.")
    from django.contrib.auth import get_user_model

    usernames = list(dict.fromkeys(username.strip() for username in usernames))
    people = list(
        get_user_model().objects.filter(
            username__in=usernames,
            is_active=True,
        ).exclude(id=request.user.id)
    )
    eligible_people = []
    for person in people:
        preferences = _preferences(person)
        if preferences.is_discoverable and not preferences.is_closed:
            eligible_people.append(person)
    people = eligible_people
    if len(people) != len(usernames):
        return _error("One or more members could not be found.")
    conversation = Conversation.objects.create(name=name, is_group=True)
    conversation.members.add(request.user, *people)
    return JsonResponse({"conversation": _conversation_payload(conversation, request.user)}, status=201)


@login_required
@require_GET
def messages(request, conversation_id):
    conversation = get_object_or_404(Conversation, id=conversation_id, members=request.user)
    messages_qs = (
        conversation.messages.select_related("sender", "reply_to", "reply_to__sender")
        .prefetch_related("reactions", "attachments", "deliveries")
        .exclude(hidden_for_users__user=request.user)
        .order_by("created_at", "id")
    )
    is_incremental = False
    requested_history_version = request.GET.get("since_history_version")
    if requested_history_version is not None:
        try:
            requested_history_version = int(requested_history_version)
        except ValueError:
            return _error("Invalid message history version.")
        if requested_history_version < 0:
            return _error("Invalid message history version.")
        after = request.GET.get("after")
        after_id = request.GET.get("after_id")
        if (
            requested_history_version == conversation.message_history_version
            and after
            and after_id is not None
        ):
            try:
                after_id = int(after_id)
            except ValueError:
                return _error("Invalid message cursor.")
            if after_id < 0:
                return _error("Invalid message cursor.")
            after_datetime = parse_datetime(after)
            if not after_datetime or after_id < 1:
                return _error("Invalid message cursor.")
            if timezone.is_naive(after_datetime):
                after_datetime = timezone.make_aware(after_datetime)
            messages_qs = messages_qs.filter(
                Q(created_at__gt=after_datetime)
                | Q(created_at=after_datetime, id__gt=after_id)
            )
            is_incremental = True
    message_records = list(messages_qs)
    latest_message_at = (
        message_records[-1].created_at if message_records else None
    )
    latest_received_at = max(
        (
            message.created_at
            for message in message_records
            if message.sender_id != request.user.id
        ),
        default=None,
    )
    read_state = ConversationRead.objects.filter(
        conversation=conversation, user=request.user
    ).first()
    read_state_changed = bool(
        latest_received_at
        and (read_state is None or read_state.last_read_at < latest_received_at)
    )
    if read_state_changed:
        ConversationRead.objects.update_or_create(
            conversation=conversation,
            user=request.user,
            defaults={"last_read_at": latest_message_at},
        )

    received_message_ids = [
        message.id
        for message in message_records
        if message.sender_id != request.user.id
    ]
    already_delivered_ids = set(
        MessageDelivery.objects.filter(
            user=request.user, message_id__in=received_message_ids
        ).values_list("message_id", flat=True)
    )
    new_delivery_ids = [
        message_id
        for message_id in received_message_ids
        if message_id not in already_delivered_ids
    ]
    if new_delivery_ids:
        MessageDelivery.objects.bulk_create(
            [
                MessageDelivery(message_id=message_id, user=request.user)
                for message_id in new_delivery_ids
            ],
            ignore_conflicts=True,
        )
    if message_records:
        delivered_counts = dict(
            MessageDelivery.objects.filter(message_id__in=[m.id for m in message_records])
            .values("message_id")
            .annotate(total=Count("id"))
            .values_list("message_id", "total")
        )
        delivery_total = max(conversation.members.count() - 1, 0)
        for message in message_records:
            message._delivered_to = delivered_counts.get(message.id, 0)
            message._delivery_total = (
                delivery_total if message.sender_id == request.user.id else 0
            )
    if read_state_changed or new_delivery_ids:
        _bump_conversation_sync(conversation.id)
        conversation.refresh_from_db(fields=["sync_version"])

    payload = []
    for message in message_records:
        reaction_groups = {}
        for reaction in message.reactions.all():
            group = reaction_groups.setdefault(
                reaction.emoji, {"emoji": reaction.emoji, "count": 0, "user_ids": []}
            )
            group["count"] += 1
            group["user_ids"].append(reaction.user_id)
        message.reactions_payload = list(reaction_groups.values())
        payload.append(_message_payload(message, request.user.id))
    return JsonResponse(
        {
            "messages": payload,
            "sync_version": conversation.sync_version,
            "history_version": conversation.message_history_version,
            "is_incremental": is_incremental,
        }
    )


@login_required
@require_GET
def conversation_sync(request, conversation_id):
    conversation = get_object_or_404(
        Conversation.objects.filter(members=request.user),
        id=conversation_id,
    )
    return JsonResponse({"sync_version": conversation.sync_version})


@login_required
@require_POST
def send_message(request, conversation_id):
    conversation = get_object_or_404(Conversation, id=conversation_id, members=request.user)
    client_id = request.POST.get("client_id")
    if client_id:
        try:
            client_id = uuid.UUID(client_id)
        except (AttributeError, TypeError, ValueError):
            return _error("Invalid message identifier.")
    text = request.POST.get("text", "").strip()
    uploads = request.FILES.getlist("files") or request.FILES.getlist("file")
    voice = request.POST.get("is_voice_note") == "true"
    view_once = request.POST.get("is_view_once") == "true"
    if len(uploads) > MAX_ATTACHMENTS_PER_MESSAGE:
        return _error("You can attach up to 10 files to one message.")
    if sum(upload.size for upload in uploads) > MAX_UPLOAD_SIZE:
        return _error("Attachments must total 25 MB or less.")
    if not text and not uploads:
        return _error("Add a message or attach a file.")
    if voice and len(uploads) != 1:
        return _error("Voice notes must contain exactly one audio file.")
    if view_once and (
        len(uploads) != 1
        or voice
        or uploads[0].content_type not in VIEW_ONCE_MEDIA_TYPES
    ):
        return _error("View once is only available for supported photo and video attachments.")
    reply_to_id = request.POST.get("reply_to")
    reply_to = None
    if reply_to_id:
        reply_to = get_object_or_404(Message, id=reply_to_id, conversation=conversation)
        if reply_to.is_deleted_for_everyone or MessageHiddenForUser.objects.filter(
            message=reply_to, user=request.user
        ).exists():
            return _error("That message is no longer available to reply to.", 404)
    image_previews = request.POST.getlist("image_previews")
    previews = [
        _attachment_preview(upload)
        or _image_thumbnail_preview(
            upload,
            image_previews[index] if index < len(image_previews) else "",
        )
        for index, upload in enumerate(uploads)
    ]
    with transaction.atomic():
        if client_id:
            message, created = Message.objects.get_or_create(
                sender=request.user,
                client_id=client_id,
                defaults={
                    "conversation": conversation,
                    "text": text,
                    "reply_to": reply_to,
                    "is_voice_note": voice,
                    "is_view_once": view_once,
                },
            )
            if not created:
                message.reactions_payload = []
                return JsonResponse(
                    {"message": _message_payload(message, request.user.id)}
                )
        else:
            message = Message.objects.create(
                conversation=conversation,
                sender=request.user,
                text=text,
                reply_to=reply_to,
                is_voice_note=voice,
                is_view_once=view_once,
            )
        for upload, preview in zip(uploads, previews):
            attachment_name = upload.name
            if upload.content_type.startswith("image/"):
                extension = IMAGE_ATTACHMENT_EXTENSIONS.get(upload.content_type, ".img")
                attachment_name = f"CrushChat-IMG-{uuid.uuid4().hex[:12]}{extension}"
            MessageAttachment.objects.create(
                message=message,
                file=upload,
                name=attachment_name,
                content_type=upload.content_type or "",
                preview=preview,
            )
        conversation.save(update_fields=["updated_at"])
        _bump_conversation_sync(conversation.id)
    message.reactions_payload = []
    return JsonResponse({"message": _message_payload(message, request.user.id)}, status=201)


@login_required
@require_POST
def react(request, message_id):
    message = get_object_or_404(
        Message.objects.filter(conversation__members=request.user).distinct(), id=message_id
    )
    if MessageHiddenForUser.objects.filter(message=message, user=request.user).exists():
        return _error("This message is no longer available.", 404)
    data = _json_body(request)
    emoji = data.get("emoji") if data else None
    if message.is_deleted_for_everyone:
        return _error("This message has been deleted.", 410)
    if emoji not in ALLOWED_REACTIONS:
        return _error("Choose a supported reaction.")
    reaction, created = Reaction.objects.get_or_create(
        message=message, user=request.user, emoji=emoji
    )
    if not created:
        reaction.delete()
    _bump_conversation_sync(message.conversation_id)
    groups = {}
    for item in message.reactions.all():
        group = groups.setdefault(
            item.emoji, {"emoji": item.emoji, "count": 0, "user_ids": []}
        )
        group["count"] += 1
        group["user_ids"].append(item.user_id)
    message.reactions_payload = list(groups.values())
    return JsonResponse({"message": _message_payload(message, request.user.id)})


@login_required
@require_POST
def delete_message(request, message_id):
    data = _json_body(request)
    if data is None or data.get("scope") not in {"me", "everyone"}:
        return _error("Choose whether to delete this message for you or everyone.")
    message = get_object_or_404(
        Message.objects.filter(conversation__members=request.user).distinct(),
        id=message_id,
    )
    if data["scope"] == "me":
        _, created = MessageHiddenForUser.objects.get_or_create(
            message=message, user=request.user
        )
        LockedMessage.objects.filter(message=message, user=request.user).delete()
        _bump_conversation_sync(message.conversation_id, message_history=created)
        return JsonResponse({"deleted_for": "me"})
    if message.sender_id != request.user.id:
        return _error("Only the sender can delete a message for everyone.", 403)
    if message.is_deleted_for_everyone:
        return _error("This message has already been deleted.", 410)

    with transaction.atomic():
        media_refs = [
            (item.file.storage, item.file.name)
            for item in message.attachments.all()
            if item.file
        ]
        if message.attachment:
            media_refs.append((message.attachment.storage, message.attachment.name))
        message.text = ""
        message.attachment = ""
        message.attachment_name = ""
        message.attachment_content_type = ""
        message.attachment_preview = ""
        message.is_voice_note = False
        message.is_view_once = False
        message.is_deleted_for_everyone = True
        message.save(
            update_fields=[
                "text",
                "attachment",
                "attachment_name",
                "attachment_content_type",
                "attachment_preview",
                "is_voice_note",
                "is_view_once",
                "is_deleted_for_everyone",
            ]
        )
        Reaction.objects.filter(message=message).delete()
        message.attachments.all().delete()
        LockedMessage.objects.filter(message=message).delete()
        MessageViewedBy.objects.filter(message=message).delete()
        for storage, name in media_refs:
            transaction.on_commit(lambda storage=storage, name=name: storage.delete(name))
        _bump_conversation_sync(message.conversation_id, message_history=True)

    return JsonResponse(
        {
            "deleted_for": "everyone",
            "message": _message_payload(message, request.user.id),
        }
    )


@login_required
@require_POST
def view_once_attachment(request, message_id):
    message = get_object_or_404(
        Message.objects.filter(conversation__members=request.user)
        .exclude(hidden_for_users__user=request.user)
        .distinct(),
        id=message_id,
    )
    if message.sender_id == request.user.id:
        return _error("Only recipients can open view-once media.", 403)
    attachment_record = message.attachments.first()
    attachment_file = (
        attachment_record.file if attachment_record else message.attachment
    )
    attachment_name = (
        attachment_record.name
        if attachment_record
        else message.attachment_name
    )
    content_type = (
        attachment_record.content_type
        if attachment_record
        else message.attachment_content_type
    )
    if message.is_deleted_for_everyone or not message.is_view_once or not attachment_file:
        return _error("This view-once media is no longer available.", 410)
    if MessageViewedBy.objects.filter(message=message, user=request.user).exists():
        return _error("This view-once media has already been opened.", 410)
    try:
        media_file = attachment_file.open("rb")
    except OSError:
        return _error("This media file is no longer available.", 404)

    _, created = MessageViewedBy.objects.get_or_create(
        message=message, user=request.user
    )
    if not created:
        media_file.close()
        return _error("This view-once media has already been opened.", 410)
    _bump_conversation_sync(message.conversation_id)

    response = FileResponse(
        media_file,
        as_attachment=False,
        filename=attachment_name or None,
        content_type=content_type or "application/octet-stream",
    )
    response["Cache-Control"] = "private, no-store, max-age=0"
    response["Pragma"] = "no-cache"
    response["X-Content-Type-Options"] = "nosniff"
    return response


@login_required
@require_GET
def attachment(request, message_id, attachment_id=None):
    message = get_object_or_404(
        Message.objects.filter(conversation__members=request.user).distinct(),
        id=message_id,
    )
    if MessageHiddenForUser.objects.filter(message=message, user=request.user).exists():
        return _error("This message is no longer available.", 404)
    if message.is_view_once or message.is_deleted_for_everyone:
        return _error("This attachment is not available here.", 404)
    attachment_record = (
        get_object_or_404(message.attachments, id=attachment_id)
        if attachment_id is not None
        else message.attachments.first()
    )
    attachment_file = (
        attachment_record.file if attachment_record else message.attachment
    )
    if not attachment_file:
        return _error("This message has no attachment.", 404)
    content_type = (
        attachment_record.content_type
        if attachment_record
        else message.attachment_content_type
    ) or "application/octet-stream"
    filename = (
        attachment_record.name or attachment_file.name.rsplit("/", 1)[-1]
        if attachment_record
        else message.attachment_name or attachment_file.name.rsplit("/", 1)[-1]
    )
    is_inline_media = content_type in VIEW_ONCE_MEDIA_TYPES
    is_inline_document = content_type in INLINE_DOCUMENT_TYPES
    force_download = request.GET.get("download") == "1"
    response = FileResponse(
        attachment_file.open("rb"),
        as_attachment=force_download or not (
            message.is_voice_note or is_inline_media or is_inline_document
        ),
        filename=filename,
        content_type=(
            "audio/webm"
            if message.is_voice_note
            else content_type
            if is_inline_media or is_inline_document
            else "application/octet-stream"
        ),
    )
    response["X-Content-Type-Options"] = "nosniff"
    if is_inline_document and not force_download:
        response["X-Frame-Options"] = "SAMEORIGIN"
    return response


@login_required
@require_GET
def settings(request):
    return JsonResponse(_settings_payload(request.user))


def _settings_payload(user):
    preferences = _preferences(user)
    return {
        "profile": {
            "name": preferences.display_name or user.get_full_name() or user.username,
            "email": user.email,
            "username": user.username,
            "avatar_url": preferences.avatar.url if preferences.avatar else "",
        },
        "privacy": {
            "is_discoverable": preferences.is_discoverable,
            "read_receipts": preferences.read_receipts,
        },
    }


@login_required
@require_POST
def update_settings(request):
    data = _json_body(request)
    if data is None:
        return _error("Send valid settings.")
    preferences = _preferences(request.user)
    if any(
        field in data and not isinstance(data[field], bool)
        for field in ("is_discoverable", "read_receipts")
    ):
        return _error("Privacy settings must be on or off.")
    if "name" in data:
        name = data["name"]
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 150:
            return _error("Your name must be between 1 and 150 characters.")
        preferences.display_name = name.strip()
    if "email" in data:
        email = data["email"]
        if not isinstance(email, str) or len(email) > 254:
            return _error("Enter a valid email address.")
        email = email.strip()
        if email:
            try:
                validate_email(email)
            except ValidationError:
                return _error("Enter a valid email address.")
        request.user.email = email
        request.user.save(update_fields=["email"])
    for field in ("is_discoverable", "read_receipts"):
        if field in data:
            setattr(preferences, field, data[field])
    preferences.save()
    return JsonResponse(_settings_payload(request.user))


@login_required
@require_POST
def update_avatar(request):
    upload = request.FILES.get("avatar")
    if not upload:
        return _error("Choose a profile photo to upload.")
    if upload.size > 5 * 1024 * 1024:
        return _error("Profile photos must be 5 MB or smaller.")

    signature = upload.read(12)
    upload.seek(0)
    image_types = {
        "image/jpeg": (".jpg", lambda data: data.startswith(b"\xff\xd8\xff")),
        "image/png": (".png", lambda data: data.startswith(b"\x89PNG\r\n\x1a\n")),
        "image/gif": (".gif", lambda data: data.startswith((b"GIF87a", b"GIF89a"))),
        "image/webp": (".webp", lambda data: data.startswith(b"RIFF") and data[8:12] == b"WEBP"),
    }
    image_type = image_types.get(upload.content_type)
    if not image_type or not image_type[1](signature):
        return _error("Upload a valid JPG, PNG, GIF, or WebP image.")

    preferences = _preferences(request.user)
    old_avatar = preferences.avatar.name
    preferences.avatar.save(f"{uuid.uuid4().hex}{image_type[0]}", upload, save=True)
    if old_avatar:
        preferences.avatar.storage.delete(old_avatar)
    return JsonResponse(_settings_payload(request.user))


@login_required
@require_POST
def change_username(request):
    data = _json_body(request)
    if data is None:
        return _error("Send a username and your current password.")
    username = data.get("username")
    password = data.get("password")
    if not isinstance(username, str) or not isinstance(password, str):
        return _error("Send a username and your current password.")
    if not request.user.check_password(password):
        return _error("Your current password is incorrect.", 403)
    username = username.strip()
    username_field = get_user_model()._meta.get_field("username")
    if len(username) > username_field.max_length:
        return _error("That username is too long.")
    if get_user_model().objects.exclude(id=request.user.id).filter(
        username__iexact=username
    ).exists():
        return _error("That username is already in use.")
    try:
        request.user.username = username_field.clean(username, request.user)
    except ValidationError as error:
        return _error(" ".join(error.messages))
    request.user.save(update_fields=["username"])
    return JsonResponse({"username": request.user.username})


@login_required
@require_POST
def change_password(request):
    data = _json_body(request)
    if data is None or not isinstance(data.get("current_password"), str):
        return _error("Enter your current and new passwords.")
    if not request.user.check_password(data["current_password"]):
        return _error("Your current password is incorrect.", 403)
    form = SetPasswordForm(
        request.user,
        data={
            "new_password1": data.get("new_password"),
            "new_password2": data.get("confirm_password"),
        },
    )
    if not form.is_valid():
        return _error(" ".join(
            error for errors in form.errors.values() for error in errors
        ))
    with transaction.atomic():
        user = form.save()
        for token in OutstandingToken.objects.filter(user=user).iterator():
            BlacklistedToken.objects.get_or_create(token=token)
        logout(request)
        transaction.on_commit(lambda: _close_user_sockets(user.pk))
    return JsonResponse({"updated": True})


@login_required
@require_POST
def close_account(request):
    data = _json_body(request)
    if data is None or not isinstance(data.get("password"), str):
        return _error("Enter your password to close your account.")
    if not request.user.check_password(data["password"]):
        return _error("Your password is incorrect.", 403)
    preferences = _preferences(request.user)
    preferences.is_closed = True
    preferences.save(update_fields=["is_closed"])
    logout(request)
    return JsonResponse({"closed": True})


@login_required
@require_POST
def delete_account(request):
    data = _json_body(request)
    if (
        data is None
        or not isinstance(data.get("password"), str)
        or data.get("confirm_username") != request.user.username
    ):
        return _error("Enter your password and exact username to confirm deletion.")
    user = request.user
    if not user.check_password(data["password"]):
        return _error("Your password is incorrect.", 403)

    direct_conversations = Conversation.objects.filter(
        is_group=False, members=user
    ).annotate(member_count=Count("members", distinct=True)).filter(member_count__lte=2)
    messages_to_delete = Message.objects.filter(
        Q(sender=user) | Q(conversation__in=direct_conversations)
    ).distinct()
    affected_conversations = list(
        Conversation.objects.filter(messages__in=messages_to_delete)
        .distinct()
        .values_list("id", flat=True)
    )
    file_refs = [
        (message.attachment.storage, message.attachment.name)
        for message in messages_to_delete.exclude(attachment="")
    ]
    file_refs.extend(
        (attachment.file.storage, attachment.file.name)
        for attachment in MessageAttachment.objects.filter(
            message__in=messages_to_delete
        ).exclude(file="")
    )

    with transaction.atomic():
        for conversation_id in affected_conversations:
            _bump_conversation_sync(conversation_id)
        messages_to_delete.delete()
        logout(request)
        user.delete()
        Conversation.objects.annotate(member_count=Count("members", distinct=True)).filter(
            Q(member_count=0) | Q(is_group=False, member_count=1)
        ).delete()
        for storage, name in file_refs:
            transaction.on_commit(lambda storage=storage, name=name: storage.delete(name))

    return JsonResponse({"deleted": True})


@login_required
@require_POST
def lock_app(request):
    request.session["app_locked"] = True
    return JsonResponse({"locked": True})


@login_required
@require_POST
def unlock_app(request):
    data = _json_body(request)
    if data is None or not isinstance(data.get("password"), str):
        return _error("Enter your account password to unlock CrushChat.")
    if not request.user.check_password(data["password"]):
        return _error("That password is incorrect.", 403)
    request.session.pop("app_locked", None)
    return JsonResponse({"locked": False})


@login_required
@require_POST
def mark_all_read(request):
    now = timezone.now()
    conversations = Conversation.objects.filter(members=request.user)
    for conversation in conversations:
        ConversationRead.objects.update_or_create(
            conversation=conversation,
            user=request.user,
            defaults={"last_read_at": now},
        )
        _bump_conversation_sync(conversation.id)
    return JsonResponse({"marked_read": conversations.count()})


@login_required
@require_GET
def locked_messages(request):
    locks = LockedMessage.objects.filter(
        user=request.user, message__conversation__members=request.user
    ).exclude(
        message__is_deleted_for_everyone=True
    ).exclude(
        message__hidden_for_users__user=request.user
    ).select_related(
        "message__sender", "message__conversation"
    ).order_by("-created_at")
    result = []
    for lock in locks:
        message = lock.message
        message.reveal_locked = True
        result.append(
            {
                "conversation": {
                    "id": message.conversation_id,
                    "title": _conversation_payload(message.conversation, request.user)["title"],
                },
                "message": _message_payload(message, request.user.id),
            }
        )
    return JsonResponse({"locked_messages": result})


@login_required
@require_POST
def toggle_message_lock(request, message_id):
    message = get_object_or_404(
        Message.objects.filter(conversation__members=request.user).distinct(),
        id=message_id,
    )
    if MessageHiddenForUser.objects.filter(message=message, user=request.user).exists():
        return _error("This message is no longer available.", 404)
    if message.is_deleted_for_everyone:
        return _error("This message has been deleted.", 410)
    lock, created = LockedMessage.objects.get_or_create(
        message=message, user=request.user
    )
    if not created:
        lock.delete()
    _bump_conversation_sync(message.conversation_id)
    return JsonResponse(
        {
            "locked": created,
            "message": _message_payload(message, request.user.id),
        }
    )
