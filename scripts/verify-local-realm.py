"""Verify selected local realm settings without printing local credentials."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from urllib.parse import urlencode
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
BASE_URL = "http://localhost:8080"


def local_env() -> dict[str, str]:
    values: dict[str, str] = {}
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            values[key] = value
    return values


def get_json(url: str, token: str | None = None) -> Any:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    with urlopen(Request(url, headers=headers), timeout=10) as response:
        return json.load(response)


def main() -> None:
    env = local_env()
    body = urlencode(
        {
            "grant_type": "password",
            "client_id": "admin-cli",
            "username": env["KC_BOOTSTRAP_ADMIN_USERNAME"],
            "password": env["KC_BOOTSTRAP_ADMIN_PASSWORD"],
        }
    ).encode()
    request = Request(
        f"{BASE_URL}/realms/master/protocol/openid-connect/token",
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urlopen(request, timeout=10) as response:
        access_token = json.load(response)["access_token"]

    realm = get_json(f"{BASE_URL}/admin/realms/raymond-gray-dev", access_token)
    clients = get_json(
        f"{BASE_URL}/admin/realms/raymond-gray-dev/clients?clientId=vmms-web-dev",
        access_token,
    )
    client = clients[0] if isinstance(clients, list) and len(clients) == 1 else {}
    discovery = get_json(
        f"{BASE_URL}/realms/raymond-gray-dev/.well-known/openid-configuration"
    )
    checks = {
        "realm": realm.get("realm"),
        "enabled": realm.get("enabled"),
        "registration_allowed": realm.get("registrationAllowed"),
        "brute_force_protection": realm.get("bruteForceProtected"),
        "passkeys_enabled": realm.get("webAuthnPolicyPasswordlessPasskeysEnabled"),
        "passkey_rp_id": realm.get("webAuthnPolicyPasswordlessRpId"),
        "passkey_user_verification": realm.get(
            "webAuthnPolicyPasswordlessUserVerificationRequirement"
        ),
        "passkey_resident_key": realm.get("webAuthnPolicyPasswordlessResidentKey"),
        "oidc_issuer": discovery.get("issuer"),
        "oidc_authorization_endpoint_present": bool(
            discovery.get("authorization_endpoint")
        ),
        "oidc_token_endpoint_present": bool(discovery.get("token_endpoint")),
        "vmms_client_present": client.get("clientId") == "vmms-web-dev",
        "vmms_client_confidential": client.get("publicClient") is False,
        "vmms_client_standard_flow": client.get("standardFlowEnabled") is True,
        "vmms_client_implicit_flow": client.get("implicitFlowEnabled") is True,
        "vmms_client_password_grant": client.get("directAccessGrantsEnabled") is True,
        "vmms_callback_exact": client.get("redirectUris")
        == ["http://127.0.0.1:4100/api/v1/auth/oidc/callback"],
        "vmms_pkce_method": (client.get("attributes") or {}).get(
            "pkce.code.challenge.method"
        ),
    }
    print(json.dumps(checks, indent=2))
    if not (
        checks["enabled"]
        and checks["registration_allowed"] is False
        and checks["passkeys_enabled"]
        and checks["passkey_rp_id"] == "localhost"
        and checks["passkey_user_verification"] == "required"
        and checks["passkey_resident_key"] == "required"
        and checks["oidc_authorization_endpoint_present"]
        and checks["oidc_token_endpoint_present"]
        and checks["vmms_client_present"]
        and checks["vmms_client_confidential"]
        and checks["vmms_client_standard_flow"]
        and checks["vmms_client_implicit_flow"] is False
        and checks["vmms_client_password_grant"] is False
        and checks["vmms_callback_exact"]
        and checks["vmms_pkce_method"] == "S256"
    ):
        raise SystemExit("One or more expected local realm settings did not match.")


if __name__ == "__main__":
    main()
