"""Provision synthetic identities in an explicitly isolated local VMMS rehearsal realm."""
from __future__ import annotations

import argparse
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID

SCHEMA_VERSION = 1
FIXTURE_PREFIX = "vmms-role-review-"
MARKER = "vmmsFixtureInstallationId"
CLIENT_MARKER = "vmmsFixtureInstallationId"
ACTOR_KEY = "vmmsFixtureActorKey"
PASSWORD_READY = "vmmsFixturePasswordReady"
LOOPBACK = {"127.0.0.1", "::1"}
MAX_MANIFEST_BYTES = 128_000
MAX_CREDENTIAL_BYTES = 64_000


class FixtureError(Exception):
    """A safe, non-secret failure suitable for a CLI message."""


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req: Request, fp: Any, code: int, msg: str, headers: Any, newurl: str):
        return None


def _read_json_file(path: Path, *, limit: int, private: bool) -> Any:
    try:
        if path.is_symlink() or not path.is_file():
            raise FixtureError("Fixture input must be a regular, non-linked local file.")
        if os.name == "nt":
            _check_windows_acl(path, private=private)
        elif private and stat.S_IMODE(path.stat().st_mode) & 0o077:
            raise FixtureError("The credential file must be readable only by its owner.")
        if path.stat().st_size > limit:
            raise FixtureError("Fixture input exceeds the supported size.")
        return json.loads(path.read_text(encoding="utf-8"))
    except FixtureError:
        raise
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise FixtureError("Fixture input could not be read as valid JSON.") from None


def _check_windows_acl(path: Path, *, private: bool) -> None:
    if not private:
        return
    try:
        result = subprocess.run(["icacls", str(path)], capture_output=True, text=True, check=False, timeout=5)
        owner = subprocess.run(["whoami"], capture_output=True, text=True, check=True, timeout=5).stdout.strip().casefold()
    except (OSError, subprocess.SubprocessError):
        raise FixtureError("Could not verify the private fixture file permissions.") from None
    if result.returncode != 0:
        raise FixtureError("Could not verify the private fixture file permissions.")
    output = result.stdout.casefold()
    allowed = (owner, "nt authority\\system", "builtin\\administrators", "s-1-5-18", "s-1-5-32-544")
    for line in output.splitlines()[1:]:
        if "(" not in line:
            continue
        principal = line.split("(", 1)[0].strip().casefold().rstrip(":")
        if "(i)" in line.casefold() or any(x in principal for x in ("everyone", "\u05d1\u05d5\u05e8\u05d0", "authenticated users", "users")):
            raise FixtureError("The credential file has inherited or broadly shared permissions.")
        if not any(principal == item or principal.endswith("\\" + item) for item in allowed):
            raise FixtureError("The credential file grants access to an unexpected account.")


