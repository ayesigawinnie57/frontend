import base64
import io
import json
import os
import tempfile
import zipfile
from urllib.parse import urlencode
from unittest.mock import AsyncMock, patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, SimpleTestCase, TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from channels.testing import WebsocketCommunicator
from asgiref.sync import async_to_sync, sync_to_async
from django.conf import settings
from cloudinary_storage.storage import MediaCloudinaryStorage
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from redis.exceptions import TimeoutError as RedisTimeoutError
from rest_framework_simplejwt.tokens import AccessToken

from asgi import application

from .models import (
    Conversation,
    ConversationRead,
    Message,
    MessageAttachment,
    MessageHiddenForUser,
    MessageViewedBy,
    Reaction,
    UserPreferences,
)
from .consumers import ChatSyncConsumer
from .storage import CloudinaryMediaStorage
from .tokens import NonExpiringRefreshToken
from .views import _bump_conversation_sync


class CloudinaryMediaStorageTests(SimpleTestCase):
    def test_upload_resource_type_is_preserved_for_later_reads(self):
        test_cases = (
            ("image/png", "image"),
            ("video/mp4", "video"),
            ("audio/webm", "video"),
            ("application/pdf", "raw"),
        )
        storage = CloudinaryMediaStorage()

        for content_type, resource_type in test_cases:
            with self.subTest(content_type=content_type):
                filename = "attachment.pdf" if resource_type == "raw" else "attachment"
                upload = SimpleUploadedFile(
                    filename, b"data", content_type=content_type
                )
                public_id = (
                    f"media/__cloudinary__/{resource_type}/chat_uploads/{filename}"
                )
                with patch.object(
                    MediaCloudinaryStorage,
                    "_upload",
                    return_value={"public_id": public_id, "version": 123},
                ) as upload_to_cloudinary:
                    stored_name = storage._save("chat_uploads/attachment", upload)

                self.assertEqual(
                    stored_name,
                    f"{public_id}/{storage.version_marker}/123",
                )
                self.assertEqual(storage._get_resource_type(stored_name), resource_type)
                self.assertEqual(
                    storage._get_resource_type(
                        upload_to_cloudinary.call_args.args[0]
                    ),
                    resource_type,
                )
                if resource_type == "raw":
                    with patch(
                        "chat.storage.cloudinary.utils.private_download_url",
                        return_value="signed-download-url",
                    ) as signed_download:
                        self.assertEqual(
                            storage._get_url(stored_name), "signed-download-url"
                        )
                    self.assertEqual(
                        signed_download.call_args.args,
                        (public_id, "pdf"),
                    )
                else:
                    self.assertIn("/v123/", storage._get_url(stored_name))


