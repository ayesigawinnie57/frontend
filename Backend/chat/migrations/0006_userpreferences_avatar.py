from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("chat", "0005_message_attachment_content_type_and_more"),
    ]

    operations = [
        migrations.AddField(
            model_name="userpreferences",
            name="avatar",
            field=models.FileField(blank=True, upload_to="profile_photos/%Y/%m/"),
        ),
    ]
