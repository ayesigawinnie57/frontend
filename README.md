# CrushChat

A Django-powered messaging MVP with direct and group conversations, replies, file attachments, voice notes, and emoji reactions.

Messages support up to 10 attachments with a 25 MB combined limit. View-once is available for one supported photo or video at a time.

## Run locally

Start Django in one terminal:

```powershell
python -m pip install -r Backend/requirements.txt
cd Backend
python manage.py migrate
daphne -b 127.0.0.1 -p 8000 asgi:application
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

The GitHub Actions workflow in `.github/workflows/deploy-pages.yml` builds `frontend/` and deploys it to GitHub Pages. The site uses `https://crushchat.majogadgets.com/` as its custom domain; `frontend/public/CNAME` is included in the Pages artifact. In the GitHub repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions** and **Custom domain** to `crushchat.majogadgets.com`. The workflow points API requests to `https://api.crushchat.majogadgets.com`.

Deploy the Django API to Render using the Docker runtime, the repository root as the build context, and the included `Dockerfile` (also configured in `render.yaml`). The Docker build compiles the React frontend into Django's static files, installs the backend dependencies, and collects static assets; the container startup command runs migrations and starts Daphne for HTTP and WebSocket traffic. Add `DATABASE_URL` using Neon's pooled connection string, and set `DJANGO_DEBUG=0`, `DJANGO_SECRET_KEY`, `DJANGO_ALLOWED_HOSTS=api.crushchat.majogadgets.com`, `DJANGO_CSRF_TRUSTED_ORIGINS=https://crushchat.majogadgets.com`, and `CORS_ALLOWED_ORIGINS=https://crushchat.majogadgets.com,https://ayesigawinnie57.github.io`.

The browser stores user-scoped conversations, messages, and queued sends in IndexedDB and opens a JWT-authenticated WebSocket at `/ws/chat/`. Chats hydrate locally first and request messages after the latest cached cursor; a separate history version forces a full refresh when messages were deleted. Uploaded images display a small blurred thumbnail while the full image loads. Configure `REDIS_URL` on Render to enable cross-process Channels broadcasts; local development uses an in-memory channel layer when Redis is not configured. Images and audio requested by the chat continue to use the existing Cache Storage attachment cache.

Configure DNS with `crushchat` as a CNAME to `ayesigawinnie57.github.io` and `api.crushchat` as a CNAME to the Render service hostname `frontend-8pp4.onrender.com`. Add `api.crushchat.majogadgets.com` to the Render service (declared in `render.yaml`) and remove the old `crushchat.majogadgets.com` custom domain from Render before assigning it to GitHub Pages. Enable HTTPS for the Pages custom domain after DNS verification.

Render runs migrations at startup. To persist profile photos and attachments across deploys, set all three Cloudinary environment variables; Render's local filesystem is ephemeral.