class ChatApiTests(TestCase):
    def setUp(self):
        self.media_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.media_directory.cleanup)
        media_settings = override_settings(
            MEDIA_ROOT=self.media_directory.name,
            STORAGES={
                "default": {
                    "BACKEND": "django.core.files.storage.FileSystemStorage",
                },
                "staticfiles": {
                    "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage",
                },
            },
        )
        media_settings.enable()
        self.addCleanup(media_settings.disable)
        user_model = get_user_model()
        self.alice = user_model.objects.create_user(username="alice", password="StrongPass123!")
        self.bob = user_model.objects.create_user(username="bob", password="StrongPass123!")
        self.carol = user_model.objects.create_user(username="carol", password="StrongPass123!")
        self.client.force_login(self.alice)

    def test_token_auth_supports_cors_csrf_and_refresh_rotation(self):
        client = Client(enforce_csrf_checks=True)
        origin = "https://crushchat.majogadgets.com"
        response = client.options(
            "/api/auth/login/",
            HTTP_ORIGIN=origin,
            HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST",
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS="authorization,content-type",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Access-Control-Allow-Origin"], origin)

        response = client.get("/api/users/", HTTP_ORIGIN=origin)
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json()["error"], "Authentication required.")

        response = client.post(
            "/api/auth/login/",
            data='{"username":"alice","password":"StrongPass123!"}',
            content_type="application/json",
            HTTP_ORIGIN=origin,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Access-Control-Allow-Origin"], origin)
        tokens = response.json()
        self.assertNotIn("exp", NonExpiringRefreshToken(tokens["refresh"]).payload)
        self.assertIn("exp", AccessToken(tokens["access"]).payload)

        response = client.post(
            "/api/settings/update/",
            data='{"name":"Alice from Pages"}',
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Bearer {tokens['access']}",
            HTTP_ORIGIN=origin,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["profile"]["name"], "Alice from Pages")

        response = client.post(
            "/api/auth/refresh/",
            data=f'{{"refresh":"{tokens["refresh"]}"}}',
            content_type="application/json",
            HTTP_ORIGIN=origin,
        )
        self.assertEqual(response.status_code, 200)
        refreshed_tokens = response.json()
        self.assertNotEqual(refreshed_tokens["refresh"], tokens["refresh"])
        self.assertNotIn(
            "exp", NonExpiringRefreshToken(refreshed_tokens["refresh"]).payload
        )

        response = client.post(
            "/api/auth/refresh/",
            data=f'{{"refresh":"{tokens["refresh"]}"}}',
            content_type="application/json",
            HTTP_ORIGIN=origin,
        )
        self.assertEqual(response.status_code, 401)

        response = client.post(
            "/api/auth/logout/",
            data=f'{{"refresh":"{refreshed_tokens["refresh"]}"}}',
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Bearer {refreshed_tokens['access']}",
            HTTP_ORIGIN=origin,
        )
        self.assertEqual(response.status_code, 200)

    def test_token_signup_creates_user_and_returns_tokens(self):
        response = Client(enforce_csrf_checks=True).post(
            "/api/auth/signup/",
            data='{"username":"new-user","password1":"StrongPass123!","password2":"StrongPass123!"}',
            content_type="application/json",
            HTTP_ORIGIN="https://crushchat.majogadgets.com",
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["user"]["username"], "new-user")
        self.assertTrue(response.json()["access"])
        self.assertTrue(response.json()["refresh"])
        self.assertTrue(
            UserPreferences.objects.filter(user__username="new-user").exists()
        )

    def test_direct_conversation_is_reused_and_self_chat_is_rejected(self):
        endpoint = "/api/conversations/direct/"
        response = self.client.post(endpoint, data='{"username":"bob"}', content_type="application/json")
        self.assertEqual(response.status_code, 200)
        first_id = response.json()["conversation"]["id"]

        response = self.client.post(endpoint, data='{"username":"bob"}', content_type="application/json")
        self.assertEqual(response.json()["conversation"]["id"], first_id)
        self.assertEqual(Conversation.objects.count(), 1)

        response = self.client.post(endpoint, data='{"username":"alice"}', content_type="application/json")
        self.assertEqual(response.status_code, 400)

    def test_group_creation_requires_valid_members_and_adds_creator(self):
        response = self.client.post(
            "/api/conversations/group/",
            data='{"name":"Weekend crew","usernames":["bob","carol"]}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201)
        group = Conversation.objects.get(pk=response.json()["conversation"]["id"])
        self.assertTrue(group.is_group)
        self.assertEqual(set(group.members.values_list("username", flat=True)), {"alice", "bob", "carol"})

        response = self.client.post(
            "/api/conversations/group/",
            data='{"name":"No members","usernames":[]}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)

    def test_conversation_sync_version_changes_with_message_updates(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        sync_url = f"/api/conversations/{conversation.id}/sync/"

        initial = self.client.get(sync_url)
        self.assertEqual(initial.status_code, 200)
        self.assertEqual(initial.json()["sync_version"], 0)

        sent = self.client.post(
            f"/api/conversations/{conversation.id}/messages/send/",
            {"text": "Sync me"},
        )
        self.assertEqual(sent.status_code, 201)
        message = sent.json()["message"]
        current = self.client.get(sync_url)
        self.assertEqual(current.json()["sync_version"], 1)

        snapshot = self.client.get(
            f"/api/conversations/{conversation.id}/messages/"
        )
        self.assertEqual(snapshot.json()["sync_version"], 1)

        deleted = self.client.post(
            f"/api/messages/{message['id']}/delete/",
            data='{"scope":"everyone"}',
            content_type="application/json",
        )
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get(sync_url).json()["sync_version"], 2)

        self.client.force_login(self.carol)
        self.assertEqual(self.client.get(sync_url).status_code, 404)

    def test_conversation_sync_states_only_include_the_current_users_chats(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)

        response = self.client.get("/api/conversations/sync/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json()["conversations"],
            [{"id": conversation.id, "sync_version": 0}],
        )

        self.client.force_login(self.carol)
        self.assertEqual(
            self.client.get("/api/conversations/sync/").json()["conversations"],
            [],
        )

    def test_message_delivery_and_read_receipts_update_sender_ticks(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        UserPreferences.objects.update_or_create(
            user=self.bob, defaults={"read_receipts": True}
        )
        endpoint = f"/api/conversations/{conversation.id}/messages/"
        sent = self.client.post(
            f"/api/conversations/{conversation.id}/messages/send/",
            {"text": "Track delivery"},
        )
        message_id = sent.json()["message"]["id"]
        self.assertEqual(sent.json()["message"]["delivered_to"], 0)
        self.assertEqual(sent.json()["message"]["delivery_total"], 1)

        self.client.force_login(self.bob)
        received = self.client.get(endpoint)
        self.assertEqual(received.status_code, 200)
        self.assertEqual(received.json()["messages"][0]["delivered_to"], 1)
        self.assertEqual(received.json()["sync_version"], 2)
        self.assertEqual(self.client.get(endpoint).json()["sync_version"], 2)

        self.client.force_login(self.alice)
        sent_snapshot = self.client.get(endpoint).json()["messages"][0]
        self.assertEqual(sent_snapshot["id"], message_id)
        self.assertEqual(sent_snapshot["delivered_to"], 1)
        self.assertEqual(sent_snapshot["seen_by"], 1)

    def test_conversations_endpoint_returns_member_conversations(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)

        response = self.client.get("/api/conversations/")

        self.assertEqual(response.status_code, 200)
        payload = response.json()["conversations"]
        self.assertEqual(len(payload), 1)
        self.assertEqual(payload[0]["id"], conversation.id)
        self.assertEqual(payload[0]["sync_version"], 0)

    def test_retrying_message_with_same_client_id_does_not_duplicate_it(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        endpoint = f"/api/conversations/{conversation.id}/messages/send/"
        payload = {"text": "Only send once", "client_id": "5b1cfd96-e04b-49a5-883d-7ba84db592dd"}

        first = self.client.post(endpoint, payload)
        second = self.client.post(endpoint, payload)

        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.json()["message"]["id"], second.json()["message"]["id"])
        self.assertEqual(Message.objects.filter(conversation=conversation).count(), 1)

    def test_image_upload_stores_a_bounded_client_thumbnail(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        endpoint = f"/api/conversations/{conversation.id}/messages/send/"
        thumbnail = f"data:image/jpeg;base64,{base64.b64encode(b'tiny-preview').decode()}"

        response = self.client.post(
            endpoint,
            {
                "file": SimpleUploadedFile(
                    "photo.jpg",
                    b"image-content",
                    content_type="image/jpeg",
                ),
                "image_previews": [thumbnail],
            },
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(
            response.json()["message"]["attachments"][0]["preview"],
            thumbnail,
        )

        oversized = self.client.post(
            endpoint,
            {
                "file": SimpleUploadedFile(
                    "photo.jpg",
                    b"image-content",
                    content_type="image/jpeg",
                ),
                "image_previews": [
                    "data:image/jpeg;base64," + "A" * (25 * 1024)
                ],
            },
        )
        self.assertEqual(oversized.status_code, 201)
        self.assertEqual(
            oversized.json()["message"]["attachments"][0]["preview"],
            "",
        )

    def test_incremental_message_sync_falls_back_after_history_deletion(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        endpoint = f"/api/conversations/{conversation.id}/messages/"
        send_endpoint = f"/api/conversations/{conversation.id}/messages/send/"
        first = self.client.post(send_endpoint, {"text": "First"})
        first_message = first.json()["message"]

        self.client.post(send_endpoint, {"text": "Second"})
        cursor = "?" + urlencode(
            {
                "since_history_version": 0,
                "after": first_message["created_at"],
                "after_id": first_message["id"],
            }
        )
        incremental = self.client.get(endpoint + cursor)

        self.assertEqual(incremental.status_code, 200)
        self.assertTrue(incremental.json()["is_incremental"])
        self.assertEqual(
            [message["text"] for message in incremental.json()["messages"]],
            ["Second"],
        )
        empty_cursor = self.client.get(
            endpoint + "?since_history_version=0&after=&after_id=0"
        )
        self.assertFalse(empty_cursor.json()["is_incremental"])
        self.assertEqual(len(empty_cursor.json()["messages"]), 2)

        deleted = self.client.post(
            f"/api/messages/{first_message['id']}/delete/",
            json.dumps({"scope": "everyone"}),
            content_type="application/json",
        )
        self.assertEqual(deleted.status_code, 200)
        after_deletion = self.client.get(endpoint + cursor)

        self.assertEqual(after_deletion.status_code, 200)
        self.assertFalse(after_deletion.json()["is_incremental"])
        self.assertEqual(after_deletion.json()["history_version"], 1)
        self.assertEqual(len(after_deletion.json()["messages"]), 2)
        self.assertEqual(after_deletion.json()["messages"][0]["text"], "")

    def test_messages_support_replies_attachments_and_toggle_reactions(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        endpoint = f"/api/conversations/{conversation.id}/messages/send/"
        original = self.client.post(endpoint, {"text": "Hey there!"})
        self.assertEqual(original.status_code, 201)
        original_message = original.json()["message"]
        reply = self.client.post(endpoint, {"text": "Hello!", "reply_to": original_message["id"]})
        self.assertEqual(reply.status_code, 201)
        self.assertEqual(reply.json()["message"]["reply"]["id"], original_message["id"])
        self.assertEqual(reply.json()["message"]["reply"]["sender"], "alice")

        upload = SimpleUploadedFile("hello.txt", b"hello", content_type="text/plain")
        attached = self.client.post(endpoint, {"file": upload})
        self.assertEqual(attached.status_code, 201)
        self.assertEqual(attached.json()["message"]["attachment_name"], "hello.txt")
        self.assertEqual(
            [item["name"] for item in attached.json()["message"]["attachments"]],
            ["hello.txt"],
        )
        self.assertEqual(
            attached.json()["message"]["attachment_content_type"], "text/plain"
        )

        image = SimpleUploadedFile(
            "private-photo-name.png",
            b"\x89PNG\r\n\x1a\nimage",
            content_type="image/png",
        )
        attached_image = self.client.post(endpoint, {"file": image})
        self.assertEqual(attached_image.status_code, 201)
        image_name = attached_image.json()["message"]["attachments"][0]["name"]
        self.assertRegex(image_name, r"^CrushChat-IMG-[a-f0-9]{12}\.png$")
        self.assertNotIn("private-photo-name", image_name)
        attachment_url = attached.json()["message"]["attachment"]
        document_preview = self.client.get(attachment_url)
        self.assertEqual(document_preview.status_code, 200)
        self.assertEqual(document_preview["Content-Type"], "text/plain")
        self.assertIn("inline", document_preview["Content-Disposition"])
        self.assertEqual(document_preview["X-Frame-Options"], "SAMEORIGIN")
        document_preview.close()
        download = self.client.get(f"{attachment_url}?download=1")
        self.assertEqual(download.status_code, 200)
        self.assertIn("attachment", download["Content-Disposition"])
        download.close()

        pdf_writer = PdfWriter()
        pdf_page = pdf_writer.add_blank_page(width=200, height=200)
        font = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
                NameObject("/Encoding"): NameObject("/WinAnsiEncoding"),
            }
        )
        font_reference = pdf_writer._add_object(font)
        pdf_page[NameObject("/Resources")] = DictionaryObject(
            {
                NameObject("/Font"): DictionaryObject(
                    {NameObject("/F1"): font_reference}
                )
            }
        )
        pdf_content_stream = DecodedStreamObject()
        pdf_content_stream.set_data(
            b"BT /F1 12 Tf 10 100 Td (Project status report) Tj ET"
        )
        pdf_page[NameObject("/Contents")] = pdf_writer._add_object(pdf_content_stream)
        pdf_content = io.BytesIO()
        pdf_writer.write(pdf_content)
        pdf = SimpleUploadedFile(
            "guide.pdf", pdf_content.getvalue(), content_type="application/pdf"
        )
        attached_pdf = self.client.post(
            endpoint, {"file": pdf, "text": "Please review the attached report."}
        )
        pdf_message = attached_pdf.json()["message"]
        self.assertEqual(pdf_message["text"], "Please review the attached report.")
        self.assertEqual(pdf_message["attachment_preview"], "Project status report")
        pdf_url = pdf_message["attachment"]
        pdf_preview = self.client.get(pdf_url)
        self.assertEqual(pdf_preview.status_code, 200)
        self.assertEqual(pdf_preview["Content-Type"], "application/pdf")
        self.assertIn("inline", pdf_preview["Content-Disposition"])
        pdf_preview.close()

        docx_content = io.BytesIO()
        with zipfile.ZipFile(docx_content, "w") as document:
            document.writestr(
                "word/document.xml",
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                "<w:body><w:p><w:r><w:t>Meeting notes: project timeline and next steps.</w:t>"
                "</w:r></w:p></w:body></w:document>",
            )
        docx = SimpleUploadedFile(
            "meeting.docx",
            docx_content.getvalue(),
            content_type=(
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            ),
        )
        attached_docx = self.client.post(endpoint, {"file": docx})
        docx_message = attached_docx.json()["message"]
        self.assertEqual(
            docx_message["attachment_preview"],
            "Meeting notes: project timeline and next steps.",
        )

        self.client.force_login(self.carol)
        self.assertEqual(self.client.get(attachment_url).status_code, 404)
        self.client.force_login(self.alice)

        image = SimpleUploadedFile(
            "photo.png",
            b"\x89PNG\r\n\x1a\n" + b"\x00" * 4,
            content_type="image/png",
        )
        attached_image = self.client.post(endpoint, {"file": image})
        image_message = attached_image.json()["message"]
        self.assertEqual(
            image_message["attachment_content_type"], "image/png"
        )
        image_response = self.client.get(image_message["attachment"])
        self.assertEqual(image_response.status_code, 200)
        self.assertEqual(image_response["Content-Type"], "image/png")
        self.assertIn("inline", image_response["Content-Disposition"])
        image_response.close()

        reaction_url = f"/api/messages/{original_message['id']}/react/"
        reaction = self.client.post(
            reaction_url, data='{"emoji":"❤️"}', content_type="application/json"
        )
        self.assertEqual(reaction.json()["message"]["reactions"][0]["count"], 1)
        self.client.post(reaction_url, data='{"emoji":"❤️"}', content_type="application/json")
        self.assertEqual(Reaction.objects.count(), 0)

    def test_attachment_storage_path_can_exceed_default_file_field_length(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        filename = f"{'a' * 120}.txt"
        upload = SimpleUploadedFile(filename, b"content", content_type="text/plain")

        response = self.client.post(
            f"/api/conversations/{conversation.id}/messages/send/",
            {"file": upload},
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["message"]["attachment_name"], filename)

    def test_message_supports_multiple_attachments_and_cleans_them_up_on_delete(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        endpoint = f"/api/conversations/{conversation.id}/messages/send/"
        uploads = [
            SimpleUploadedFile(
                "first.txt", b"first", content_type="text/plain"
            ),
            SimpleUploadedFile(
                "second.txt", b"second", content_type="text/plain"
            ),
        ]

        response = self.client.post(endpoint, {"files": uploads})

        self.assertEqual(response.status_code, 201)
        message = response.json()["message"]
        self.assertEqual(len(message["attachments"]), 2)
        self.assertEqual(message["attachment"], message["attachments"][0]["url"])
        self.assertEqual(
            [attachment["name"] for attachment in message["attachments"]],
            ["first.txt", "second.txt"],
        )
        attachment_paths = []
        for attachment, content in zip(message["attachments"], (b"first", b"second")):
            downloaded = self.client.get(attachment["url"])
            self.assertEqual(downloaded.status_code, 200)
            self.assertEqual(b"".join(downloaded.streaming_content), content)
            downloaded.close()
            attachment_paths.append(
                MessageAttachment.objects.get(id=attachment["id"]).file.path
            )

        with self.captureOnCommitCallbacks(execute=True):
            deleted = self.client.post(
                f"/api/messages/{message['id']}/delete/",
                data='{"scope":"everyone"}',
                content_type="application/json",
            )

        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json()["message"]["attachments"], [])
        self.assertTrue(all(not os.path.exists(path) for path in attachment_paths))

    def test_multi_attachment_upload_limits_and_view_once_restriction(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        endpoint = f"/api/conversations/{conversation.id}/messages/send/"
        too_many_files = [
            SimpleUploadedFile(f"{index}.txt", b"x", content_type="text/plain")
            for index in range(11)
        ]
        response = self.client.post(endpoint, {"files": too_many_files})
        self.assertEqual(response.status_code, 400)
        self.assertIn("up to 10", response.json()["error"])

        with patch("chat.views.MAX_UPLOAD_SIZE", 5):
            response = self.client.post(
                endpoint,
                {
                    "files": [
                        SimpleUploadedFile("one.txt", b"123", content_type="text/plain"),
                        SimpleUploadedFile("two.txt", b"456", content_type="text/plain"),
                    ]
                },
            )
        self.assertEqual(response.status_code, 400)
        self.assertIn("total 25 MB", response.json()["error"])

        response = self.client.post(
            endpoint,
            {
                "files": [
                    SimpleUploadedFile("one.png", b"one", content_type="image/png"),
                    SimpleUploadedFile("two.png", b"two", content_type="image/png"),
                ],
                "is_view_once": "true",
            },
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("View once", response.json()["error"])
        self.assertFalse(Message.objects.filter(conversation=conversation).exists())

    def test_conversation_membership_is_required_to_read_messages(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.bob, self.carol)
        response = self.client.get(f"/api/conversations/{conversation.id}/messages/")
        self.assertEqual(response.status_code, 404)

    def test_authenticated_home_renders_chat_interface(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, 'id="root"')
        self.assertContains(response, "/static/chat/build/app.js")

    def test_session_endpoint_returns_current_user_and_csrf_token(self):
        response = self.client.get("/api/session/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["user"]["username"], "alice")
        self.assertTrue(response.json()["csrf_token"])
        self.assertIn("csrftoken", response.cookies)

    def test_settings_update_privacy_and_change_credentials(self):
        response = self.client.post(
            "/api/settings/update/",
            data='{"name":"Alice Example","email":"alice@example.com","is_discoverable":false,"read_receipts":false}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["profile"]["name"], "Alice Example")
        self.assertFalse(response.json()["privacy"]["is_discoverable"])
        self.assertFalse(response.json()["privacy"]["read_receipts"])

        response = self.client.post(
            "/api/settings/username/",
            data='{"username":"alice-new","password":"StrongPass123!"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["username"], "alice-new")

        response = self.client.post(
            "/api/settings/password/",
            data='{"current_password":"StrongPass123!","new_password":"AnotherSecurePass938!","confirm_password":"AnotherSecurePass938!"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(
            get_user_model().objects.get(pk=self.alice.pk).check_password(
                "AnotherSecurePass938!"
            )
        )

    def test_password_change_revokes_persistent_refresh_tokens(self):
        token_response = self.client.post(
            "/api/auth/login/",
            data='{"username":"alice","password":"StrongPass123!"}',
            content_type="application/json",
        )
        self.assertEqual(token_response.status_code, 200)
        refresh = token_response.json()["refresh"]
        access = token_response.json()["access"]

        response = self.client.post(
            "/api/settings/password/",
            data='{"current_password":"StrongPass123!","new_password":"AnotherSecurePass938!","confirm_password":"AnotherSecurePass938!"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)

        response = self.client.post(
            "/api/auth/refresh/",
            data=json.dumps({"refresh": refresh}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 401)

        response = self.client.get(
            "/api/users/",
            HTTP_AUTHORIZATION=f"Bearer {access}",
        )
        self.assertEqual(response.status_code, 401)

    def test_profile_photo_upload_is_saved_and_returned_in_profile_data(self):
        image = SimpleUploadedFile(
            "profile.png",
            b"\x89PNG\r\n\x1a\n" + b"\x00" * 4,
            content_type="image/png",
        )
        response = self.client.post("/api/settings/avatar/", {"avatar": image})

        self.assertEqual(response.status_code, 200)
        avatar_url = response.json()["profile"]["avatar_url"]
        self.assertTrue(avatar_url.startswith("/media/profile_photos/"))
        self.assertTrue(UserPreferences.objects.get(user=self.alice).avatar.name.endswith(".png"))
        self.assertEqual(self.client.get("/api/session/").json()["user"]["avatar_url"], avatar_url)

    def test_profile_photo_upload_rejects_non_images(self):
        upload = SimpleUploadedFile("profile.txt", b"not an image", content_type="text/plain")
        response = self.client.post("/api/settings/avatar/", {"avatar": upload})

        self.assertEqual(response.status_code, 400)
        self.assertFalse(UserPreferences.objects.filter(user=self.alice).exists())

    def test_hidden_profile_is_excluded_from_discovery_and_new_chats(self):
        UserPreferences.objects.create(
            user=self.bob, display_name="Bob", is_discoverable=False
        )
        self.assertNotIn(
            "bob",
            [person["username"] for person in self.client.get("/api/users/").json()["users"]],
        )
        response = self.client.post(
            "/api/conversations/direct/",
            data='{"username":"bob"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 404)

        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        response = self.client.post(
            "/api/conversations/direct/",
            data='{"username":"bob"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)

    def test_read_receipt_respects_recipient_privacy_setting(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        Message.objects.create(
            conversation=conversation, sender=self.alice, text="Seen yet?"
        )
        bob_preferences = UserPreferences.objects.create(
            user=self.bob, display_name="Bob"
        )
        ConversationRead.objects.create(
            conversation=conversation, user=self.bob, last_read_at=timezone.now()
        )

        response = self.client.get(f"/api/conversations/{conversation.id}/messages/")
        self.assertEqual(response.json()["messages"][0]["seen_by"], 1)

        bob_preferences.read_receipts = False
        bob_preferences.save(update_fields=["read_receipts"])
        response = self.client.get(f"/api/conversations/{conversation.id}/messages/")
        self.assertEqual(response.json()["messages"][0]["seen_by"], 0)

    def test_locked_messages_are_private_and_can_be_unlocked(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        message = Message.objects.create(
            conversation=conversation, sender=self.bob, text="Only Alice locks this"
        )

        response = self.client.post(f"/api/messages/{message.id}/lock/")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["message"]["locked"])
        self.assertEqual(response.json()["message"]["text"], "")

        response = self.client.get(f"/api/conversations/{conversation.id}/messages/")
        self.assertEqual(response.json()["messages"][0]["text"], "")
        locked = self.client.get("/api/locked-messages/").json()["locked_messages"]
        self.assertEqual(locked[0]["message"]["text"], "Only Alice locks this")

        self.client.force_login(self.bob)
        response = self.client.get(f"/api/conversations/{conversation.id}/messages/")
        self.assertEqual(response.json()["messages"][0]["text"], "Only Alice locks this")

        self.client.force_login(self.alice)
        response = self.client.post(f"/api/messages/{message.id}/lock/")
        self.assertFalse(response.json()["locked"])
        self.assertEqual(response.json()["message"]["text"], "Only Alice locks this")

    def test_mark_all_read_and_app_lock_unlock(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        Message.objects.create(conversation=conversation, sender=self.bob, text="Unread")

        response = self.client.post("/api/conversations/read-all/")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(
            ConversationRead.objects.filter(
                conversation=conversation, user=self.alice
            ).exists()
        )
        self.assertEqual(
            self.client.get("/api/conversations/").json()["conversations"][0]["unread_count"],
            0,
        )

        self.assertEqual(self.client.post("/api/app/lock/").status_code, 200)
        self.assertEqual(self.client.get("/api/conversations/").status_code, 423)
        response = self.client.post(
            "/api/app/unlock/",
            data='{"password":"incorrect"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 403)
        response = self.client.post(
            "/api/app/unlock/",
            data='{"password":"StrongPass123!"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/conversations/").status_code, 200)

    def test_close_account_can_be_reactivated_by_signing_in(self):
        response = self.client.post(
            "/api/account/close/",
            data='{"password":"StrongPass123!"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(UserPreferences.objects.get(user=self.alice).is_closed)

        response = self.client.post(
            "/login/", {"username": "alice", "password": "StrongPass123!"}
        )
        self.assertEqual(response.status_code, 302)
        self.assertFalse(UserPreferences.objects.get(user=self.alice).is_closed)
        self.assertEqual(self.client.get("/api/session/").json()["user"]["username"], "alice")

    def test_account_deletion_removes_direct_messages_and_uploaded_file(self):
        conversation = Conversation.objects.create()
        conversation.members.add(self.alice, self.bob)
        message = Message.objects.create(
            conversation=conversation,
            sender=self.alice,
            attachment=SimpleUploadedFile("delete.txt", b"private"),
            attachment_name="delete.txt",
        )
        attachment_path = message.attachment.path
        related_attachment = MessageAttachment.objects.create(
            message=message,
            file=SimpleUploadedFile("delete-related.txt", b"private related"),
            name="delete-related.txt",
        )
        related_attachment_path = related_attachment.file.path

        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(
                "/api/account/delete/",
                data='{"password":"StrongPass123!","confirm_username":"alice"}',
                content_type="application/json",
            )

        self.assertEqual(response.status_code, 200)
        self.assertFalse(get_user_model().objects.filter(username="alice").exists())
        self.assertFalse(Message.objects.filter(conversation=conversation).exists())
        self.assertFalse(os.path.exists(attachment_path))
        self.assertFalse(os.path.exists(related_attachment_path))

    def test_delete_for_me_is_private_and_delete_for_everyone_updates_group(self):
        direct = Conversation.objects.create()
        direct.members.add(self.alice, self.bob)
        private_message = Message.objects.create(
            conversation=direct, sender=self.bob, text="Only Alice hides this"
        )
        response = self.client.post(
            f"/api/messages/{private_message.id}/delete/",
            data='{"scope":"me"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(
            MessageHiddenForUser.objects.filter(
                message=private_message, user=self.alice
            ).exists()
        )
        self.assertEqual(
            self.client.get(f"/api/conversations/{direct.id}/messages/").json()["messages"],
            [],
        )

        self.client.force_login(self.bob)
        response = self.client.get(f"/api/conversations/{direct.id}/messages/")
        self.assertEqual(
            response.json()["messages"][0]["text"], "Only Alice hides this"
        )

        group = Conversation.objects.create(name="Everyone", is_group=True)
        group.members.add(self.alice, self.bob, self.carol)
        group_message = Message.objects.create(
            conversation=group,
            sender=self.alice,
            text="Remove this for the group",
            attachment=SimpleUploadedFile(
                "group.png", b"picture", content_type="image/png"
            ),
            attachment_name="group.png",
            attachment_content_type="image/png",
        )
        attachment_path = group_message.attachment.path
        response = self.client.post(
            f"/api/messages/{group_message.id}/delete/",
            data='{"scope":"everyone"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 403)

        self.client.force_login(self.alice)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(
                f"/api/messages/{group_message.id}/delete/",
                data='{"scope":"everyone"}',
                content_type="application/json",
            )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["message"]["is_deleted_for_everyone"])
        self.assertFalse(response.json()["message"]["text"])
        self.assertFalse(os.path.exists(attachment_path))

        for participant in (self.alice, self.bob, self.carol):
            self.client.force_login(participant)
            messages = self.client.get(
                f"/api/conversations/{group.id}/messages/"
            ).json()["messages"]
            deleted_message = next(item for item in messages if item["id"] == group_message.id)
            self.assertTrue(deleted_message["is_deleted_for_everyone"])

    def test_view_once_media_is_available_once_to_each_group_recipient(self):
        group = Conversation.objects.create(name="Photo group", is_group=True)
        group.members.add(self.alice, self.bob, self.carol)
        endpoint = f"/api/conversations/{group.id}/messages/send/"
        upload = SimpleUploadedFile(
            "once.png", b"one-time-image", content_type="image/png"
        )
        response = self.client.post(
            endpoint,
            {"file": upload, "is_view_once": "true"},
        )
        self.assertEqual(response.status_code, 201)
        message = response.json()["message"]
        self.assertTrue(message["view_once"])
        self.assertFalse(message["view_once_available"])
        self.assertIsNone(message["attachment"])

        self.assertEqual(
            self.client.post(f"/api/messages/{message['id']}/view-once/").status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/messages/{message['id']}/attachment/").status_code,
            404,
        )

        for recipient in (self.bob, self.carol):
            self.client.force_login(recipient)
            listed = self.client.get(
                f"/api/conversations/{group.id}/messages/"
            ).json()["messages"][0]
            self.assertTrue(listed["view_once_available"])
            response = self.client.post(
                f"/api/messages/{message['id']}/view-once/"
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response["Content-Type"], "image/png")
            self.assertIn("no-store", response["Cache-Control"])
            self.assertEqual(b"".join(response.streaming_content), b"one-time-image")
            response.close()
            self.assertTrue(
                MessageViewedBy.objects.filter(
                    message_id=message["id"], user=recipient
                ).exists()
            )
            listed = self.client.get(
                f"/api/conversations/{group.id}/messages/"
            ).json()["messages"][0]
            self.assertFalse(listed["view_once_available"])
            self.assertTrue(listed["view_once_opened"])
            self.assertEqual(
                self.client.post(
                    f"/api/messages/{message['id']}/view-once/"
                ).status_code,
                410,
            )


class ChatWebSocketTests(TransactionTestCase):
    def test_redis_timeout_closes_socket_with_retryable_code(self):
        async def exercise_socket():
            consumer = ChatSyncConsumer()
            sent_messages = []

            async def send(message):
                sent_messages.append(message)

            with patch(
                "channels.consumer.AsyncConsumer.__call__",
                new=AsyncMock(side_effect=RedisTimeoutError("temporary timeout")),
            ):
                await consumer(
                    {"type": "websocket", "path": "/ws/chat/"},
                    receive=None,
                    send=send,
                )
            return sent_messages

        with self.assertLogs("chat.consumers", level="WARNING"):
            sent_messages = async_to_sync(exercise_socket)()

        self.assertEqual(
            sent_messages,
            [{"type": "websocket.close", "code": 1013}],
        )

    def test_password_change_closes_active_sockets(self):
        user = get_user_model().objects.create_user(
            username="socket-user", password="StrongPass123!"
        )
        token = str(AccessToken.for_user(user))
        origin = settings.CORS_ALLOWED_ORIGINS[0]

        async def exercise_socket():
            communicator = WebsocketCommunicator(
                application,
                "/ws/chat/",
                subprotocols=["crushchat", f"bearer.{token}"],
                headers=[(b"origin", origin.encode())],
            )
            connected, _ = await communicator.connect()
            self.assertTrue(connected)

            response = await sync_to_async(Client().post, thread_sensitive=True)(
                "/api/settings/password/",
                data='{"current_password":"StrongPass123!","new_password":"AnotherSecurePass938!","confirm_password":"AnotherSecurePass938!"}',
                content_type="application/json",
                HTTP_AUTHORIZATION=f"Bearer {token}",
            )
            self.assertEqual(response.status_code, 200)

            close_message = await communicator.receive_output(timeout=1)
            self.assertEqual(close_message["type"], "websocket.close")
            self.assertEqual(close_message["code"], 4401)

        async_to_sync(exercise_socket)()

    def test_authenticated_socket_syncs_and_receives_conversation_updates(self):
        user = get_user_model().objects.create_user(
            username="socket-user", password="StrongPass123!"
        )
        conversation = Conversation.objects.create()
        conversation.members.add(user)
        token = str(AccessToken.for_user(user))
        origin = settings.CORS_ALLOWED_ORIGINS[0]

        async def exercise_socket():
            communicator = WebsocketCommunicator(
                application,
                "/ws/chat/",
                subprotocols=["crushchat", f"bearer.{token}"],
                headers=[(b"origin", origin.encode())],
            )
            connected, protocol = await communicator.connect()
            self.assertTrue(connected)
            self.assertEqual(protocol, "crushchat")
            await communicator.send_json_to(
                {"type": "sync", "last_synced_at": None}
            )
            snapshot = await communicator.receive_json_from()
            self.assertEqual(snapshot["type"], "sync")
            self.assertEqual(snapshot["conversations"][0]["id"], conversation.id)

            await sync_to_async(
                _bump_conversation_sync, thread_sensitive=True
            )(conversation.id)
            update = await communicator.receive_json_from()
            self.assertEqual(update["type"], "conversation.updated")
            self.assertEqual(update["conversation_id"], conversation.id)
            await communicator.disconnect()

        async_to_sync(exercise_socket)()
