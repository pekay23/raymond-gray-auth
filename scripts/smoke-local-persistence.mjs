import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const project = `rg-auth-idp001-${randomBytes(5).toString("hex")}`;
const temporaryDirectory = await mkdtemp(join(tmpdir(), "rg-auth-persistence-"));
const environmentFile = join(temporaryDirectory, "local.env");
const evidenceFile = resolve(root, "docs/verification/persistence-results.json");
const checks = [];
const generatedSecrets = [];
let cleanupMode = "compose-down";
let composeStarted = false;

function runDocker(args) {
  const result = spawnSync("docker", args, { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    let details = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
    for (const value of generatedSecrets) details = details.replaceAll(value, "[redacted]");
    throw new Error(`Docker ${args[0]} failed with exit code ${result.status}: ${details.trim().slice(-1_000)}`);
  }
  return result.stdout.trim();
}

function runCompose(args) {
  const result = spawnSync("docker", [
    "compose",
    "--project-name", project,
    "--env-file", environmentFile,
    "--file", join(root, "compose.yaml"),
    ...args,
  ], { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    let details = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
    for (const value of generatedSecrets) details = details.replaceAll(value, "[redacted]");
    throw new Error(`Docker Compose ${args[0]} failed with exit code ${result.status}: ${details.trim().slice(-1_200)}`);
  }
}

function record(name, result) {
  checks.push({ name, result });
  if (result !== "VERIFIED") throw new Error(name);
  process.stdout.write(`VERIFIED: ${name}\n`);
}

async function freeLoopbackPort() {
  return await new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Could not allocate a local port."));
      server.close((error) => error ? reject(error) : resolvePort(address.port));
    });
  });
}

async function waitForIssuer(url, timeoutMs = 600_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
      if (response.ok) {
        const discovery = await response.json();
        if (discovery.issuer === url.replace("/.well-known/openid-configuration", "")) return discovery.issuer;
      }
    } catch {
      // Keycloak's first boot takes longer on some developer machines.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 2_000));
  }
  throw new Error("The disposable Keycloak realm did not become ready before the startup deadline.");
}

async function leftoverResources() {
  const resources = [
    ["container", ["ps", "-aq", "--filter", `label=com.docker.compose.project=${project}`]],
    ["volume", ["volume", "ls", "-q", "--filter", `label=com.docker.compose.project=${project}`]],
    ["network", ["network", "ls", "-q", "--filter", `label=com.docker.compose.project=${project}`]],
  ];
  const found = [];
  for (const [kind, args] of resources) {
    const result = spawnSync("docker", args, { cwd: root, encoding: "utf8" });
    if (result.error || result.status !== 0) throw new Error(`Could not verify disposable ${kind} cleanup.`);
    if (result.stdout.trim()) found.push(kind);
  }
  return found;
}

function removeComposeOwnedResources() {
  const resources = [
    { kind: "container", list: ["ps", "-aq", "--filter", `label=com.docker.compose.project=${project}`], inspect: ["inspect", "--format", '{{ index .Config.Labels "com.docker.compose.project" }}|{{ .Name }}'], remove: ["rm", "--force"], prefix: `/${project}-` },
    { kind: "volume", list: ["volume", "ls", "-q", "--filter", `label=com.docker.compose.project=${project}`], inspect: ["volume", "inspect", "--format", '{{ index .Labels "com.docker.compose.project" }}|{{ .Name }}'], remove: ["volume", "rm"], prefix: `${project}_` },
    { kind: "network", list: ["network", "ls", "-q", "--filter", `label=com.docker.compose.project=${project}`], inspect: ["network", "inspect", "--format", '{{ index .Labels "com.docker.compose.project" }}|{{ .Name }}'], remove: ["network", "rm"], prefix: `${project}_` },
  ];
  for (const resource of resources) {
    const identifiers = runDocker(resource.list).split(/\s+/).filter(Boolean);
    for (const identifier of identifiers) {
      const [label, name] = runDocker([...resource.inspect, identifier]).split("|");
      if (label !== project || !name?.startsWith(resource.prefix)) {
        throw new Error(`Refusing to remove an unexpected ${resource.kind} during disposable cleanup.`);
      }
      runDocker([...resource.remove, identifier]);
    }
  }
}

const port = await freeLoopbackPort();
const secret = () => {
  const value = randomBytes(36).toString("base64url");
  generatedSecrets.push(value);
  return value;
};
await writeFile(environmentFile, [
  "KC_BOOTSTRAP_ADMIN_USERNAME=synthetic-local-admin",
  `KC_BOOTSTRAP_ADMIN_PASSWORD=${secret()}`,
  "POSTGRES_DB=auth_persistence_test",
  "POSTGRES_USER=auth_persistence_test",
  `POSTGRES_PASSWORD=${secret()}`,
  `AUTH_KEYCLOAK_PORT=${port}`,
  "",
].join("\n"), { mode: 0o600 });

const discoveryUrl = `http://127.0.0.1:${port}/realms/raymond-gray-dev/.well-known/openid-configuration`;
let failure;
try {
  composeStarted = true;
  runCompose(["up", "-d"]);
  const beforeRestart = await waitForIssuer(discoveryUrl);
  record("Synthetic realm imports and publishes its OIDC issuer on a dedicated loopback port", "VERIFIED");

  runCompose(["restart", "keycloak"]);
  const afterRestart = await waitForIssuer(discoveryUrl);
  record("Realm and OIDC discovery remain available after restarting Keycloak against its persistent PostgreSQL volume", beforeRestart === afterRestart ? "VERIFIED" : "FAILED");
} catch (error) {
  failure = error;
} finally {
  if (composeStarted) {
    try {
      runCompose(["down", "--volumes", "--remove-orphans"]);
      const leftovers = await leftoverResources();
      cleanupMode = "compose-down";
      if (leftovers.length) throw new Error(`Disposable resources remain after Compose teardown: ${leftovers.join(", ")}.`);
      record("Disposable containers, database volume and network are removed without touching the shared local stack", "VERIFIED");
    } catch (error) {
      try {
        removeComposeOwnedResources();
        const leftovers = await leftoverResources();
        cleanupMode = "verified-project-label-fallback";
        if (leftovers.length) throw new Error(`Disposable resources remain after scoped cleanup: ${leftovers.join(", ")}.`);
        record("Disposable containers, database volume and network are removed without touching the shared local stack", "VERIFIED");
      } catch (cleanupError) {
        failure ??= new Error(`${error.message} Scoped cleanup fallback failed: ${cleanupError.message}`);
      }
    }
  }
  await rm(temporaryDirectory, { recursive: true, force: true });
}

const result = {
  recordedAt: new Date().toISOString(),
  scope: "Unique disposable Docker Compose project; synthetic credentials generated in an OS temporary directory; loopback-only Keycloak; no user accounts or production credentials.",
  keycloak: "26.8.2",
  cleanupMode,
  checks,
  errors: failure ? [failure.message] : [],
  result: failure || checks.some((check) => check.result !== "VERIFIED") ? "FAILED" : "VERIFIED",
};
await writeFile(evidenceFile, `${JSON.stringify(result, null, 2)}\n`);
if (failure || result.result !== "VERIFIED") {
  process.stderr.write(`FAILED: ${failure?.message ?? "One or more persistence checks failed."}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Evidence: ${evidenceFile}\n`);
}
