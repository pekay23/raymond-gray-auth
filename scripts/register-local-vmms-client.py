"""Register the loopback-only VMMS OIDC client and write its secret locally."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen


AUTH_ROOT = Path(__file__).resolve().parents[1]
ISSUER = "http://localhost:8080/realms/raymond-gray-dev"
REALM = "raymond-gray-dev"
CLIENT_ID = "vmms-web-dev"
ADMIN_URL = "http://localhost:8080/admin/realms"


def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            values[key] = value
    return values


def request_json(url: str, *, token: str | None = None, body: dict | None = None, form: dict[str, str] | None = None, method: str | None = None):
    headers: dict[str, str] = {}
    data: bytes | None = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    if form is not None:
        data = urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=10) as response:
            payload = response.read()
            return response.status, response.headers, json.loads(payload) if payload else None
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
        raise RuntimeError("The local identity service request failed.") from None


def set_env(path: Path, updates: dict[str, str]) -> None:
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    result: list[str] = []
    written: set[str] = set()
    for line in lines:
        if "=" in line and not line.startswith("#"):
            key = line.split("=", 1)[0]
            if key in updates:
                if key not in written:
                    result.append(f"{key}={updates[key]}")
                    written.add(key)
                continue
        result.append(line)
    result.extend(f"{key}={value}" for key, value in updates.items() if key not in written)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(result).rstrip() + "\n", encoding="utf-8", newline="\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    default_env = AUTH_ROOT.parent / "raymond-gray-vmms" / ".env"
    parser.add_argument("--vmms-env", type=Path, default=default_env)
    parser.add_argument("--callback-uri", default="http://127.0.0.1:4100/api/v1/auth/oidc/callback")
    parser.add_argument("--logout-callback-uri", default="http://127.0.0.1:4100/api/v1/auth/oidc/logout/callback")
    args = parser.parse_args()

    callback = urlparse(args.callback_uri)
    logout_callback = urlparse(args.logout_callback_uri)
    if callback.scheme != "http" or callback.hostname not in {"localhost", "127.0.0.1"} or callback.username or callback.password or callback.query or callback.fragment:
        raise SystemExit("The local client callback must be a query-free loopback HTTP URL.")
    if logout_callback.scheme != "http" or logout_callback.hostname not in {"localhost", "127.0.0.1"} or logout_callback.username or logout_callback.password or logout_callback.query or logout_callback.fragment:
        raise SystemExit("The local logout callback must be a query-free loopback HTTP URL.")
    if callback.scheme != logout_callback.scheme or callback.hostname != logout_callback.hostname or callback.port != logout_callback.port:
        raise SystemExit("Both VMMS callbacks must use the same loopback origin.")
    auth_env = read_env(AUTH_ROOT / ".env")
    for key in ("KC_BOOTSTRAP_ADMIN_USERNAME", "KC_BOOTSTRAP_ADMIN_PASSWORD"):
        if not auth_env.get(key):
            raise SystemExit("Local Keycloak bootstrap credentials are missing.")

    _, _, token_response = request_json(
        "http://localhost:8080/realms/master/protocol/openid-connect/token",
        form={
            "grant_type": "password",
            "client_id": "admin-cli",
            "username": auth_env["KC_BOOTSTRAP_ADMIN_USERNAME"],
            "password": auth_env["KC_BOOTSTRAP_ADMIN_PASSWORD"],
        },
        method="POST",
    )
    access_token = token_response.get("access_token") if isinstance(token_response, dict) else None
    if not isinstance(access_token, str):
        raise SystemExit("Could not authenticate to the local Keycloak admin API.")

    query = urlencode({"clientId": CLIENT_ID})
    status, _, clients = request_json(f"{ADMIN_URL}/{REALM}/clients?{query}", token=access_token)
    if status != 200 or not isinstance(clients, list):
        raise SystemExit("Could not inspect local OIDC clients.")
    client = clients[0] if clients else None
    client_config = {
        "clientId": CLIENT_ID,
        "name": "VMMS local web",
        "enabled": True,
        "protocol": "openid-connect",
        "publicClient": False,
        "clientAuthenticatorType": "client-secret",
        "standardFlowEnabled": True,
        "implicitFlowEnabled": False,
        "directAccessGrantsEnabled": False,
        "serviceAccountsEnabled": False,
        "redirectUris": [args.callback_uri],
        "webOrigins": [],
        "defaultClientScopes": ["profile", "email"],
        "optionalClientScopes": [],
        "attributes": {
            "pkce.code.challenge.method": "S256",
            "post.logout.redirect.uris": args.logout_callback_uri,
        },
    }
    if client is None:
        status, _, _ = request_json(f"{ADMIN_URL}/{REALM}/clients", token=access_token, body=client_config, method="POST")
        if status != 201:
            raise SystemExit("Could not register the local VMMS OIDC client.")
    else:
        internal_id = client.get("id")
        if not isinstance(internal_id, str):
            raise SystemExit("The local VMMS OIDC client is missing its internal identifier.")
        status, _, _ = request_json(f"{ADMIN_URL}/{REALM}/clients/{internal_id}", token=access_token, body=client_config, method="PUT")
        if status != 204:
            raise SystemExit("Could not update the local VMMS OIDC client.")

    _, _, clients = request_json(f"{ADMIN_URL}/{REALM}/clients?{query}", token=access_token)
    internal_id = clients[0].get("id") if isinstance(clients, list) and clients else None
    if not isinstance(internal_id, str):
        raise SystemExit("The local VMMS OIDC client could not be resolved after registration.")
    _, _, client_secret = request_json(f"{ADMIN_URL}/{REALM}/clients/{internal_id}/client-secret", token=access_token)
    secret_value = client_secret.get("value") if isinstance(client_secret, dict) else None
    if not isinstance(secret_value, str) or len(secret_value) < 32:
        raise SystemExit("The local VMMS OIDC client did not return a valid secret.")

    vmms_env = read_env(args.vmms_env) if args.vmms_env.exists() else {}
    if not vmms_env.get("SESSION_SECRET") or vmms_env["SESSION_SECRET"].startswith("replace-"):
        raise SystemExit("VMMS .env needs a unique SESSION_SECRET before local identity can run.")
    set_env(
        args.vmms_env,
        {
            "OIDC_ISSUER": ISSUER,
            "OIDC_CLIENT_ID": CLIENT_ID,
            "OIDC_CLIENT_SECRET": secret_value,
            "OIDC_CALLBACK_URL": args.callback_uri,
            "OIDC_LOGOUT_CALLBACK_URL": args.logout_callback_uri,
        },
    )
    print(f"Registered {CLIENT_ID} for the exact loopback callback and updated {args.vmms_env} without printing secrets.")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError:
        raise SystemExit("Local OIDC client setup failed. Confirm the development identity service is running and healthy.") from None
