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

Open `http://127.0.0.1:5173/`, create an account, and have another person create an account before starting a direct or group conversation. Vite proxies API requests to Django. The Django backend lives in `Backend/`; the React/Vite app lives in `frontend/`.

Add your Cloudinary cloud name, API key, and API secret to the preconfigured `Backend/.env` file. Django loads it automatically; `Backend/.env.example` is the template for new checkouts. Once all three Cloudinary values are set, profile photos and all chat attachments (including images, videos, voice notes, and other files) are stored in Cloudinary; chat attachment downloads still pass through the app's membership checks. Without Cloudinary credentials, local development uses `Backend/media/`.

If media was uploaded locally before configuring Cloudinary, run `python manage.py migrate_media_to_cloudinary` from `Backend/` to upload existing files. Local originals are kept as backups.

The app uses SQLite by default for local development and short-lived bearer tokens for the separately hosted frontend. Refresh tokens rotate and are revoked on sign-out. Set `DJANGO_SECRET_KEY` and `DJANGO_DEBUG=0` in production.

## Deploy to Render with Neon

The GitHub Actions workflow in `.github/workflows/deploy-pages.yml` builds `frontend/` and deploys it to GitHub Pages at `https://ayesigawinnie57.github.io/frontend/`. In the GitHub repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**. The workflow points API requests to `https://frontend-8pp4.onrender.com`.

Deploy only the Django backend to Render. Set the service **Root Directory** to `Backend`, use the Python runtime, and set the build command to `pip install -r requirements.txt && python manage.py collectstatic --noinput`. The start command is `python manage.py migrate --noinput && gunicorn wsgi:application --bind 0.0.0.0:$PORT`. The included `render.yaml` contains these settings. Add `DATABASE_URL` using Neon's pooled connection string, and set `DJANGO_DEBUG=0`, `DJANGO_SECRET_KEY`, and `CORS_ALLOWED_ORIGINS=https://ayesigawinnie57.github.io`. CORS must use the origin only (no `/frontend/` path).

Render runs migrations at startup. To persist profile photos and attachments across deploys, set all three Cloudinary environment variables; Render's local filesystem is ephemeral.
