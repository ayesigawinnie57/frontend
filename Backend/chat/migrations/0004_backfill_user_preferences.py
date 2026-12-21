from django.conf import settings
from django.db import migrations


def create_preferences(apps, schema_editor):
    User = apps.get_model(*settings.AUTH_USER_MODEL.split("."))
    UserPreferences = apps.get_model("chat", "UserPreferences")
    for user in User.objects.all().iterator():
        name = " ".join(part for part in (user.first_name, user.last_name) if part)
        UserPreferences.objects.get_or_create(
            user_id=user.pk,
            defaults={"display_name": name or user.username},
        )


class Migration(migrations.Migration):
    dependencies = [
        ("chat", "0003_userpreferences_conversationread_lockedmessage"),
    ]

    operations = [
        migrations.RunPython(create_preferences, migrations.RunPython.noop),
    ]
