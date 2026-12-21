import mimetypes
import time

import cloudinary
import cloudinary.uploader
import cloudinary.utils
from cloudinary_storage.storage import MediaCloudinaryStorage
from django.core.files.uploadedfile import UploadedFile
from pathlib import PurePosixPath


class CloudinaryMediaStorage(MediaCloudinaryStorage):
    resource_types = {"image", "video", "raw"}
    resource_marker = "__cloudinary__"
    version_marker = "__cloudinary_version__"

    def _get_resource_type(self, name):
        parts = name.split("/")
        if self.resource_marker in parts:
            marker_index = parts.index(self.resource_marker)
            if marker_index + 1 < len(parts):
                resource_type = parts[marker_index + 1]
                if resource_type in self.resource_types:
                    return resource_type
        return super()._get_resource_type(name)

    def _save(self, name, content):
        content_type = getattr(content, "content_type", "") or ""
        if content_type.startswith("image/"):
            resource_type = "image"
        elif content_type.startswith(("video/", "audio/")):
            resource_type = "video"
        else:
            resource_type = "raw"
            if not PurePosixPath(name).suffix:
                name = f"{name}{mimetypes.guess_extension(content_type) or '.bin'}"
        name = self._normalise_name(
            f"{self.resource_marker}/{resource_type}/{name}"
        )
        name = self._prepend_prefix(name)
        content = UploadedFile(content, name)
        response = self._upload(name, content)
        return self._versioned_name(response["public_id"], response["version"])

    def _split_stored_name(self, name):
        parts = name.split("/")
        if self.version_marker not in parts:
            return name, None
        marker_index = parts.index(self.version_marker)
        if marker_index + 1 >= len(parts):
            raise ValueError(f"Invalid Cloudinary storage name: {name}")
        return "/".join(parts[:marker_index]), int(parts[marker_index + 1])

    def _versioned_name(self, public_id, version):
        return f"{public_id}/{self.version_marker}/{version}"

    def _get_url(self, name):
        public_id, version = self._split_stored_name(name)
        if version is None:
            return super()._get_url(name)
        resource_type = self._get_resource_type(public_id)
        if resource_type == "raw":
            file_format = PurePosixPath(public_id).suffix.lstrip(".") or "bin"
            return cloudinary.utils.private_download_url(
                public_id,
                file_format,
                resource_type="raw",
                type="upload",
                expires_at=int(time.time()) + 300,
                attachment=True,
            )
        return cloudinary.CloudinaryResource(
            public_id,
            version=version,
            default_resource_type=resource_type,
        ).url

    def delete(self, name):
        public_id, version = self._split_stored_name(name)
        if version is None:
            return super().delete(name)
        response = cloudinary.uploader.destroy(
            public_id,
            invalidate=True,
            resource_type=self._get_resource_type(public_id),
        )
        return response["result"] == "ok"
