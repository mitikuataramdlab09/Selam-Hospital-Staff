import crypto from "node:crypto";
import type { Request } from "express";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from "@simplewebauthn/server";

export interface WebAuthnRequestContext {
  rpID: string;
  rpName: string;
  expectedOrigins: string[];
}

function stripHostPort(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return "localhost";
  if (trimmed.startsWith("[")) {
    const bracketEnd = trimmed.indexOf("]");
    if (bracketEnd > 1) {
      return trimmed.slice(1, bracketEnd);
    }
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx > 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

export function resolveWebAuthnContext(req: Request): WebAuthnRequestContext {
  const hostHeader = String(req.headers["x-forwarded-host"] || req.headers.host || "")
    .split(",")[0]
    .trim();

  const envRpId = String(process.env.WEBAUTHN_RP_ID || "").trim().toLowerCase();
  const rpID = envRpId || stripHostPort(hostHeader) || "localhost";
  const rpName = String(process.env.WEBAUTHN_RP_NAME || "Selam Hospital Cafeteria").trim();

  const origins = new Set<string>();
  const envOrigins = String(process.env.WEBAUTHN_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const o of envOrigins) {
    try {
      origins.add(new URL(o).origin);
    } catch {
      // ignore invalid env origin entries
    }
  }

  const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const proto = forwardedProto === "https" || req.secure ? "https" : "http";

  if (hostHeader) {
    const cleanHost = hostHeader.toLowerCase();
    origins.add(`${proto}://${cleanHost}`);
    const isLoopback = rpID === "localhost" || rpID === "127.0.0.1" || rpID === "::1";
    if (isLoopback) {
      origins.add(`http://${cleanHost}`);
      origins.add(`https://${cleanHost}`);
    }
  } else {
    origins.add("http://localhost:3000");
    origins.add("https://localhost:3000");
  }

  return {
    rpID,
    rpName,
    expectedOrigins: Array.from(origins),
  };
}

export function parseStoredOrigins(rawExpectedOrigin: string): string | string[] {
  const trimmed = String(rawExpectedOrigin || "").trim();
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed) as unknown;
      if (Array.isArray(arr)) {
        const clean = arr.filter((item): item is string => typeof item === "string" && item.length > 0);
        if (clean.length > 0) return clean;
      }
    } catch {
      // fall through
    }
  }
  return trimmed;
}

export function generateChallengeSecret(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export async function createPasskeyRegistrationOptions(params: {
  ctx: WebAuthnRequestContext;
  userId: string;
  username: string;
  userDisplayName: string;
  challenge: string;
  excludeCredentials: Array<{ id: string; transports?: string[] }>;
}): Promise<PublicKeyCredentialCreationOptionsJSON> {
  return generateRegistrationOptions({
    rpName: params.ctx.rpName,
    rpID: params.ctx.rpID,
    userID: new Uint8Array(Buffer.from(params.userId, "utf8")),
    userName: params.username,
    userDisplayName: params.userDisplayName,
    challenge: params.challenge,
    attestationType: "none",
    excludeCredentials: params.excludeCredentials.map((cred) => ({
      id: cred.id,
      transports: (cred.transports || []) as NonNullable<WebAuthnCredential["transports"]>,
    })),
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "required",
    },
    timeout: 120_000,
  });
}

export async function verifyPasskeyRegistration(params: {
  response: RegistrationResponseJSON;
  expectedChallenge: string;
  expectedOrigin: string | string[];
  expectedRPID: string;
}) {
  return verifyRegistrationResponse({
    response: params.response,
    expectedChallenge: params.expectedChallenge,
    expectedOrigin: params.expectedOrigin,
    expectedRPID: params.expectedRPID,
    requireUserPresence: true,
    requireUserVerification: true,
  });
}

export async function createPasskeyAuthenticationOptions(params: {
  ctx: WebAuthnRequestContext;
  challenge: string;
  allowCredentials: Array<{ id: string; transports?: string[] }>;
}): Promise<PublicKeyCredentialRequestOptionsJSON> {
  return generateAuthenticationOptions({
    rpID: params.ctx.rpID,
    challenge: params.challenge,
    userVerification: "required",
    allowCredentials: params.allowCredentials.map((cred) => ({
      id: cred.id,
      transports: (cred.transports || []) as NonNullable<WebAuthnCredential["transports"]>,
    })),
    timeout: 120_000,
  });
}

export async function verifyPasskeyAuthentication(params: {
  response: AuthenticationResponseJSON;
  expectedChallenge: string;
  expectedOrigin: string | string[];
  expectedRPID: string;
  credential: {
    id: string;
    publicKeyBase64Url: string;
    counter: number;
    transports: string[];
  };
}) {
  return verifyAuthenticationResponse({
    response: params.response,
    expectedChallenge: params.expectedChallenge,
    expectedOrigin: params.expectedOrigin,
    expectedRPID: params.expectedRPID,
    requireUserVerification: true,
    credential: {
      id: params.credential.id,
      publicKey: new Uint8Array(Buffer.from(params.credential.publicKeyBase64Url, "base64url")),
      counter: params.credential.counter,
      transports: params.credential.transports as WebAuthnCredential["transports"],
    },
  });
}
