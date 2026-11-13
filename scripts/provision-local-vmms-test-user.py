"""Provision a disposable Keycloak user for local VMMS OIDC smoke testing."""
from __future__ import annotations

import argparse
import json
import secrets
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


AUTH_ROOT = Path(__file__).resolve().parents[1]
REALM = "raymond-gray-dev"
API = f"http://localhost:8080/admin/realms/{REALM}"
USERNAME = "vmms.advisor.local"
EMAIL = "vmms.advisor@example.test"
STAFF_ID = "10000000-0000-4000-8000-000000000003"
MARKER_NAME = "vmms_local_fixture"
MARKER_VALUE = "vmms-advisor-oidc-v1"
FIRST_NAME = "Development"
LAST_NAME = "Advisor"


def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            values[key] = value
    return values


def write_env(path: Path, updates: dict[str, str]) -> None:
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    output: list[str] = []
    written: set[str] = set()
    for line in lines:
        if "=" in line and not line.startswith("#"):
            key = line.split("=", 1)[0]
            if key in updates:
                if key not in written:
                    output.append(f"{key}={updates[key]}")
                    written.add(key)
                continue
        output.append(line)
    output.extend(f"{key}={value}" for key, value in updates.items() if key not in written)
    path.write_text("\n".join(output).rstrip() + "\n", encoding="utf-8", newline="\n")


def api(url: str, *, token: str, body: dict | None = None, query: dict[str, str] | None = None, method: str | None = None):
    if query:
        url = f"{url}?{urlencode(query)}"
    headers = {"Authorization": f"Bearer {token}"}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    try:
        with urlopen(Request(url, data=data, headers=headers, method=method), timeout=10) as response:
            payload = response.read()
            return response.status, response.headers, json.loads(payload) if payload else None
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError):
        raise RuntimeError from None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vmms-env", type=Path, default=AUTH_ROOT.parent / "raymond-gray-vmms" / ".env")
    args = parser.parse_args()
    env = read_env(AUTH_ROOT / ".env")
    form = urlencode({
        "grant_type": "password",
        "client_id": "admin-cli",
        "username": env["KC_BOOTSTRAP_ADMIN_USERNAME"],
        "password": env["KC_BOOTSTRAP_ADMIN_PASSWORD"],
    }).encode()
    request = Request(
        "http://localhost:8080/realms/master/protocol/openid-connect/token",
        data=form,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urlopen(request, timeout=10) as response:
            access_token = json.load(response)["access_token"]
        status, _, users = api(f"{API}/users", token=access_token, query={"username": USERNAME, "exact": "true"})
        if status != 200 or not isinstance(users, list):
            raise RuntimeError
        user = users[0] if users else None
        if user is None:
            status, headers, _ = api(f"{API}/users", token=access_token, body={
                "username": USERNAME,
                "email": EMAIL,
                "firstName": FIRST_NAME,
                "lastName": LAST_NAME,
                "enabled": True,
                "emailVerified": True,
                "attributes": {MARKER_NAME: [MARKER_VALUE]},
            }, method="POST")
            if status != 201:
                raise RuntimeError
            location = headers.get("Location")
            user_id = location.rsplit("/", 1)[-1] if location else None
        else:
            user_id = user.get("id")
        if not isinstance(user_id, str):
            raise RuntimeError

        user = api(f"{API}/users/{user_id}", token=access_token)[2]
        if not isinstance(user, dict) or user.get("id") != user_id or user.get("enabled") is not True:
            raise RuntimeError
        attributes = user.get("attributes") if isinstance(user.get("attributes"), dict) else {}
        marker = attributes.get(MARKER_NAME)
        marked = marker == MARKER_VALUE or marker == [MARKER_VALUE]
        exact_legacy_fixture = (
            user.get("email") == EMAIL
            and user.get("firstName") == FIRST_NAME
            and user.get("lastName") == LAST_NAME
            and marker is None
        )
        if not marked and not exact_legacy_fixture:
            raise RuntimeError
        if exact_legacy_fixture:
            user["attributes"] = {**attributes, MARKER_NAME: [MARKER_VALUE]}
            status, _, _ = api(f"{API}/users/{user_id}", token=access_token, body=user, method="PUT")
            if status != 204:
                raise RuntimeError

        password = secrets.token_urlsafe(32)
        status, _, _ = api(f"{API}/users/{user_id}/reset-password", token=access_token, body={
            "type": "password",
            "value": password,
            "temporary": False,
        }, method="PUT")
        if status != 204:
            raise RuntimeError

        user = api(f"{API}/users/{user_id}", token=access_token)[2]
        subject = user.get("id") if isinstance(user, dict) else None
        if not isinstance(subject, str):
            raise RuntimeError
        write_env(args.vmms_env, {
            "OIDC_DEV_TEST_SUBJECT": subject,
            "OIDC_DEV_TEST_PASSWORD": password,
        })
        print(f"Provisioned the synthetic identity {USERNAME} for local VMMS account {STAFF_ID}; password and subject were written only to ignored VMMS .env.")
    except (KeyError, HTTPError, URLError, TimeoutError, RuntimeError, json.JSONDecodeError):
        raise SystemExit("Could not provision the synthetic local VMMS identity. Check that the auth service and local secrets are ready.") from None


if __name__ == "__main__":
    main()