def validate_manifest(raw: Any, *, issuer: str, realm: str, client_secret: str) -> dict[str, Any]:
    if not isinstance(raw, dict) or set(raw) != {"schemaVersion", "installationId", "realm", "issuer", "clientId", "callbackUri", "webOrigin", "actors"}:
        raise FixtureError("The fixture manifest has an unsupported shape.")
    if raw["schemaVersion"] != SCHEMA_VERSION:
        raise FixtureError("The fixture manifest version is not supported.")
    try:
        installation_id = str(UUID(raw["installationId"]))
    except (ValueError, TypeError, AttributeError):
        raise FixtureError("The fixture installation ID must be a UUID.") from None
    if raw["installationId"] != installation_id:
        raise FixtureError("The fixture installation ID must use canonical UUID form.")
    if not isinstance(realm, str) or not re.fullmatch(r"vmms-role-review-[a-z0-9]{8,20}", realm) or realm != raw["realm"]:
        raise FixtureError("The fixture realm name is not allowed.")
    parsed_issuer = urlsplit(issuer)
    if parsed_issuer.scheme != "http" or parsed_issuer.hostname not in LOOPBACK or parsed_issuer.username or parsed_issuer.password or parsed_issuer.query or parsed_issuer.fragment or parsed_issuer.path != f"/realms/{realm}":
        raise FixtureError("The identity issuer must be the exact loopback fixture realm.")
    if issuer.rstrip("/") != raw["issuer"]:
        raise FixtureError("The issuer in the manifest does not match the configured fixture issuer.")
    if not isinstance(client_secret, str) or len(client_secret) < 32:
        raise FixtureError("A private fixture client secret is required.")
    if not isinstance(raw["clientId"], str) or not re.fullmatch(r"vmms-role-review-[a-z0-9-]{1,40}", raw["clientId"]):
        raise FixtureError("The fixture client ID is not allowed.")
    callback = _exact_loopback_url(raw["callbackUri"], "callback")
    web_origin = _exact_loopback_origin(raw["webOrigin"])
    if callback.hostname != web_origin.hostname and {callback.hostname, web_origin.hostname} != {"localhost", "127.0.0.1"}:
        raise FixtureError("The callback and web app must use the same loopback host.")
    if not callback.path.endswith("/api/v1/auth/oidc/callback"):
        raise FixtureError("The callback path does not match the VMMS OIDC endpoint.")
    actors = raw["actors"]
    if not isinstance(actors, list) or not 1 <= len(actors) <= 32:
        raise FixtureError("The fixture must contain between 1 and 32 synthetic identities.")
    keys: set[str] = set()
    usernames: set[str] = set()
    emails: set[str] = set()
    normalized = []
    for actor in actors:
        if not isinstance(actor, dict) or set(actor) != {"key", "username", "displayName", "email"}:
            raise FixtureError("Each actor must contain only a key and generic identity fields.")
        key = actor["key"]
        username = actor["username"]
        display_name = actor["displayName"]
        email = actor["email"]
        if not isinstance(key, str) or not re.fullmatch(r"p(?:0[1-9]|[12][0-9]|3[0-2])", key) or key in keys:
            raise FixtureError("Fixture actor keys must be unique opaque slots from p01 to p32.")
        if not isinstance(username, str) or not re.fullmatch(r"vmms\.review\.(?:0[1-9]|[12][0-9]|3[0-2])", username) or username in usernames:
            raise FixtureError("Fixture usernames must use the generic VMMS review account format.")
        if not isinstance(display_name, str) or not 2 <= len(display_name.strip()) <= 80:
            raise FixtureError("Fixture display names must be short generic labels.")
        if not isinstance(email, str) or not re.fullmatch(r"[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.(?:test|invalid)", email, flags=re.IGNORECASE) or email.casefold() in emails:
            raise FixtureError("Fixture email addresses must be unique reserved test addresses.")
        number = key[1:]
        if username != f"vmms.review.{number}" or display_name.strip() != f"Workshop Rehearsal {number}" or email.casefold() != f"review{number}@example.test":
            raise FixtureError("Synthetic identity labels must match their generic slot; real-person fields are not allowed.")
        keys.add(key)
        usernames.add(username)
        emails.add(email.casefold())
        normalized.append({"key": key, "username": username, "displayName": display_name.strip(), "email": email.casefold()})
    return {"schemaVersion": SCHEMA_VERSION, "installationId": installation_id, "realm": realm, "issuer": issuer.rstrip("/"), "clientId": raw["clientId"], "callbackUri": raw["callbackUri"], "webOrigin": raw["webOrigin"], "actors": normalized}


def _exact_loopback_url(value: Any, label: str):
    if not isinstance(value, str):
        raise FixtureError(f"The {label} URL is invalid.")
    parsed = urlsplit(value)
    if parsed.scheme != "http" or parsed.hostname not in LOOPBACK or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.port is None:
        raise FixtureError(f"The {label} URL must be an exact loopback HTTP URL with a port.")
    return parsed


def _exact_loopback_origin(value: Any):
    parsed = _exact_loopback_url(value, "web origin")
    canonical = f"{parsed.scheme}://{parsed.netloc}"
    if parsed.path not in ("", "/") or value != canonical:
        raise FixtureError("The web origin must be a canonical origin without a path.")
    return parsed


def validate_credentials(raw: Any, actors: list[dict[str, str]]) -> dict[str, str]:
    if not isinstance(raw, dict) or set(raw) != {"actors"} or not isinstance(raw["actors"], dict):
        raise FixtureError("The private credential file has an unsupported shape.")
    expected = {actor["key"] for actor in actors}
    if set(raw["actors"]) != expected:
        raise FixtureError("The private credential file does not match the manifest actors.")
    result = {}
    for key, password in raw["actors"].items():
        if not isinstance(password, str) or len(password) < 12 or len(password) > 256 or "\n" in password or "\r" in password:
            raise FixtureError("A synthetic account credential is missing or invalid.")
        result[key] = password
    return result


