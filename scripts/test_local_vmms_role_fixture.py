from __future__ import annotations

import importlib.util
import json
import os
import stat
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

SCRIPT = Path(__file__).with_name("provision-local-vmms-role-fixture.py")
SPEC = importlib.util.spec_from_file_location("role_fixture", SCRIPT)
assert SPEC and SPEC.loader
FIXTURE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(FIXTURE)

INSTALLATION_ID = "8b74fa1d-32ad-4bf0-a0f1-49edb68e98b0"


def sample_manifest(issuer: str) -> dict:
    return {
        "schemaVersion": 1,
        "installationId": INSTALLATION_ID,
        "realm": "vmms-role-review-a1b2c3d4",
        "issuer": issuer,
        "clientId": "vmms-role-review-v1",
        "callbackUri": "http://127.0.0.1:14100/api/v1/auth/oidc/callback",
        "webOrigin": "http://127.0.0.1:15173",
        "actors": [{
            "key": "p01",
            "username": "vmms.review.01",
            "displayName": "Workshop Rehearsal 01",
            "email": "review01@example.test",
        }],
    }


class FakeKeycloak:
    def __init__(self):
        self.realm = None
        self.profile = {"attributes": [], "groups": [], "unmanagedAttributePolicy": "DISABLED"}
        self.client = None
        self.users = {}
        self.password_resets = []
        self.user_update_count = 0
        self.redirect_token = False
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def _send(self, status: int, body=None, headers=None):
                payload = json.dumps(body).encode() if body is not None else b""
                self.send_response(status)
                self.send_header("Content-Length", str(len(payload)))
                if body is not None:
                    self.send_header("Content-Type", "application/json")
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.end_headers()
                if payload:
                    self.wfile.write(payload)

            def _body(self):
                length = int(self.headers.get("Content-Length", "0"))
                return json.loads(self.rfile.read(length)) if length else None

            def do_POST(self):
                path = urlsplit(self.path).path
                if path == "/realms/master/protocol/openid-connect/token":
                    if fake.redirect_token:
                        self.send_response(302)
                        self.send_header("Location", "http://example.org/steal")
                        self.end_headers()
                    else:
                        self._send(200, {"access_token": "fake-admin-access-token"})
                    return
                if path == "/admin/realms":
                    fake.realm = self._body()
                    self._send(201)
                    return
                if path == "/admin/realms/vmms-role-review-a1b2c3d4/clients":
                    fake.client = {**self._body(), "id": "fake-client-id"}
                    self._send(201)
                    return
                if path == "/admin/realms/vmms-role-review-a1b2c3d4/users":
                    body = self._body()
                    subject = f"fake-subject-{len(fake.users) + 1}"
                    fake.users[body["username"]] = {**body, "id": subject}
                    self._send(201, headers={"Location": f"http://127.0.0.1/admin/realms/vmms-role-review-a1b2c3d4/users/{subject}"})
                    return
                self._send(404)

            def do_GET(self):
                path = urlsplit(self.path).path
                query = parse_qs(urlsplit(self.path).query)
                if path == "/admin/realms/vmms-role-review-a1b2c3d4":
                    if fake.realm is None:
                        self._send(404)
                    else:
                        self._send(200, fake.realm)
                    return
                if path == "/admin/realms/vmms-role-review-a1b2c3d4/users/profile":
                    self._send(200, fake.profile)
                    return
                if path == "/admin/realms/vmms-role-review-a1b2c3d4/clients":
                    client_id = query.get("clientId", [None])[0]
                    self._send(200, [fake.client] if fake.client and fake.client["clientId"] == client_id else [])
                    return
                if path == "/admin/realms/vmms-role-review-a1b2c3d4/clients/fake-client-id/client-secret":
                    self._send(200, {"value": fake.client["secret"]})
                    return
                if path == "/admin/realms/vmms-role-review-a1b2c3d4/users":
                    username = query.get("username", [None])[0]
                    user = fake.users.get(username)
                    self._send(200, [{"id": user["id"]}] if user else [])
                    return
                if path.startswith("/admin/realms/vmms-role-review-a1b2c3d4/users/"):
                    subject = path.rsplit("/", 1)[-1]
                    user = next((item for item in fake.users.values() if item["id"] == subject), None)
                    self._send(200, user if user else {})
                    return
                self._send(404)

            def do_PUT(self):
                if urlsplit(self.path).path == "/admin/realms/vmms-role-review-a1b2c3d4/users/profile":
                    fake.profile = self._body()
                    self._send(200, fake.profile)
                    return
                path = urlsplit(self.path).path
                if path == "/admin/realms/vmms-role-review-a1b2c3d4/clients/fake-client-id":
                    fake.client.update(self._body())
                    self._send(204)
                    return
                if path.endswith("/reset-password"):
                    subject = path.split("/")[-2]
                    password = self._body()["value"]
                    fake.password_resets.append((subject, password))
                    self._send(204)
                    return
                if path.startswith("/admin/realms/vmms-role-review-a1b2c3d4/users/"):
                    subject = path.rsplit("/", 1)[-1]
                    user = next((item for item in fake.users.values() if item["id"] == subject), None)
                    if user:
                        user.update(self._body())
                        fake.user_update_count += 1
                    self._send(204)
                    return
                self._send(404)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.origin = f"http://127.0.0.1:{self.server.server_port}"

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)


