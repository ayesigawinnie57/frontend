# CrushChat

A Django-powered messaging MVP with direct and group conversations, replies, file attachments, voice notes, and emoji reactions.

## Run locally

Start Django in one terminal:

```powershell
python -m pip install -r Backend/requirements.txt
cd Backend
python manage.py migrate
python manage.py runserver
```

In another terminal, start React:

```powershell
cd frontend
npm install
npm run dev
```

Open `http://127.0.0.1:5173/`, create an account, and have another person create an account before starting a direct or group conversation. Vite proxies API and authentication requests to Django. To serve the built React app through Django instead, run `npm run build` in `frontend/` and open `http://127.0.0.1:8000/`. The Django backend lives in `Backend/`; the React/Vite app lives in `frontend/`.

Add your Cloudinary cloud name, API key, and API secret to the preconfigured `Backend/.env` file. Django loads it automatically; `Backend/.env.example` is the template for new checkouts. Once all three Cloudinary values are set, profile photos and all chat attachments (including images, videos, voice notes, and other files) are stored in Cloudinary; chat attachment downloads still pass through the app's membership checks. Without Cloudinary credentials, local development uses `Backend/media/`.

If media was uploaded locally before configuring Cloudinary, run `python manage.py migrate_media_to_cloudinary` from `Backend/` to upload existing files. Local originals are kept as backups.

The app uses Django's built-in session authentication and SQLite by default. Set `DJANGO_SECRET_KEY` and `DJANGO_DEBUG=0` and configure production-grade hosting before deploying.

## Deploy to Render with Neon

The included `render.yaml` and `Dockerfile` deploy the Django app and its built React frontend as one Render web service. In Render, create a new Blueprint from this repository and set `DATABASE_URL` to the **pooled** connection string from your Neon project (the hostname includes `-pooler`). Render supplies `DJANGO_SECRET_KEY` from the Blueprint and `RENDER_EXTERNAL_HOSTNAME` automatically; Django uses that hostname for allowed hosts and CSRF.

The service runs database migrations when it starts. Keep `DJANGO_DEBUG` set to `0` in production. To persist uploaded profile photos and attachments across Render deploys, also set all three Cloudinary environment variables; Render's local filesystem is ephemeral, and the app otherwise stores uploads locally.