def _json_request(opener, url: str, *, method: str = "GET", token: str | None = None, body: Any = None, form: dict[str, str] | None = None, allowed: tuple[int, ...] = (200,)):
    headers = {"Accept": "application/json"}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if form is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        data = urlencode(form).encode("utf-8")
    elif body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body, separators=(",", ":")).encode("utf-8")
    try:
        with opener.open(Request(url, data=data, headers=headers, method=method), timeout=10) as response:
            payload = response.read()
            if response.status not in allowed:
                path = urlsplit(url).path
                raise FixtureError(f"The local identity provider returned HTTP {response.status} for {method} {path}.")
            return response.status, response.headers, json.loads(payload) if payload else None
    except HTTPError as error:
        if error.code in allowed:
            try:
                payload = error.read()
                return error.code, error.headers, json.loads(payload) if payload else None
            finally:
                error.close()
        if error.code == 404 and 404 in allowed:
            error.close()
            return 404, error.headers, None
        if 300 <= error.code < 400:
            error.close()
            raise FixtureError("The local identity provider attempted an unexpected redirect.") from None
        error.close()
        raise FixtureError(f"The local identity provider request failed ({error.code}).") from None
    except (URLError, TimeoutError, OSError, json.JSONDecodeError):
        raise FixtureError("Could not reach the local identity provider or read its response.") from None


