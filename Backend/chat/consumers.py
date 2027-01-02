import logging

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.contrib.auth import get_user_model
from django.contrib.auth.models import AnonymousUser
from django.db.models import Max
from django.urls import path
from django.utils.dateparse import parse_datetime
from django.utils.timezone import is_aware
from redis.exceptions import RedisError
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.tokens import AccessToken
from rest_framework_simplejwt.utils import get_md5_hash_password

from .models import Conversation, UserPreferences

logger = logging.getLogger(__name__)


def _user_from_token(token):
    try:
        access_token = AccessToken(token)
        user_id = access_token["user_id"]
    except (TokenError, KeyError):
        return AnonymousUser()
    user = get_user_model()._default_manager.filter(
        pk=user_id, is_active=True
    ).first()
    token_password_hash = access_token.get(api_settings.REVOKE_TOKEN_CLAIM)
    if (
        user
        and token_password_hash
        and token_password_hash != get_md5_hash_password(user.password)
    ):
        return AnonymousUser()
    if user and UserPreferences.objects.filter(user=user, is_closed=True).exists():
        return AnonymousUser()
    return user or AnonymousUser()


class BearerTokenAuthMiddleware:
    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        token = next(
            (
                protocol.removeprefix("bearer.")
                for protocol in scope.get("subprotocols", [])
                if protocol.startswith("bearer.")
            ),
            None,
        )
        user = (
            await database_sync_to_async(_user_from_token)(token)
            if token
            else AnonymousUser()
        )
        return await self.inner({**scope, "user": user}, receive, send)


@database_sync_to_async
def _conversation_sync_states(user_id):
    rows = (
        Conversation.objects.filter(members__id=user_id)
        .annotate(latest_message_at=Max("messages__created_at"))
        .values("id", "sync_version", "latest_message_at")
    )
    return [
        {
            "id": row["id"],
            "sync_version": row["sync_version"],
            "latest_message_at": (
                row["latest_message_at"].isoformat()
                if row["latest_message_at"]
                else None
            ),
        }
        for row in rows
    ]


@database_sync_to_async
def _is_conversation_member(user_id, conversation_id):
    return Conversation.objects.filter(
        id=conversation_id, members__id=user_id
    ).exists()


class ChatSyncConsumer(AsyncJsonWebsocketConsumer):
    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        except RedisError as error:
            logger.warning(
                "Chat channel layer unavailable; closing socket for retry: %s",
                error,
            )
            if scope["type"] == "websocket":
                try:
                    await send({"type": "websocket.close", "code": 1013})
                except OSError:
                    logger.debug("Chat socket was already closed after the Redis failure.")

    async def connect(self):
        user = self.scope.get("user")
        if not user or not user.is_authenticated:
            await self.close(code=4401)
            return

        self.user = user
        self.group_name = f"chat.user.{user.id}"
        await self.channel_layer.group_add(self.group_name, self.channel_name)
        await self.accept(subprotocol="crushchat")

    async def disconnect(self, close_code):
        if hasattr(self, "group_name"):
            await self.channel_layer.group_discard(
                self.group_name, self.channel_name
            )

    async def auth_revoked(self, event):
        await self.close(code=4401)

    async def receive_json(self, content, **kwargs):
        if not isinstance(content, dict) or content.get("type") != "sync":
            await self.send_json(
                {"type": "error", "message": "Unsupported WebSocket event."}
            )
            return
        last_synced_at = content.get("last_synced_at")
        sync_states = await _conversation_sync_states(self.user.id)
        parsed_cursor = (
            parse_datetime(last_synced_at)
            if isinstance(last_synced_at, str)
            else None
        )
        missed_conversation_ids = []
        if parsed_cursor and is_aware(parsed_cursor):
            for state in sync_states:
                latest_message_at = (
                    parse_datetime(state["latest_message_at"])
                    if state["latest_message_at"]
                    else None
                )
                if (
                    latest_message_at
                    and is_aware(latest_message_at)
                    and latest_message_at > parsed_cursor
                ):
                    missed_conversation_ids.append(state["id"])
        await self.send_json(
            {
                "type": "sync",
                "last_synced_at": (
                    last_synced_at if isinstance(last_synced_at, str) else None
                ),
                "conversations": sync_states,
                "missed_conversation_ids": missed_conversation_ids,
            }
        )

    async def conversation_updated(self, event):
        conversation_id = event["conversation_id"]
        if not await _is_conversation_member(self.user.id, conversation_id):
            return
        await self.send_json(
            {
                "type": "conversation.updated",
                "conversation_id": conversation_id,
                "sync_version": event["sync_version"],
            }
        )


websocket_urlpatterns = [
    path("ws/chat/", ChatSyncConsumer.as_asgi()),
]
