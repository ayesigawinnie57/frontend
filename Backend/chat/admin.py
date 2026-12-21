from django.contrib import admin

from .models import Conversation, Message, Reaction


@admin.register(Conversation)
class ConversationAdmin(admin.ModelAdmin):
    list_display = ("id", "name", "is_group", "updated_at")
    filter_horizontal = ("members",)


@admin.register(Message)
class MessageAdmin(admin.ModelAdmin):
    list_display = ("id", "sender", "conversation", "created_at")
    list_filter = ("is_voice_note", "created_at")


admin.site.register(Reaction)
