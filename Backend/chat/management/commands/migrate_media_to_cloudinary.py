import mimetypes
from pathlib import Path

import cloudinary.api
from django.conf import settings
from django.core.files import File
from django.core.files.storage import default_storage
from django.core.management.base import BaseCommand, CommandError

from chat.models import Message, MessageAttachment, UserPreferences
from chat.storage import CloudinaryMediaStorage


class Command(BaseCommand):
    help = "Upload existing local profile photos and chat attachments to Cloudinary."

    def handle(self, *args, **options):
        if (
            settings.STORAGES["default"]["BACKEND"]
            != "chat.storage.CloudinaryMediaStorage"
        ):
            raise CommandError(
                "Configure all Cloudinary credentials before migrating media."
            )

        media_root = Path(settings.MEDIA_ROOT).resolve()
        migrated_count = 0
        migrated_count += self._migrate_files(
            UserPreferences.objects.exclude(avatar="").iterator(),
            "avatar",
            media_root,
            "image/*",
        )
        migrated_count += self._migrate_files(
            Message.objects.exclude(attachment="").iterator(),
            "attachment",
            media_root,
            None,
        )
        migrated_count += self._migrate_files(
            MessageAttachment.objects.exclude(file="").iterator(),
            "file",
            media_root,
            None,
        )
        self.stdout.write(self.style.SUCCESS(f"Migrated {migrated_count} media file(s)."))

    def _migrate_files(self, instances, field_name, media_root, default_content_type):
        migrated_count = 0
        for instance in instances:
            field_file = getattr(instance, field_name)
            name = field_file.name.replace("\\", "/")
            if CloudinaryMediaStorage.resource_marker in name.split("/"):
                public_id, version = default_storage._split_stored_name(name)
                if version is not None:
                    continue
                resource = cloudinary.api.resource(
                    public_id,
                    resource_type=default_storage._get_resource_type(public_id),
                )
                stored_name = default_storage._versioned_name(
                    public_id, resource["version"]
                )
                setattr(instance, field_name, stored_name)
                instance.save(update_fields=[field_name])
                migrated_count += 1
                self.stdout.write(f"Updated Cloudinary reference for {name}")
                continue

            source_path = (media_root / Path(name)).resolve()
            if media_root not in source_path.parents:
                raise CommandError(f"Media path is outside MEDIA_ROOT: {name}")
            if not source_path.is_file():
                raise CommandError(f"Local media file is missing: {source_path}")

            content_type = (
                default_content_type
                or getattr(instance, "attachment_content_type", "")
                or getattr(instance, "content_type", "")
                or mimetypes.guess_type(source_path.name)[0]
                or "application/octet-stream"
            )
            with source_path.open("rb") as source:
                upload = File(source, name=source_path.name)
                upload.content_type = content_type
                stored_name = default_storage.save(name, upload)

            setattr(instance, field_name, stored_name)
            instance.save(update_fields=[field_name])
            migrated_count += 1
            self.stdout.write(f"Migrated {name}")

        return migrated_count
