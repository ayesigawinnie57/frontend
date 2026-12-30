import django.db.models
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("chat", "0010_conversation_sync_version"),
    ]

    operations = [
        migrations.AddField(
            model_name="message",
            name="client_id",
            field=models.UUIDField(blank=True, null=True),
        ),
        migrations.AddConstraint(
            model_name="message",
            constraint=models.UniqueConstraint(
                condition=django.db.models.Q(("client_id__isnull", False)),
                fields=("sender", "client_id"),
                name="unique_message_sender_client_id",
            ),
        ),
    ]
