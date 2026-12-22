from django.contrib.auth import get_user_model, logout
from django.http import JsonResponse
from django.middleware.csrf import CsrfViewMiddleware
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken

from .models import UserPreferences


class BearerTokenAuthenticationMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        authorization = request.headers.get("Authorization", "")
        scheme, separator, token = authorization.partition(" ")
        if separator and scheme.lower() == "bearer" and token:
            try:
                user_id = AccessToken(token)["user_id"]
            except (TokenError, KeyError):
                pass
            else:
                user = get_user_model()._default_manager.filter(
                    pk=user_id, is_active=True
                ).first()
                if user:
                    request.user = user
                    request.bearer_token_authenticated = True

        response = self.get_response(request)
        if (
            request.path.startswith("/api/")
            and response.status_code == 302
            and response.get("Location", "").startswith("/login/")
        ):
            return JsonResponse({"error": "Authentication required."}, status=401)
        return response


class BearerAwareCsrfViewMiddleware(CsrfViewMiddleware):
    def process_view(self, request, callback, callback_args, callback_kwargs):
        if getattr(request, "bearer_token_authenticated", False):
            return None
        return super().process_view(request, callback, callback_args, callback_kwargs)


class AccountStateMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        user = request.user
        if user.is_authenticated:
            preferences = UserPreferences.objects.filter(user=user).first()
            if preferences and preferences.is_closed:
                logout(request)
                if request.path.startswith("/api/"):
                    return JsonResponse({"error": "This account is closed."}, status=401)

            if (
                not getattr(request, "bearer_token_authenticated", False)
                and request.session.get("app_locked")
                and request.path.startswith("/api/")
            ):
                allowed_paths = {"/api/session/", "/api/app/unlock/"}
                if request.path not in allowed_paths:
                    return JsonResponse({"error": "Unlock CrushChat to continue."}, status=423)

        return self.get_response(request)
