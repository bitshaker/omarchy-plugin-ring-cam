#!/usr/bin/env node

import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";

const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
const ringDirectory = process.env.OMARCHY_RING_MQTT_DIR || join(dataHome, "omarchy-ring", "ring-mqtt");
const statePath = join(ringDirectory, "ring-state.json");
const clientModule = process.env.OMARCHY_RING_CLIENT_MODULE
  || join(ringDirectory, "node_modules", "@tsightler", "ring-client-api", "lib", "rest-client.js");

function emit(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function safeMessage(error) {
  const value = error instanceof Error ? error.message : String(error || "Unknown error");
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);
}

// Ring wraps a refresh token as base64 JSON containing the credential in `rt`
// alongside the hardware id. When a sign-in does not actually yield a token,
// ring-client-api still hands back a wrapped value whose `rt` is undefined, so
// a truthiness check cannot tell a real credential from an empty shell. Decode
// and look for `rt` instead. A value that is not wrapped JSON is treated as a
// raw token, matching how ring-client-api itself falls back.
export function hasUsableRefreshToken(token) {
  if (typeof token !== "string" || token.trim().length === 0) return false;
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(token, "base64").toString("utf8"));
  } catch {
    return true;
  }
  if (!decoded || typeof decoded !== "object") return true;
  return typeof decoded.rt === "string" && decoded.rt.trim().length > 0;
}

export async function readState(targetPath = statePath) {
  try {
    const parsed = JSON.parse(await readFile(targetPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    if (error && error.code === "ENOENT") return {};
    throw new Error(`The saved Ring state cannot be read: ${safeMessage(error)}`);
  }
}

export async function writeState(state, targetPath = statePath) {
  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${targetPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
  await rename(temporaryPath, targetPath);
  await chmod(targetPath, 0o600);
}

async function startCameraService() {
  if (process.env.OMARCHY_RING_SKIP_SYSTEMD === "1") return;

  // A reconnect must also reload credentials in an already running service.
  for (const action of ["enable", "restart"]) {
    await new Promise((resolve, reject) => {
      const child = spawn("systemctl", ["--user", action, "omarchy-ring-mqtt.service"], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      let errorText = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", chunk => { errorText += chunk; });
      child.once("error", reject);
      child.once("exit", code => {
        if (code === 0) resolve();
        else reject(new Error(errorText.trim() || `systemctl exited with status ${code}`));
      });
    });
  }
}

export async function status(options = {}) {
  const targetPath = options.stateFile || statePath;
  const send = options.emitMessage || emit;
  try {
    const state = await readState(targetPath);
    send({ type: "status", authenticated: hasUsableRefreshToken(state.ring_token) });
  } catch (error) {
    send({ type: "status", authenticated: false, error: safeMessage(error) });
    if (!options.emitMessage) process.exitCode = 1;
  }
}

export async function interactive(options = {}) {
  const targetPath = options.stateFile || statePath;
  const send = options.emitMessage || emit;
  const inputStream = options.inputStream || process.stdin;
  const startService = options.startService || startCameraService;
  let state;
  let RingRestClient = options.RingRestClientClass;

  try {
    state = await readState(targetPath);
    if (!RingRestClient) ({ RingRestClient } = await import(pathToFileURL(clientModule).href));
  } catch (error) {
    send({ type: "fatal", message: safeMessage(error) });
    if (!options.emitMessage) process.exitCode = 1;
    return;
  }

  if (!state.systemId) {
    state.systemId = createHash("sha256").update(randomBytes(32)).digest("hex");
  }

  let restClient = null;
  let phase = "account";
  let busy = false;
  const input = createInterface({ input: inputStream, crlfDelay: Infinity, terminal: false });
  send({ type: "ready" });

  async function finish(refreshToken) {
    if (!hasUsableRefreshToken(refreshToken)) {
      send({
        type: "error",
        phase,
        message: "Ring did not return a usable authentication token. Please try signing in again.",
      });
      return;
    }
    state.ring_token = refreshToken;
    await writeState(state, targetPath);
    try {
      await startService();
      send({ type: "success", message: "Ring is connected. Cameras will appear as they are discovered." });
    } catch (error) {
      send({
        type: "success",
        message: `Ring authentication was saved, but the camera service could not start: ${safeMessage(error)}`,
        serviceWarning: true,
      });
    }
    if (restClient && typeof restClient.clearTimeouts === "function") restClient.clearTimeouts();
    input.close();
  }

  await new Promise(resolve => {
    input.once("close", resolve);
    input.on("line", async line => {
      if (busy) return;

      let request;
      try {
        request = JSON.parse(line);
      } catch {
        send({ type: "error", phase, message: "The authentication request was malformed. Please try again." });
        return;
      }

      if (request.action === "cancel") {
        input.close();
        return;
      }

      busy = true;
      try {
        if (request.action === "account") {
        const email = String(request.email || "").trim();
        const password = String(request.password || "");
        if (!email || !password) throw new Error("Enter both your Ring email address and password.");

        phase = "account";
        send({ type: "checking", phase, message: "Checking your Ring account…" });
        restClient = new RingRestClient({
          email,
          password,
          controlCenterDisplayName: `ring-mqtt-${state.systemId.slice(-5)}`,
          systemId: state.systemId,
        });

        try {
          const auth = await restClient.getCurrentAuth();
          if (auth && auth.refresh_token) await finish(auth.refresh_token);
          else throw new Error("Ring did not return an authentication token.");
        } catch (error) {
          if (restClient.using2fa) {
            phase = "code";
            send({
              type: "needs2fa",
              message: restClient.promptFor2fa || "Enter the verification code sent by Ring.",
            });
          } else {
            restClient = null;
            send({ type: "error", phase: "account", message: safeMessage(error) });
          }
        }
        } else if (request.action === "code") {
        const code = String(request.code || "").trim();
        if (!restClient || phase !== "code") throw new Error("Start sign-in again before entering a verification code.");
        if (!code) throw new Error("Enter the Ring verification code.");

        send({ type: "checking", phase: "code", message: "Verifying the code…" });
        try {
          const auth = await restClient.getAuth(code);
          if (!auth || !auth.refresh_token) throw new Error("Ring did not return an authentication token.");
          await finish(auth.refresh_token);
        } catch (error) {
          send({ type: "error", phase: "code", message: safeMessage(error) });
        }
        } else {
          throw new Error("Unknown authentication action.");
        }
      } catch (error) {
        send({ type: "error", phase, message: safeMessage(error) });
      } finally {
        busy = false;
      }
    });
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] === "status") await status();
  else await interactive();
}