class RoleFixtureCliTests(unittest.TestCase):
    def test_identity_receipt_repeat_is_read_only_and_mismatch_is_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "identity-receipt.json"
            receipt = {"schemaVersion": 1, "installationId": INSTALLATION_ID, "actors": [{"key": "p01", "subject": "synthetic-subject"}]}
            FIXTURE._write_private_json(path, receipt)
            FIXTURE._write_private_json(path, receipt)
            with self.assertRaisesRegex(FIXTURE.FixtureError, "differs from the verified identities"):
                FIXTURE._write_private_json(path, {**receipt, "actors": []})
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), receipt)

    def test_manifest_rejects_non_loopback_and_non_opaque_product_identity(self):
        with self.assertRaises(FIXTURE.FixtureError):
            FIXTURE.validate_manifest(sample_manifest("https://identity.example/realms/vmms-role-review-a1b2c3d4"), issuer="https://identity.example/realms/vmms-role-review-a1b2c3d4", realm="vmms-role-review-a1b2c3d4", client_secret="x" * 32)
        with self.assertRaises(FIXTURE.FixtureError):
            FIXTURE.validate_manifest(sample_manifest("http://localhost:18080/realms/vmms-role-review-a1b2c3d4"), issuer="http://localhost:18080/realms/vmms-role-review-a1b2c3d4", realm="vmms-role-review-a1b2c3d4", client_secret="x" * 32)
        manifest = sample_manifest("http://127.0.0.1:18080/realms/vmms-role-review-a1b2c3d4")
        manifest["actors"][0]["key"] = "operator"
        with self.assertRaises(FIXTURE.FixtureError):
            FIXTURE.validate_manifest(manifest, issuer=manifest["issuer"], realm=manifest["realm"], client_secret="x" * 32)

    def test_creates_marked_realm_exact_client_and_identity_without_exposing_password(self):
        fake = FakeKeycloak()
        try:
            manifest = FIXTURE.validate_manifest(sample_manifest(fake.origin + "/realms/vmms-role-review-a1b2c3d4"), issuer=fake.origin + "/realms/vmms-role-review-a1b2c3d4", realm="vmms-role-review-a1b2c3d4", client_secret="client-secret-" + "x" * 40)
            password = "synthetic-only-password-01"
            receipt = FIXTURE.provision(manifest, {"p01": password}, admin_username="local-admin", admin_password="local-admin-password", client_secret="client-secret-" + "x" * 40)
            self.assertEqual(receipt["actors"], [{"key": "p01", "subject": "fake-subject-1"}])
            self.assertEqual(fake.realm["attributes"][FIXTURE.MARKER], INSTALLATION_ID)
            self.assertEqual(fake.profile["unmanagedAttributePolicy"], "ADMIN_EDIT")
            self.assertEqual(fake.client["redirectUris"], [manifest["callbackUri"]])
            self.assertIs(fake.client["directAccessGrantsEnabled"], False)
            self.assertIs(fake.client["fullScopeAllowed"], False)
            self.assertEqual(fake.password_resets, [("fake-subject-1", password)])
            self.assertEqual(fake.users["vmms.review.01"]["attributes"][FIXTURE.MARKER], [INSTALLATION_ID])
            self.assertEqual(fake.users["vmms.review.01"]["attributes"][FIXTURE.ACTOR_KEY], ["p01"])
            self.assertEqual(fake.users["vmms.review.01"]["attributes"][FIXTURE.PASSWORD_READY], ["true"])
            self.assertNotIn(password, json.dumps(receipt))
            self.assertNotIn(password, json.dumps(fake.users))
        finally:
            fake.close()

    def test_repeat_does_not_reset_password_after_ready_marker(self):
        fake = FakeKeycloak()
        try:
            issuer = fake.origin + "/realms/vmms-role-review-a1b2c3d4"
            manifest = FIXTURE.validate_manifest(sample_manifest(issuer), issuer=issuer, realm="vmms-role-review-a1b2c3d4", client_secret="client-secret-" + "x" * 40)
            creds = {"p01": "synthetic-only-password-02"}
            first = FIXTURE.provision(manifest, creds, admin_username="local-admin", admin_password="local-admin-password", client_secret="client-secret-" + "x" * 40)
            resets_after_first = len(fake.password_resets)
            second = FIXTURE.provision(manifest, creds, admin_username="local-admin", admin_password="local-admin-password", client_secret="client-secret-" + "x" * 40)
            self.assertEqual(first, second)
            self.assertEqual(len(fake.password_resets), resets_after_first)
        finally:
            fake.close()

    def test_username_collision_without_installation_marker_stops_before_reset(self):
        fake = FakeKeycloak()
        try:
            fake.realm = {"realm": "vmms-role-review-a1b2c3d4", "attributes": {FIXTURE.MARKER: INSTALLATION_ID, "vmmsFixtureSchemaVersion": "1"}}
            fake.client = {"id": "fake-client-id", "clientId": "vmms-role-review-v1", "secret": "client-secret-" + "x" * 40, "redirectUris": ["http://127.0.0.1:14100/api/v1/auth/oidc/callback"], "webOrigins": ["http://127.0.0.1:15173"], "directAccessGrantsEnabled": False, "publicClient": False, "attributes": {FIXTURE.CLIENT_MARKER: INSTALLATION_ID}}
            fake.users["vmms.review.01"] = {"id": "unrelated-subject", "username": "vmms.review.01", "enabled": True, "email": "unrelated@example.test", "attributes": {}}
            issuer = fake.origin + "/realms/vmms-role-review-a1b2c3d4"
            manifest = FIXTURE.validate_manifest(sample_manifest(issuer), issuer=issuer, realm="vmms-role-review-a1b2c3d4", client_secret="client-secret-" + "x" * 40)
            with self.assertRaisesRegex(FIXTURE.FixtureError, "not owned by this fixture"):
                FIXTURE.provision(manifest, {"p01": "synthetic-only-password-03"}, admin_username="local-admin", admin_password="local-admin-password", client_secret="client-secret-" + "x" * 40)
            self.assertEqual(fake.password_resets, [])
        finally:
            fake.close()

    def test_credentials_file_rejects_broad_permissions(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "private.json"
            path.write_text('{"actors":{"p01":"long-synthetic-password"}}', encoding="utf-8")
            if os.name == "nt":
                FIXTURE._restrict_windows_file(path)
                parsed = FIXTURE._read_json_file(path, limit=FIXTURE.MAX_CREDENTIAL_BYTES, private=True)
                self.assertEqual(parsed["actors"]["p01"], "long-synthetic-password")
            else:
                path.chmod(stat.S_IRUSR | stat.S_IWUSR | stat.S_IRGRP)
                with self.assertRaisesRegex(FIXTURE.FixtureError, "readable only by its owner"):
                    FIXTURE._read_json_file(path, limit=FIXTURE.MAX_CREDENTIAL_BYTES, private=True)

    def test_admin_redirect_is_not_followed(self):
        fake = FakeKeycloak()
        fake.redirect_token = True
        try:
            issuer = fake.origin + "/realms/vmms-role-review-a1b2c3d4"
            manifest = FIXTURE.validate_manifest(sample_manifest(issuer), issuer=issuer, realm="vmms-role-review-a1b2c3d4", client_secret="client-secret-" + "x" * 40)
            with self.assertRaisesRegex(FIXTURE.FixtureError, "unexpected redirect"):
                FIXTURE.provision(manifest, {"p01": "synthetic-only-password-04"}, admin_username="local-admin", admin_password="local-admin-password", client_secret="client-secret-" + "x" * 40)
        finally:
            fake.close()


if __name__ == "__main__":
    unittest.main()
