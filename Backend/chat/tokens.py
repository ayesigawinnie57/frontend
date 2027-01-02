from contextlib import contextmanager
from datetime import timedelta

from rest_framework_simplejwt.serializers import TokenRefreshSerializer
from rest_framework_simplejwt.tokens import RefreshToken, Token
from rest_framework_simplejwt.utils import datetime_to_epoch


OUTSTANDING_TOKEN_METADATA_LIFETIME = timedelta(days=36500)


class NonExpiringRefreshToken(RefreshToken):
    def set_exp(self, claim="exp", from_time=None, lifetime=None):
        if claim == "exp":
            self.payload.pop(claim, None)
            return
        super().set_exp(claim=claim, from_time=from_time, lifetime=lifetime)

    def check_exp(self, claim="exp", current_time=None):
        if claim in self.payload:
            super().check_exp(claim=claim, current_time=current_time)

    @contextmanager
    def _outstanding_metadata_expiration(self):
        had_expiration = "exp" in self.payload
        if not had_expiration:
            # SimpleJWT requires an expiry for blacklist metadata, not for the JWT.
            self.payload["exp"] = datetime_to_epoch(
                self.current_time + OUTSTANDING_TOKEN_METADATA_LIFETIME
            )
        try:
            yield
        finally:
            if not had_expiration:
                self.payload.pop("exp", None)

    def outstand(self):
        with self._outstanding_metadata_expiration():
            return super().outstand()

    def blacklist(self):
        with self._outstanding_metadata_expiration():
            return super().blacklist()

    @classmethod
    def for_user(cls, user):
        token = Token.for_user.__func__(cls, user)
        token.outstand()
        return token


class NonExpiringTokenRefreshSerializer(TokenRefreshSerializer):
    token_class = NonExpiringRefreshToken