def _require_object(value: Any, message: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise FixtureError(message)
    return value


def _attribute(attrs: Any, name: str) -> Any:
    if not isinstance(attrs, dict):
        return None
    value = attrs.get(name)
    return value[0] if isinstance(value, list) and len(value) == 1 else value


def _admin_token(opener, issuer: str, username: str, password: str) -> str:
    # This password grant authenticates only the local Keycloak bootstrap admin
    # to its admin-cli endpoint. Fixture users sign in through browser OIDC only.
    origin = urlsplit(issuer)
    token_url = f"{origin.scheme}://{origin.netloc}/realms/master/protocol/openid-connect/token"
    _, _, data = _json_request(opener, token_url, method="POST", form={"grant_type": "password", "client_id": "admin-cli", "username": username, "password": password}, allowed=(200,))
    token = _require_object(data, "The local identity provider returned an invalid admin-token response.").get("access_token")
    if not isinstance(token, str) or not token:
        raise FixtureError("The local identity provider did not issue a local admin token.")
    return token


def provision(manifest: dict[str, Any], passwords: dict[str, str], *, admin_username: str, admin_password: str, client_secret: str, opener=None) -> dict[str, Any]:
    opener = opener or build_opener(_NoRedirect())
    manifest = validate_manifest(manifest, issuer=manifest.get("issuer"), realm=manifest.get("realm"), client_secret=client_secret)
    token = _admin_token(opener, manifest["issuer"], admin_username, admin_password)
    base = f"{manifest['issuer'].split('/realms/', 1)[0]}/admin/realms"
    realm_path = f"{base}/{quote(manifest['realm'], safe='')}"
    code, _, existing_realm = _json_request(opener, realm_path, token=token, allowed=(200, 404))
    if code == 404:
        body = {"realm": manifest["realm"], "enabled": True, "registrationAllowed": False, "registrationEmailAsUsername": False, "loginWithEmailAllowed": True, "duplicateEmailsAllowed": False, "editUsernameAllowed": False, "resetPasswordAllowed": False, "rememberMe": False, "verifyEmail": False, "bruteForceProtected": True, "sslRequired": "external", "attributes": {MARKER: manifest["installationId"], "vmmsFixtureSchemaVersion": str(SCHEMA_VERSION)}}
        _json_request(opener, base, method="POST", token=token, body=body, allowed=(201,))
        code, _, existing_realm = _json_request(opener, realm_path, token=token, allowed=(200,))
    realm_obj = _require_object(existing_realm, "The local identity provider did not return the fixture realm.")
    attrs = realm_obj.get("attributes") if isinstance(realm_obj.get("attributes"), dict) else {}
    if realm_obj.get("realm") != manifest["realm"] or attrs.get(MARKER) != manifest["installationId"] or attrs.get("vmmsFixtureSchemaVersion") != str(SCHEMA_VERSION):
        raise FixtureError("An existing realm does not carry this fixture installation marker; no identities were changed.")

    # Keycloak 26 ignores custom user attributes unless the realm's user
    # profile allows them. Keep them editable only through the admin context;
    # fixture identities cannot edit their own ownership/readiness markers.
    profile_url = f"{realm_path}/users/profile"
    _, _, profile_data = _json_request(opener, profile_url, token=token, allowed=(200,))
    profile = _require_object(profile_data, "The local identity provider returned an invalid user-profile configuration.")
    if profile.get("unmanagedAttributePolicy") != "ADMIN_EDIT":
        profile["unmanagedAttributePolicy"] = "ADMIN_EDIT"
        _json_request(opener, profile_url, method="PUT", token=token, body=profile, allowed=(200, 204))
    _, _, verified_profile = _json_request(opener, profile_url, token=token, allowed=(200,))
    if _require_object(verified_profile, "The local identity provider returned an invalid user-profile configuration.").get("unmanagedAttributePolicy") != "ADMIN_EDIT":
        raise FixtureError("The isolated realm did not enable admin-only fixture ownership attributes.")

    clients_url = f"{realm_path}/clients?{urlencode({'clientId': manifest['clientId']})}"
    _, _, clients = _json_request(opener, clients_url, token=token, allowed=(200,))
    if not isinstance(clients, list) or len(clients) > 1:
        raise FixtureError("The fixture client identifier is ambiguous.")
    expected_client = {"clientId": manifest["clientId"], "name": "VMMS local role rehearsal", "enabled": True, "protocol": "openid-connect", "publicClient": False, "fullScopeAllowed": False, "standardFlowEnabled": True, "directAccessGrantsEnabled": False, "serviceAccountsEnabled": False, "clientAuthenticatorType": "client-secret", "secret": client_secret, "redirectUris": [manifest["callbackUri"]], "webOrigins": [manifest["webOrigin"]], "attributes": {CLIENT_MARKER: manifest["installationId"]}}
    if not clients:
        _, _, _ = _json_request(opener, f"{realm_path}/clients", method="POST", token=token, body=expected_client, allowed=(201,))
        _, _, clients = _json_request(opener, clients_url, token=token, allowed=(200,))
    client = _require_object(clients[0], "The local identity provider returned an invalid fixture client.")
    client_uuid = client.get("id")
    attrs = client.get("attributes") if isinstance(client.get("attributes"), dict) else {}
    if not isinstance(client_uuid, str) or attrs.get(CLIENT_MARKER) != manifest["installationId"] or client.get("clientId") != manifest["clientId"]:
        raise FixtureError("An existing client does not carry this fixture installation marker; no identities were changed.")
    if client.get("fullScopeAllowed") is not False:
        client["fullScopeAllowed"] = False
        _json_request(opener, f"{realm_path}/clients/{quote(client_uuid, safe='')}", method="PUT", token=token, body=client, allowed=(204,))
        _, _, client = _json_request(opener, clients_url, token=token, allowed=(200,))
        if not isinstance(client, list) or len(client) != 1:
            raise FixtureError("The marked fixture client could not be re-read after updating its scope policy.")
        client = _require_object(client[0], "The local identity provider returned an invalid fixture client.")
        if client.get("fullScopeAllowed") is not False:
            raise FixtureError("The isolated fixture client did not disable broad client scopes.")
    if client.get("redirectUris") != [manifest["callbackUri"]] or client.get("webOrigins") != [manifest["webOrigin"]] or client.get("directAccessGrantsEnabled") is not False or client.get("publicClient") is not False:
        raise FixtureError("The existing fixture client does not match the exact local callback policy.")
    _, _, current_secret = _json_request(opener, f"{realm_path}/clients/{quote(client_uuid, safe='')}/client-secret", token=token, allowed=(200,))
    secret_value = _require_object(current_secret, "The local identity provider returned an invalid fixture client secret record.").get("value")
    if secret_value != client_secret:
        raise FixtureError("The fixture client secret does not match its private local configuration.")

    actors_receipt = []
    for actor in manifest["actors"]:
        users_url = f"{realm_path}/users?{urlencode({'username': actor['username'], 'exact': 'true'})}"
        _, _, users = _json_request(opener, users_url, token=token, allowed=(200,))
        if not isinstance(users, list) or len(users) > 1:
            raise FixtureError("A fixture username is ambiguous in its isolated realm.")
        if not users:
            user_body = {"username": actor["username"], "email": actor["email"], "firstName": actor["displayName"], "lastName": "Local Fixture", "enabled": True, "emailVerified": True, "attributes": {MARKER: [manifest["installationId"]], ACTOR_KEY: [actor["key"]], PASSWORD_READY: ["false"]}}
            _, headers, _ = _json_request(opener, f"{realm_path}/users", method="POST", token=token, body=user_body, allowed=(201,))
            location = headers.get("Location") or headers.get("location")
            if not location:
                raise FixtureError("The local identity provider did not return a fixture identity reference.")
            subject = location.rstrip("/").rsplit("/", 1)[-1]
            users = [{"id": subject}]
        subject = users[0].get("id")
        if not isinstance(subject, str) or not subject:
            raise FixtureError("The local identity provider returned an invalid fixture subject.")
        user_url = f"{realm_path}/users/{quote(subject, safe='')}"
        _, _, user_data = _json_request(opener, user_url, token=token, allowed=(200,))
        user = _require_object(user_data, "The local identity provider returned an invalid fixture identity.")
        user_attrs = user.get("attributes") if isinstance(user.get("attributes"), dict) else {}
        if user.get("id") != subject or user.get("username") != actor["username"] or user.get("enabled") is not True or _attribute(user_attrs, MARKER) != manifest["installationId"] or _attribute(user_attrs, ACTOR_KEY) != actor["key"] or user.get("email", "").casefold() != actor["email"].casefold():
            raise FixtureError("An identity with this username is not owned by this fixture; no credentials were changed.")
        ready = _attribute(user_attrs, PASSWORD_READY)
        if ready not in ("true", ["true"]):
            reset_url = f"{user_url}/reset-password"
            _json_request(opener, reset_url, method="PUT", token=token, body={"type": "password", "value": passwords[actor["key"]], "temporary": False}, allowed=(204,))
            merged_attrs = dict(user_attrs)
            merged_attrs[PASSWORD_READY] = ["true"]
            user["attributes"] = merged_attrs
            _json_request(opener, user_url, method="PUT", token=token, body=user, allowed=(204,))
        actors_receipt.append({"key": actor["key"], "subject": subject})
    return {"schemaVersion": SCHEMA_VERSION, "installationId": manifest["installationId"], "issuer": manifest["issuer"], "clientId": manifest["clientId"], "actors": actors_receipt}


def _write_private_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() or path.is_symlink():
        existing = _read_json_file(path, limit=MAX_CREDENTIAL_BYTES, private=True)
        if existing != value:
            raise FixtureError("The existing fixture receipt differs from the verified identities; refusing to replace it.")
        return
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", newline="\n", dir=path.parent, prefix=".fixture-receipt-", delete=False) as stream:
            temp_path = Path(stream.name)
            json.dump(value, stream, ensure_ascii=False, separators=(",", ":"))
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        if os.name != "nt":
            os.chmod(temp_path, 0o600)
        if os.name == "nt":
            _restrict_windows_file(temp_path)
        temp_path.replace(path)
    except (OSError, subprocess.SubprocessError):
        if temp_path:
            temp_path.unlink(missing_ok=True)
        raise FixtureError("Could not securely write the fixture receipt.") from None


def _restrict_windows_file(path: Path) -> None:
    try:
        owner = subprocess.run(["whoami"], capture_output=True, text=True, check=True, timeout=5).stdout.strip()
        subprocess.run(["icacls", str(path), "/inheritance:r", "/grant:r", f"{owner}:(R,W)", "NT AUTHORITY\\SYSTEM:(F)", "BUILTIN\\Administrators:(F)"], capture_output=True, text=True, check=True, timeout=5)
        _check_windows_acl(path, private=True)
    except (OSError, subprocess.SubprocessError):
        path.unlink(missing_ok=True)
        raise FixtureError("Could not restrict the fixture receipt file permissions.") from None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--credentials-file", required=True, type=Path)
    parser.add_argument("--receipt", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        issuer = os.environ.get("RG_FIXTURE_ISSUER", "")
        realm = os.environ.get("RG_FIXTURE_REALM", "")
        client_secret = os.environ.get("RG_FIXTURE_CLIENT_SECRET", "")
        admin_username = os.environ.get("RG_FIXTURE_ADMIN_USERNAME", "")
        admin_password = os.environ.get("RG_FIXTURE_ADMIN_PASSWORD", "")
        if not admin_username or not admin_password:
            raise FixtureError("Local fixture admin credentials must be supplied through the process environment.")
        raw = _read_json_file(args.manifest, limit=MAX_MANIFEST_BYTES, private=False)
        manifest = validate_manifest(raw, issuer=issuer, realm=realm, client_secret=client_secret)
        credential_raw = _read_json_file(args.credentials_file, limit=MAX_CREDENTIAL_BYTES, private=True)
        passwords = validate_credentials(credential_raw, manifest["actors"])
        receipt = provision(manifest, passwords, admin_username=admin_username, admin_password=admin_password, client_secret=client_secret)
        _write_private_json(args.receipt, receipt)
        print(f"Provisioned {len(receipt['actors'])} marked synthetic identities in the isolated local fixture realm. No product roles or grants were created.")
        return 0
    except FixtureError as error:
        print(f"Local fixture provisioning stopped: {error}", file=sys.stderr)
        return 2
    except Exception:
        print("Local fixture provisioning stopped after an unexpected error. No credential values were displayed.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
