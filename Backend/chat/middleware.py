from django.contrib.auth import logout
from django.http import JsonResponse

from .models import UserPreferences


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

            if request.session.get("app_locked") and request.path.startswith("/api/"):
                allowed_paths = {"/api/session/", "/api/app/unlock/"}
                if request.path not in allowed_paths:
                    return JsonResponse({"error": "Unlock CrushChat to continue."}, status=423)

        return self.get_response(request)
