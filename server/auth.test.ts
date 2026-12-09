import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { createApiApp } from "../server.ts";
import { openDatabase } from "./db.ts";
import {
  STRICT_PASSWORD_ERROR,
  authRateLimiter,
  computeTotpCode,
  createAccessToken,
  hashPassword,
  utcNowIso,
} from "./security.ts";
import {
  ApiError,
  apiRequest,
  confirmPasswordRecovery,
  getAccessToken,
  loginRequest,
  logoutRequest,
  requestPasswordRecovery,
  restoreSessionRequest,
  setSessionTokens,
} from "../src/services/api.ts";

let tempDir: string;
let dbPath: string;
let db: DatabaseSync;
let server: http.Server;
let baseUrl: string;

const SA_USERNAME = "superadmin.qa";
const SA_PASSWORD = "selamqapass";

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "selam-qa-"));
  dbPath = path.join(tempDir, "test_cafeteria.db");
  db = openDatabase(dbPath);
  authRateLimiter.clearAll();

  const app = createApiApp({ getDatabase: () => db });
  server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind ephemeral test server.");
  }
  baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function jsonReq(
  pathname: string,
  options: RequestInit = {}
): Promise<{ status: number; headers: Headers; body: any }> {
  const res = await fetch(`${baseUrl}${pathname}`, options);
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

function extractRefreshCookie(headers: Headers): string | null {
  const raw = headers.get("set-cookie");
  if (!raw) return null;
  const match = /selam_refresh_token=([^;]*)/.exec(raw);
  return match ? `selam_refresh_token=${match[1]}` : null;
}

describe("SELAM Cafeteria Super Admin Authentication & Security Verification", () => {
  test("1. Health check and SQLite database connectivity succeed", async () => {
    const res = await jsonReq("/health");
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "healthy");
    assert.equal(res.body.database, "connected");
    assert.equal(res.body.super_admin_initialized, false);
  });

  test("2. Bootstrap status starts open before Super Admin creation", async () => {
    const res = await jsonReq("/auth/bootstrap-status");
    assert.equal(res.status, 200);
    assert.equal(res.body.super_admin_initialized, false);
    assert.equal(res.body.setup_open, true);
  });

  test("3. First Super Admin setup succeeds, hashes password with scrypt, and permanently locks setup", async () => {
    const setupRes = await jsonReq("/auth/super-admin/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "QA Super Administrator",
        username: SA_USERNAME,
        password: SA_PASSWORD,
        confirm_password: SA_PASSWORD,
      }),
    });
    assert.equal(setupRes.status, 201);
    assert.equal(setupRes.body.username, SA_USERNAME);
    assert.equal(setupRes.body.is_super_admin, true);
    assert.equal(setupRes.body.role_name, "Super Admin");
    assert.equal(setupRes.body.is_active, true);

    const dbRow = db
      .prepare("SELECT password_hash, is_super_admin, is_initial_super_admin FROM users WHERE username = ?")
      .get(SA_USERNAME) as { password_hash: string; is_super_admin: number; is_initial_super_admin: number };
    assert.ok(dbRow.password_hash.startsWith("scrypt$"));
    assert.notEqual(dbRow.password_hash, SA_PASSWORD);
    assert.equal(dbRow.is_super_admin, 1);
    assert.equal(dbRow.is_initial_super_admin, 1);

    const bs = await jsonReq("/auth/bootstrap-status");
    assert.equal(bs.body.super_admin_initialized, true);
    assert.equal(bs.body.setup_open, false);

    // Duplicate setup must be blocked (403)
    const dupRes = await jsonReq("/auth/super-admin/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "Second Super",
        username: "second.super",
        password: SA_PASSWORD,
        confirm_password: SA_PASSWORD,
      }),
    });
    assert.equal(dupRes.status, 403);
  });

  test("4. Public self-registration endpoint is permanently disabled (403)", async () => {
    const res = await jsonReq("/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "attacker", password: SA_PASSWORD }),
    });
    assert.equal(res.status, 403);
  });

  test("5. Invalid username and invalid password return 401 and enforce account lockout after 5 attempts", async () => {
    authRateLimiter.clearAll();
    const badUser = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "nonexistent.admin",
        password: SA_PASSWORD,
        portal: "super_admin",
      }),
    });
    assert.equal(badUser.status, 401);

    for (let i = 0; i < 5; i += 1) {
      const badPass = await jsonReq("/auth/super-admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: SA_USERNAME,
          password: "WrongPassword!999",
          portal: "super_admin",
        }),
      });
      assert.equal(badPass.status, 401);
    }

    // 6th attempt even with valid password must be blocked with 429 lockout
    const lockedRes = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: SA_PASSWORD,
        portal: "super_admin",
      }),
    });
    assert.equal(lockedRes.status, 429);

    // Clear lockout for subsequent tests
    db.prepare("UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE username = ?").run(
      SA_USERNAME
    );
    authRateLimiter.clearAll();
  });

  test("6. Valid Super Admin login, strict portal separation, protected endpoints, cookie refresh CSRF, and logout revocation", async () => {
    // Super Admin rejected on staff portal
    const wrongPortal = await jsonReq("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: SA_PASSWORD,
        portal: "staff",
      }),
    });
    assert.equal(wrongPortal.status, 403);

    // Unauthenticated protected access rejected
    const unauthOverview = await jsonReq("/auth/super-admin/overview");
    assert.equal(unauthOverview.status, 401);
    const unauthUsers = await jsonReq("/users");
    assert.equal(unauthUsers.status, 401);

    // Valid Super Admin login
    const loginRes = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: SA_PASSWORD,
        portal: "super_admin",
        remember_me: true,
      }),
    });
    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.body.access_token);
    assert.ok(loginRes.body.refresh_token);
    assert.equal(loginRes.body.user.username, SA_USERNAME);
    assert.equal(loginRes.body.user.is_super_admin, true);

    const cookie = extractRefreshCookie(loginRes.headers);
    assert.ok(cookie && cookie.length > "selam_refresh_token=".length);
    const setCookieHeader = loginRes.headers.get("set-cookie") || "";
    assert.ok(setCookieHeader.toLowerCase().includes("httponly"));

    const authHeaders = {
      Authorization: `Bearer ${loginRes.body.access_token}`,
      "Content-Type": "application/json",
    };

    // Super Admin console, diagnostics, users, roles, audit logs, dashboard summary all succeed
    assert.equal((await jsonReq("/auth/super-admin/overview", { headers: authHeaders })).status, 200);
    assert.equal((await jsonReq("/health/diagnostics", { headers: authHeaders })).status, 200);
    assert.equal((await jsonReq("/users", { headers: authHeaders })).status, 200);
    assert.equal((await jsonReq("/roles", { headers: authHeaders })).status, 200);
    assert.equal((await jsonReq("/departments", { headers: authHeaders })).status, 200);
    assert.equal((await jsonReq("/audit-logs", { headers: authHeaders })).status, 200);
    assert.equal((await jsonReq("/dashboard/summary", { headers: authHeaders })).status, 200);

    // Super Admin strictly denied access to confidential payroll routes (General Manager only)
    const payrollDenied = await jsonReq("/payroll/periods", { headers: authHeaders });
    assert.equal(payrollDenied.status, 403);

    // Cookie refresh without CSRF header rejected (403)
    const csrfBlocked = await jsonReq("/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie! },
      body: JSON.stringify({}),
    });
    assert.equal(csrfBlocked.status, 403);

    // Cookie refresh WITH X-Requested-With rotates refresh token cleanly
    const refreshed = await jsonReq("/auth/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Cookie: cookie!,
      },
      body: JSON.stringify({}),
    });
    assert.equal(refreshed.status, 200);
    assert.ok(refreshed.body.access_token);
    const rotatedCookie = extractRefreshCookie(refreshed.headers);
    assert.ok(rotatedCookie && rotatedCookie !== cookie);

    // Reusing old pre-rotation cookie must fail (401) and revoke family
    const reuseRes = await jsonReq("/auth/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Cookie: cookie!,
      },
      body: JSON.stringify({}),
    });
    assert.equal(reuseRes.status, 401);

    // Fresh login -> Logout revokes session -> refresh fails (401)
    const login2 = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: SA_PASSWORD,
        portal: "super_admin",
      }),
    });
    assert.equal(login2.status, 200);
    const cookie2 = extractRefreshCookie(login2.headers)!;
    const logoutRes = await jsonReq("/auth/logout", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${login2.body.access_token}`,
        "Content-Type": "application/json",
        Cookie: cookie2,
      },
      body: JSON.stringify({}),
    });
    assert.equal(logoutRes.status, 200);
    const clearedHeader = logoutRes.headers.get("set-cookie") || "";
    assert.ok(clearedHeader.includes("Max-Age=0"));

    const afterLogoutRefresh = await jsonReq("/auth/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Cookie: cookie2,
      },
      body: JSON.stringify({}),
    });
    assert.equal(afterLogoutRefresh.status, 401);
  });

  test("7. Staff creation by Super Admin, portal isolation, disabled user check, and General Manager payroll access", async () => {
    const saLogin = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: SA_PASSWORD,
        portal: "super_admin",
      }),
    });
    const saHeaders = {
      Authorization: `Bearer ${saLogin.body.access_token}`,
      "Content-Type": "application/json",
    };

    const rolesRes = await jsonReq("/roles", { headers: saHeaders });
    const cashierRole = rolesRes.body.find((r: any) => r.role_name === "Cashier");
    const gmRole = rolesRes.body.find((r: any) => r.role_name === "General Manager");
    assert.ok(cashierRole && gmRole);

    const deptsRes = await jsonReq("/departments", { headers: saHeaders });
    const cshDept = deptsRes.body.find((d: any) => d.department_code === "DEPT-CSH");
    assert.ok(cshDept);

    const staffPw = "cashierqapw";
    const createdStaff = await jsonReq("/users", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        full_name: "QA Cashier",
        username: "cashier.qa",
        department_id: cshDept.id,
        role_id: cashierRole.id,
        password: staffPw,
        confirm_password: staffPw,
        must_change_password: false,
      }),
    });
    assert.equal(createdStaff.status, 201);
    assert.ok(createdStaff.body.employee_code?.startsWith("EMP-"));

    // Staff user cannot sign in via Super Admin portal
    const staffWrongPortal = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "cashier.qa",
        password: staffPw,
        portal: "super_admin",
      }),
    });
    assert.equal(staffWrongPortal.status, 403);

    // Staff user can sign in via Staff portal, and is blocked from Super Admin endpoints
    const staffLogin = await jsonReq("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "cashier.qa",
        password: staffPw,
        portal: "staff",
      }),
    });
    assert.equal(staffLogin.status, 200);
    const staffHeaders = { Authorization: `Bearer ${staffLogin.body.access_token}` };
    assert.equal((await jsonReq("/auth/super-admin/overview", { headers: staffHeaders })).status, 403);
    assert.equal((await jsonReq("/users", { headers: staffHeaders })).status, 403);

    // Deactivate Cashier -> login blocked (403)
    const deactRes = await jsonReq(`/users/${createdStaff.body.id}/status`, {
      method: "PATCH",
      headers: saHeaders,
      body: JSON.stringify({ is_active: false }),
    });
    assert.equal(deactRes.status, 200);
    const disabledLogin = await jsonReq("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "cashier.qa",
        password: staffPw,
        portal: "staff",
      }),
    });
    assert.equal(disabledLogin.status, 403);

    // General Manager created by Super Admin CAN access payroll
    const gmPw = "generalmgrpw";
    const createdGm = await jsonReq("/users", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        full_name: "QA General Manager",
        username: "gm.qa",
        role_id: gmRole.id,
        password: gmPw,
        confirm_password: gmPw,
        must_change_password: false,
      }),
    });
    assert.equal(createdGm.status, 201);
    const gmLogin = await jsonReq("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "gm.qa", password: gmPw, portal: "staff" }),
    });
    assert.equal(gmLogin.status, 200);
    const gmPayroll = await jsonReq("/payroll/periods", {
      headers: { Authorization: `Bearer ${gmLogin.body.access_token}` },
    });
    assert.equal(gmPayroll.status, 200);
  });

  test("8. CLI emergency recovery resets locked/inactive Super Admin password and restores login", async () => {
    db.prepare(
      "UPDATE users SET is_active = 0, failed_login_attempts = 5, locked_until = ? WHERE username = ?"
    ).run(utcNowIso(600000), SA_USERNAME);

    const newRecoveredPw = "recoveredpw";
    execFileSync(
      "npx",
      [
        "tsx",
        "server-cli.ts",
        "recover-super-admin",
        "--db",
        dbPath,
        "--username",
        SA_USERNAME,
        "--password",
        newRecoveredPw,
        "--activate",
      ],
      { cwd: process.cwd(), stdio: "pipe" }
    );

    authRateLimiter.clearAll();
    const loginRes = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: newRecoveredPw,
        portal: "super_admin",
      }),
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.user.is_active, true);
  });

  test("9. Expired JWT access token is rejected with 401", async () => {
    const expiredHeader = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const expiredPayload = Buffer.from(
      JSON.stringify({
        sub: crypto.randomUUID(),
        type: "access",
        jti: crypto.randomUUID(),
        iat: 1000,
        exp: 1001,
      })
    ).toString("base64url");
    const fakeToken = `${expiredHeader}.${expiredPayload}.invalidsig`;
    const res = await jsonReq("/auth/me", {
      headers: { Authorization: `Bearer ${fakeToken}` },
    });
    assert.equal(res.status, 401);
  });

  test("10. Frontend src/services/api.ts Super Admin login, session restore, protected calls, and logout work end-to-end", async () => {
    const recoveredPw = "recoveredpw";
    const originalFetch = globalThis.fetch;
    let browserCookieJar = "";
    const originBase = baseUrl.replace(/\/api\/v1$/, "");

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input.toString();
      const target = urlStr.startsWith("/") ? `${originBase}${urlStr}` : urlStr;
      const headers = new Headers(init?.headers || {});
      if (browserCookieJar) {
        headers.set("Cookie", browserCookieJar);
      }
      const response = await originalFetch(target, { ...init, headers });
      const setCookie = response.headers.get("set-cookie");
      if (setCookie) {
        if (setCookie.includes("Max-Age=0")) {
          browserCookieJar = "";
        } else {
          const m = /selam_refresh_token=([^;]*)/.exec(setCookie);
          if (m) browserCookieJar = `selam_refresh_token=${m[1]}`;
        }
      }
      return response;
    }) as typeof fetch;

    try {
      setSessionTokens(null, null);
      authRateLimiter.clearAll();

      // Invalid login via frontend loginRequest raises ApiError 401
      await assert.rejects(
        () => loginRequest(SA_USERNAME, "wrongpass", "super_admin"),
        (err: unknown) => err instanceof ApiError && err.status === 401
      );

      // Valid Super Admin login via frontend loginRequest
      const authData = await loginRequest(SA_USERNAME, recoveredPw, "super_admin");
      assert.ok("user" in authData && "access_token" in authData);
      assert.equal(authData.user.username, SA_USERNAME);
      assert.equal(authData.user.is_super_admin, true);
      assert.ok(getAccessToken());
      assert.ok(browserCookieJar.startsWith("selam_refresh_token="));

      // Protected Super Admin endpoint succeeds using Bearer token from memory
      const overview = await apiRequest<{ super_admin_username: string }>("/auth/super-admin/overview");
      assert.equal(overview.super_admin_username, SA_USERNAME);

      // Simulate page refresh: wipe JS memory tokens, then restoreSessionRequest uses HttpOnly cookie + CSRF header
      setSessionTokens(null, null);
      assert.equal(getAccessToken(), null);
      const restored = await restoreSessionRequest();
      assert.ok(restored);
      assert.equal(restored!.username, SA_USERNAME);
      assert.ok(getAccessToken());

      // Logout clears server refresh session + browser cookie + memory tokens
      await logoutRequest();
      assert.equal(getAccessToken(), null);
      assert.equal(browserCookieJar, "");

      // Restore after logout returns null
      const restoredAfterLogout = await restoreSessionRequest();
      assert.equal(restoredAfterLogout, null);
    } finally {
      setSessionTokens(null, null);
      globalThis.fetch = originalFetch;
    }
  });

  test("11. Frontend apiRequest classifies HTML 502/503 responses and database 503 responses safely without leaking raw HTML", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        })) as typeof fetch;

      await assert.rejects(
        () => apiRequest("/health", {}, false),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 502 &&
          !err.message.includes("<!DOCTYPE") &&
          !err.isDatabaseError
      );

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ detail: "Database service is temporarily unavailable." }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

      await assert.rejects(
        () => apiRequest("/health", {}, false),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 503 &&
          err.isDatabaseError === true
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("12. Case & outer-whitespace normalization succeeds while corrupted DB hash fails cleanly without 500", async () => {
    authRateLimiter.clearAll();
    const recoveredPw = "recoveredpw";

    // Case + leading/trailing spaces normalize cleanly
    const normRes = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: `  ${SA_USERNAME.toUpperCase()}  `,
        password: recoveredPw,
        portal: "super_admin",
      }),
    });
    assert.equal(normRes.status, 200);
    assert.equal(normRes.body.user.username, SA_USERNAME);

    // Internal space (e.g. "superadmin qa" instead of "superadmin.qa") rejects with 401
    const spaceRes = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "superadmin qa",
        password: recoveredPw,
        portal: "super_admin",
      }),
    });
    assert.equal(spaceRes.status, 401);

    // Corrupted hash format on a user row rejects cleanly with 401 instead of 500
    const origRow = db
      .prepare("SELECT password_hash FROM users WHERE username = ?")
      .get(SA_USERNAME) as { password_hash: string };
    db.prepare("UPDATE users SET password_hash = 'corrupted_invalid_format' WHERE username = ?").run(
      SA_USERNAME
    );
    const corruptRes = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: recoveredPw,
        portal: "super_admin",
      }),
    });
    assert.equal(corruptRes.status, 401);

    // Restore valid hash & clear failed counter
    db.prepare("UPDATE users SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL WHERE username = ?").run(
      origRow.password_hash,
      SA_USERNAME
    );
    authRateLimiter.clearAll();
  });

  test("13. Full password recovery workflow: request, prior-code revocation, CLI issuance, expiration, brute-force revocation, single-use reset, and session invalidation", async () => {
    authRateLimiter.clearAll();
    const currentPw = "recoveredpw";

    // Login first to obtain an active refresh token so we verify recovery revokes active sessions
    const activeLogin = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: currentPw,
        portal: "super_admin",
      }),
    });
    assert.equal(activeLogin.status, 200);
    const activeCookie = extractRefreshCookie(activeLogin.headers)!;

    // 13a. Public request returns non-enumerating delivery status (never returns raw code)
    const req1 = await jsonReq("/auth/password-recovery/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, reason: "Forgot password test 1" }),
    });
    assert.equal(req1.status, 200);
    assert.equal(req1.body.delivery_configured, false);
    assert.equal(req1.body.delivery_method, "admin_or_cli");
    assert.equal((req1.body as any).recovery_code, undefined);

    const missingReq = await jsonReq("/auth/password-recovery/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "nobody.here" }),
    });
    assert.equal(missingReq.status, 200);
    assert.equal(missingReq.body.message, req1.body.message);

    // 13b. Second request revokes first pending request automatically
    const req2 = await jsonReq("/auth/password-recovery/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, reason: "Forgot password test 2" }),
    });
    assert.equal(req2.status, 200);
    const rowsAfterTwoReqs = db
      .prepare("SELECT status, revoked_at FROM password_recovery_tokens WHERE requested_by_username = ? ORDER BY created_at ASC")
      .all(SA_USERNAME) as Array<{ status: string; revoked_at: string | null }>;
    assert.equal(rowsAfterTwoReqs.length, 2);
    assert.equal(rowsAfterTwoReqs[0].status, "revoked");
    assert.ok(rowsAfterTwoReqs[0].revoked_at);
    assert.equal(rowsAfterTwoReqs[1].status, "pending");

    // 13c. CLI issues a fresh authorized REC-... code and revokes the pending row
    const cliStdout = execFileSync(
      "npx",
      [
        "tsx",
        "server-cli.ts",
        "issue-recovery-code",
        "--db",
        dbPath,
        "--username",
        SA_USERNAME,
        "--reason",
        "QA CLI recovery",
      ],
      { cwd: process.cwd(), encoding: "utf8" }
    );
    const issued = JSON.parse(cliStdout) as {
      request_id: string;
      username: string;
      recovery_code: string;
      expires_at: string;
      single_use: boolean;
    };
    assert.ok(issued.recovery_code.startsWith("REC-"));
    assert.equal(issued.single_use, true);

    // Verify token_hash stored in DB is hashed, never plaintext, and never returned via admin list API
    const storedToken = db
      .prepare("SELECT token_hash, status FROM password_recovery_tokens WHERE id = ?")
      .get(issued.request_id) as { token_hash: string; status: string };
    assert.notEqual(storedToken.token_hash, issued.recovery_code);
    assert.equal(storedToken.status, "authorized");

    const adminList = await jsonReq("/auth/password-recovery/requests", {
      headers: { Authorization: `Bearer ${activeLogin.body.access_token}` },
    });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.body[0].token_hash, undefined);

    // 13d. Wrong user cannot redeem code issued for SA_USERNAME
    const wrongAccountConfirm = await jsonReq("/auth/password-recovery/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "gm.qa",
        recovery_code: issued.recovery_code,
        new_password: "newvalidpw",
        confirm_password: "newvalidpw",
      }),
    });
    assert.equal(wrongAccountConfirm.status, 400);

    // 13e. Mismatched confirm password rejected (400) and non-lowercase-8-12 password rejected (422)
    const mismatchRes = await jsonReq("/auth/password-recovery/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        recovery_code: issued.recovery_code,
        new_password: "newvalidpw",
        confirm_password: "differentpw",
      }),
    });
    assert.equal(mismatchRes.status, 400);

    const weakRes = await jsonReq("/auth/password-recovery/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        recovery_code: issued.recovery_code,
        new_password: "weak",
        confirm_password: "weak",
      }),
    });
    assert.equal(weakRes.status, 422);
    assert.equal(weakRes.body.detail, STRICT_PASSWORD_ERROR);

    // 13f. 5 wrong code guesses auto-revoke the active recovery token
    authRateLimiter.clearAll();
    for (let i = 0; i < 5; i += 1) {
      const badCode = await jsonReq("/auth/password-recovery/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: SA_USERNAME,
          recovery_code: "REC-WrongGuess000",
          new_password: "newvalidpw",
          confirm_password: "newvalidpw",
        }),
      });
      assert.equal(badCode.status, 400);
    }
    const revokedRow = db
      .prepare("SELECT status, failed_attempts, revoked_at FROM password_recovery_tokens WHERE id = ?")
      .get(issued.request_id) as { status: string; failed_attempts: number; revoked_at: string | null };
    assert.equal(revokedRow.status, "revoked");
    assert.equal(revokedRow.failed_attempts, 5);
    assert.ok(revokedRow.revoked_at);

    // Even the previously valid code is now rejected because it was revoked
    authRateLimiter.clearAll();
    const useRevoked = await jsonReq("/auth/password-recovery/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        recovery_code: issued.recovery_code,
        new_password: "newvalidpw",
        confirm_password: "newvalidpw",
      }),
    });
    assert.equal(useRevoked.status, 400);

    // 13g. Issue a fresh code, simulate expiration -> rejected with 400
    const cliStdout2 = execFileSync(
      "npx",
      ["tsx", "server-cli.ts", "issue-recovery-code", "--db", dbPath, "--username", SA_USERNAME],
      { cwd: process.cwd(), encoding: "utf8" }
    );
    const issued2 = JSON.parse(cliStdout2) as { request_id: string; recovery_code: string };
    db.prepare("UPDATE password_recovery_tokens SET expires_at = ? WHERE id = ?").run(
      utcNowIso(-60_000),
      issued2.request_id
    );
    const expiredConfirm = await jsonReq("/auth/password-recovery/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        recovery_code: issued2.recovery_code,
        new_password: "newvalidpw",
        confirm_password: "newvalidpw",
      }),
    });
    assert.equal(expiredConfirm.status, 400);

    // 13h. Issue valid code, complete recovery via frontend src/services/api.ts, verify single-use + session revocation + new login
    const cliStdout3 = execFileSync(
      "npx",
      ["tsx", "server-cli.ts", "issue-recovery-code", "--db", dbPath, "--username", SA_USERNAME],
      { cwd: process.cwd(), encoding: "utf8" }
    );
    const issued3 = JSON.parse(cliStdout3) as { request_id: string; recovery_code: string };
    const newFinalPw = "selamfinalpw";

    const originalFetch = globalThis.fetch;
    const originBase = baseUrl.replace(/\/api\/v1$/, "");
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input.toString();
      const target = urlStr.startsWith("/") ? `${originBase}${urlStr}` : urlStr;
      return originalFetch(target, init);
    }) as typeof fetch;

    try {
      authRateLimiter.clearAll();
      const reqFrontend = await requestPasswordRecovery({ username: SA_USERNAME, reason: "UI test" });
      assert.equal(reqFrontend.delivery_configured, false);

      // Re-issue via CLI after requestPasswordRecovery revoked pending/open state
      const cliStdout4 = execFileSync(
        "npx",
        ["tsx", "server-cli.ts", "issue-recovery-code", "--db", dbPath, "--username", SA_USERNAME],
        { cwd: process.cwd(), encoding: "utf8" }
      );
      const issued4 = JSON.parse(cliStdout4) as { request_id: string; recovery_code: string };

      const confirmRes = await confirmPasswordRecovery({
        username: SA_USERNAME,
        recovery_code: issued4.recovery_code,
        new_password: newFinalPw,
        confirm_password: newFinalPw,
      });
      assert.ok(confirmRes.message.toLowerCase().includes("successfully"));

      // Single-use: reusing issued4 fails
      await assert.rejects(
        () =>
          confirmPasswordRecovery({
            username: SA_USERNAME,
            recovery_code: issued4.recovery_code,
            new_password: newFinalPw,
            confirm_password: newFinalPw,
          }),
        (err: unknown) => err instanceof ApiError && err.status === 400
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Prior refresh session was revoked on password recovery
    const staleRefresh = await jsonReq("/auth/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Cookie: activeCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(staleRefresh.status, 401);

    // Old password rejected, new password succeeds immediately
    authRateLimiter.clearAll();
    const oldLogin = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: currentPw,
        portal: "super_admin",
      }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        password: newFinalPw,
        portal: "super_admin",
      }),
    });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.body.user.username, SA_USERNAME);

    // Unused issued3 was revoked when issued4 was created
    const row3 = db
      .prepare("SELECT status FROM password_recovery_tokens WHERE id = ?")
      .get(issued3.request_id) as { status: string };
    assert.equal(row3.status, "revoked");
  });

  test("14. Recovery endpoints enforce rate limiting (429)", async () => {
    authRateLimiter.clearAll();
    let got429 = false;
    for (let i = 0; i < 20; i += 1) {
      const r = await jsonReq("/auth/password-recovery/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: SA_USERNAME }),
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);
    authRateLimiter.clearAll();
  });

  test("15. Atomic concurrency lock, permanent setup lock across restart & emptied users table", async () => {
    const lockTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "selam-lock-qa-"));
    const lockDbPath = path.join(lockTempDir, "lock_test.db");
    let lockDb = openDatabase(lockDbPath);
    let lockApp = createApiApp({ getDatabase: () => lockDb });
    let lockServer = await new Promise<http.Server>((resolve) => {
      const s = lockApp.listen(0, "127.0.0.1", () => resolve(s));
    });

    try {
      const addr = lockServer.address() as { port: number };
      const lockBase = `http://127.0.0.1:${addr.port}/api/v1`;

      // Fire 4 concurrent setup requests -> only 1 succeeds (201), 3 fail (403)
      const concurrent = await Promise.all(
        [1, 2, 3, 4].map((n) =>
          fetch(`${lockBase}/auth/super-admin/setup`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              full_name: `Race Admin ${n}`,
              username: `raceadmin${n}`,
              password: "abcdefgh",
              confirm_password: "abcdefgh",
            }),
          })
        )
      );
      const statuses = concurrent.map((r) => r.status).sort();
      assert.deepEqual(statuses, [201, 403, 403, 403]);

      const stateRow = lockDb
        .prepare("SELECT initial_setup_completed, initial_super_admin_username FROM system_bootstrap_state WHERE id = 'primary'")
        .get() as { initial_setup_completed: number; initial_super_admin_username: string };
      assert.equal(stateRow.initial_setup_completed, 1);
      assert.ok(stateRow.initial_super_admin_username.startsWith("raceadmin"));

      // Simulate server restart (close DB & HTTP server, reopen from disk)
      await new Promise<void>((resolve) => lockServer.close(() => resolve()));
      lockDb.close();
      lockDb = openDatabase(lockDbPath);
      lockApp = createApiApp({ getDatabase: () => lockDb });
      lockServer = await new Promise<http.Server>((resolve) => {
        const s = lockApp.listen(0, "127.0.0.1", () => resolve(s));
      });
      const addr2 = lockServer.address() as { port: number };
      const lockBase2 = `http://127.0.0.1:${addr2.port}/api/v1`;

      const bsAfterRestart = await (await fetch(`${lockBase2}/auth/bootstrap-status`)).json();
      assert.equal(bsAfterRestart.initial_setup_completed, true);
      assert.equal(bsAfterRestart.setup_open, false);

      // Even if all users rows are deleted, permanent lock in system_bootstrap_state keeps setup closed forever
      lockDb.prepare("DELETE FROM users").run();
      const bsAfterUserWipe = await (await fetch(`${lockBase2}/auth/bootstrap-status`)).json();
      assert.equal(bsAfterUserWipe.initial_setup_completed, true);
      assert.equal(bsAfterUserWipe.setup_open, false);

      const postAfterWipe = await fetch(`${lockBase2}/auth/super-admin/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "Intruder",
          username: "intruder",
          password: "abcdefgh",
          confirm_password: "abcdefgh",
        }),
      });
      assert.equal(postAfterWipe.status, 403);
    } finally {
      await new Promise<void>((resolve) => lockServer.close(() => resolve()));
      lockDb.close();
      fs.rmSync(lockTempDir, { recursive: true, force: true });
    }
  });

  test("16. Strict 8-12 lowercase a-z password policy (no trimming/lowercasing) across all password endpoints", async () => {
    authRateLimiter.clearAll();
    const invalidPasswords = [
      "abcdefg", // 7 chars (<8)
      "abcdefghijklm", // 13 chars (>12)
      "Abcdefgh", // uppercase
      "abcdef12", // numbers
      "12345678", // 8-digit PIN (now forbidden)
      "abcdefg!", // symbol
      "abcd efgh", // internal space
      " abcdefgh", // leading space (must NOT trim!)
      "abcdefgh ", // trailing space (must NOT trim!)
    ];

    // 16a. Setup endpoint rejects all invalid passwords with exact message (isolated temp DB)
    const pwTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "selam-pw-qa-"));
    const pwDb = openDatabase(path.join(pwTempDir, "pw_test.db"));
    const pwApp = createApiApp({ getDatabase: () => pwDb });
    const pwServer = await new Promise<http.Server>((resolve) => {
      const s = pwApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const addr = pwServer.address() as { port: number };
      const pwBase = `http://127.0.0.1:${addr.port}/api/v1`;
      for (const badPw of invalidPasswords) {
        const res = await fetch(`${pwBase}/auth/super-admin/setup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            full_name: "Policy Admin",
            username: "policyadmin",
            password: badPw,
            confirm_password: badPw,
          }),
        });
        assert.equal(res.status, 422, `Expected 422 on setup for ${JSON.stringify(badPw)}`);
        const body = await res.json();
        assert.equal(body.detail, STRICT_PASSWORD_ERROR);
      }
      // Valid 12-char lowercase succeeds
      const okSetup = await fetch(`${pwBase}/auth/super-admin/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "Policy Admin",
          username: "policyadmin",
          password: "abcdefghijkl",
          confirm_password: "abcdefghijkl",
        }),
      });
      assert.equal(okSetup.status, 201);
    } finally {
      await new Promise<void>((resolve) => pwServer.close(() => resolve()));
      pwDb.close();
      fs.rmSync(pwTempDir, { recursive: true, force: true });
    }

    // 16b. Change password, create user, reset password, and invitation register reject invalid passwords
    const currentSaPw = "selamfinalpw";
    const saLogin = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, password: currentSaPw, portal: "super_admin" }),
    });
    assert.equal(saLogin.status, 200);
    const saHeaders = {
      Authorization: `Bearer ${saLogin.body.access_token}`,
      "Content-Type": "application/json",
    };

    for (const badPw of invalidPasswords) {
      const chg = await jsonReq("/auth/super-admin/change-password", {
        method: "POST",
        headers: saHeaders,
        body: JSON.stringify({
          current_password: currentSaPw,
          new_password: badPw,
          confirm_password: badPw,
        }),
      });
      assert.equal(chg.status, 422);
      assert.equal(chg.body.detail, STRICT_PASSWORD_ERROR);

      const usrChg = await jsonReq("/auth/change-password", {
        method: "POST",
        headers: saHeaders,
        body: JSON.stringify({
          current_password: currentSaPw,
          new_password: badPw,
          confirm_password: badPw,
        }),
      });
      assert.equal(usrChg.status, 422);
      assert.equal(usrChg.body.detail, STRICT_PASSWORD_ERROR);
    }

    // Create user & reset password reject trailing space / uppercase
    const rolesRes = await jsonReq("/roles", { headers: saHeaders });
    const cashierRole = rolesRes.body.find((r: any) => r.role_name === "Cashier");
    const badUserCreate = await jsonReq("/users", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        full_name: "Bad Pw User",
        username: "badpwuser",
        role_id: cashierRole.id,
        password: "abcdefgh ",
        confirm_password: "abcdefgh ",
      }),
    });
    assert.equal(badUserCreate.status, 400);
    assert.equal(badUserCreate.body.detail, STRICT_PASSWORD_ERROR);

    const gmUser = (await jsonReq("/users", { headers: saHeaders })).body.find((u: any) => u.username === "gm.qa");
    const badReset = await jsonReq(`/users/${gmUser.id}/reset-password`, {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        temporary_password: "UpperCasePw",
        confirm_temporary_password: "UpperCasePw",
      }),
    });
    assert.equal(badReset.status, 400);
    assert.equal(badReset.body.detail, STRICT_PASSWORD_ERROR);

    // Invitation registration rejects invalid password and succeeds with 8-letter lowercase
    const inviteRes = await jsonReq("/auth/super-admin/invitations", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({ intended_username: "invited.sa", intended_full_name: "Invited SA", expires_in_hours: 2 }),
    });
    assert.equal(inviteRes.status, 201);
    const badInviteReg = await jsonReq("/auth/super-admin/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "Invited SA",
        username: "invited.sa",
        temporary_password: "BadPass1!",
        confirm_temporary_password: "BadPass1!",
        invitation_code: inviteRes.body.invitation_code,
      }),
    });
    assert.equal(badInviteReg.status, 422);
    assert.equal(badInviteReg.body.detail, STRICT_PASSWORD_ERROR);

    const okInviteReg = await jsonReq("/auth/super-admin/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "Invited SA",
        username: "invited.sa",
        temporary_password: "invitedpw",
        confirm_temporary_password: "invitedpw",
        invitation_code: inviteRes.body.invitation_code,
      }),
    });
    assert.equal(okInviteReg.status, 201);

    // Super Admin password change with 8-char lowercase succeeds and revokes old sessions
    const okSaChange = await jsonReq("/auth/super-admin/change-password", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        current_password: currentSaPw,
        new_password: "abcdefgh",
        confirm_password: "abcdefgh",
      }),
    });
    assert.equal(okSaChange.status, 200);
  });

  test("17. Super Admin TOTP MFA enrollment, challenge verification, single-use backup codes, and disable flow", async () => {
    authRateLimiter.clearAll();
    const saPw = "abcdefgh";

    const saLogin = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, password: saPw, portal: "super_admin" }),
    });
    assert.equal(saLogin.status, 200);
    const saHeaders = {
      Authorization: `Bearer ${saLogin.body.access_token}`,
      "Content-Type": "application/json",
    };

    // Status initially disabled
    const st0 = await jsonReq("/auth/super-admin/mfa/status", { headers: saHeaders });
    assert.equal(st0.status, 200);
    assert.equal(st0.body.mfa_enabled, false);

    // Setup returns Base32 secret & otpauth URI
    const setup = await jsonReq("/auth/super-admin/mfa/setup", { method: "POST", headers: saHeaders });
    assert.equal(setup.status, 200);
    assert.ok(setup.body.secret && setup.body.otpauth_uri.startsWith("otpauth://totp/"));

    // Wrong code fails enable
    const badEnable = await jsonReq("/auth/super-admin/mfa/enable", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({ totp_code: "000000" }),
    });
    assert.equal(badEnable.status, 400);

    // Valid TOTP enables MFA & returns 8 backup codes
    const validCode = computeTotpCode(setup.body.secret);
    const okEnable = await jsonReq("/auth/super-admin/mfa/enable", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({ totp_code: validCode }),
    });
    assert.equal(okEnable.status, 200);
    assert.equal(okEnable.body.mfa_enabled, true);
    assert.equal(okEnable.body.backup_codes.length, 8);
    const backupCode1 = okEnable.body.backup_codes[0] as string;

    // Next Super Admin login requires MFA challenge and does NOT issue session tokens yet
    const challengeRes = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, password: saPw, portal: "super_admin", remember_me: true }),
    });
    assert.equal(challengeRes.status, 200);
    assert.equal(challengeRes.body.mfa_required, true);
    assert.ok(challengeRes.body.mfa_challenge_token);
    assert.equal(challengeRes.body.access_token, undefined);
    assert.equal(extractRefreshCookie(challengeRes.headers), null);

    // Wrong MFA code rejected (401)
    const badVerify = await jsonReq("/auth/super-admin/mfa/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mfa_challenge_token: challengeRes.body.mfa_challenge_token, code: "999999" }),
    });
    assert.equal(badVerify.status, 401);

    // Valid TOTP completes sign-in
    const okVerify = await jsonReq("/auth/super-admin/mfa/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mfa_challenge_token: challengeRes.body.mfa_challenge_token,
        code: computeTotpCode(setup.body.secret),
      }),
    });
    assert.equal(okVerify.status, 200);
    assert.ok(okVerify.body.access_token);
    assert.equal(okVerify.body.user.username, SA_USERNAME);

    // Replaying same MFA challenge token is rejected (401)
    const replayVerify = await jsonReq("/auth/super-admin/mfa/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mfa_challenge_token: challengeRes.body.mfa_challenge_token,
        code: computeTotpCode(setup.body.secret),
      }),
    });
    assert.equal(replayVerify.status, 401);

    // Single-use backup code login succeeds once, then fails if reused
    const ch2 = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, password: saPw, portal: "super_admin" }),
    });
    const backupOk = await jsonReq("/auth/super-admin/mfa/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mfa_challenge_token: ch2.body.mfa_challenge_token,
        code: backupCode1,
        use_backup_code: true,
      }),
    });
    assert.equal(backupOk.status, 200);

    const ch3 = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, password: saPw, portal: "super_admin" }),
    });
    const backupReuse = await jsonReq("/auth/super-admin/mfa/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mfa_challenge_token: ch3.body.mfa_challenge_token,
        code: backupCode1,
        use_backup_code: true,
      }),
    });
    assert.equal(backupReuse.status, 401);

    // Disable MFA requires valid current password & code
    const mfaHeaders = {
      Authorization: `Bearer ${backupOk.body.access_token}`,
      "Content-Type": "application/json",
    };
    const st1 = await jsonReq("/auth/super-admin/mfa/status", { headers: mfaHeaders });
    assert.equal(st1.body.mfa_enabled, true);
    assert.equal(st1.body.backup_codes_remaining, 7);

    const disableRes = await jsonReq("/auth/super-admin/mfa/disable", {
      method: "POST",
      headers: mfaHeaders,
      body: JSON.stringify({ current_password: saPw, code: computeTotpCode(setup.body.secret) }),
    });
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.body.mfa_enabled, false);

    // Login now works directly again without MFA challenge
    const directLogin = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, password: saPw, portal: "super_admin" }),
    });
    assert.equal(directLogin.status, 200);
    assert.ok(directLogin.body.access_token);
  });

  test("18. Database unavailable returns clean 503 without deleting or modifying stored accounts", async () => {
    const beforeUsers = (db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number }).cnt;
    let simulateOutage = false;
    const outageApp = createApiApp({
      getDatabase: () => {
        if (simulateOutage) {
          throw new Error("Simulated DB connection failure");
        }
        return db;
      },
    });
    simulateOutage = true;
    const outageServer = await new Promise<http.Server>((resolve) => {
      const s = outageApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const addr = outageServer.address() as { port: number };
      const outageBase = `http://127.0.0.1:${addr.port}/api/v1`;
      const healthOut = await fetch(`${outageBase}/health`);
      assert.equal(healthOut.status, 503);
      const bsOut = await fetch(`${outageBase}/auth/bootstrap-status`);
      assert.equal(bsOut.status, 503);
      const loginOut = await fetch(`${outageBase}/auth/super-admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: SA_USERNAME, password: "abcdefgh", portal: "super_admin" }),
      });
      assert.equal(loginOut.status, 503);
    } finally {
      await new Promise<void>((resolve) => outageServer.close(() => resolve()));
    }
    const afterUsers = (db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number }).cnt;
    assert.equal(afterUsers, beforeUsers);
  });

  test("19. Finance Dashboard & Reports return accurate DB metrics, handle filters/SSE/empty DB, and return JSON 503 on outage", async () => {
    authRateLimiter.clearAll();
    const loginRes = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, password: "abcdefgh", portal: "super_admin" }),
    });
    assert.equal(loginRes.status, 200);
    const saToken = loginRes.body.access_token as string;
    const saHeaders = { Authorization: `Bearer ${saToken}`, "Content-Type": "application/json" };

    // 1. Clean DB with zero transactions returns 200 with zeroed numbers (never 500 or HTML)
    const emptyDash = await jsonReq("/owner/dashboard?period=today&payment_method=all", {
      headers: saHeaders,
    });
    assert.equal(emptyDash.status, 200);
    assert.equal(emptyDash.body.financial_overview.net_sales, "0.00");
    assert.equal(emptyDash.body.financial_overview.gross_sales, "0.00");
    assert.equal(emptyDash.body.financial_overview.cogs_total, "0.00");
    assert.equal(emptyDash.body.financial_overview.gross_profit, "0.00");
    assert.equal(emptyDash.body.financial_overview.total_transactions, 0);

    // Also verify /reports/dashboard and /reports/inventory-valuation succeed cleanly on repaired SQL
    const repDash = await jsonReq("/reports/dashboard", { headers: saHeaders });
    assert.equal(repDash.status, 200);
    const repVal = await jsonReq("/reports/inventory-valuation", { headers: saHeaders });
    assert.equal(repVal.status, 200);

    // 2. Seed realistic operational financial records into isolated test DB
    const todayBdate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Addis_Ababa",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const seededIso = `${todayBdate}T12:00:00.000Z`;
    const cashierRow = db.prepare("SELECT id FROM users WHERE username = 'cashier.qa'").get() as { id: string } | undefined;
    const staffRoleRow = db.prepare("SELECT id FROM roles WHERE role_name = 'Cashier'").get() as { id: string };
    const cashierId = cashierRow?.id || crypto.randomUUID();
    if (!cashierRow) {
      db.prepare(
        `INSERT INTO users (id, full_name, username, password_hash, role_id, is_active, is_super_admin, is_initial_super_admin, must_change_password, created_at, updated_at)
         VALUES (?, 'Finance Cashier', 'cashier.qa', 'scrypt$00$00', ?, 1, 0, 0, 0, ?, ?)`
      ).run(cashierId, staffRoleRow.id, seededIso, seededIso);
    }

    // Create product, location balance, and inventory batch
    const unitId = (db.prepare("SELECT id FROM units_of_measure LIMIT 1").get() as { id: string }).id;
    const catId = (db.prepare("SELECT id FROM product_categories LIMIT 1").get() as { id: string }).id;
    const locId = (db.prepare("SELECT id FROM inventory_locations LIMIT 1").get() as { id: string }).id;
    const prodId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO products (id, product_code, product_name, category_id, unit_id, product_type, purchase_price, selling_price, weighted_avg_cost, current_stock, minimum_stock, availability_status, is_active, created_at, updated_at)
       VALUES (?, 'SKU-FIN-01', 'Special Injera Meal', ?, ?, 'food', '40.00', '100.00', '40.00', '5.000', '1.000', 'AVAILABLE', 1, ?, ?)`
    ).run(prodId, catId, unitId, seededIso, seededIso);

    db.prepare(
      `INSERT INTO inventory_balances (id, product_id, inventory_location_id, quantity, weighted_avg_cost, updated_at)
       VALUES (?, ?, ?, '5.000', '40.00', ?)`
    ).run(crypto.randomUUID(), prodId, locId, seededIso);

    const batchId = crypto.randomUUID();
    const nearExpiryIso = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
    db.prepare(
      `INSERT INTO inventory_batches (id, product_id, inventory_location_id, batch_number, quantity_received, quantity_remaining, unit_cost, expiry_date, quarantine_status, created_at)
       VALUES (?, ?, ?, 'BAT-FIN-01', '10.000', '5.000', '40.00', ?, 'clear', ?)`
    ).run(batchId, prodId, locId, nearExpiryIso, seededIso);

    // Shift + Cash reconciliation with 25.00 ETB cash shortage
    const shiftId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO cashier_shifts (id, shift_number, cashier_id, business_date, opened_at, closed_at, opening_cash, status)
       VALUES (?, 'SH-FIN-1', ?, ?, ?, ?, '500.00', 'closed')`
    ).run(shiftId, cashierId, todayBdate, seededIso, seededIso);
    db.prepare(
      `INSERT INTO cash_reconciliations (id, reconciliation_number, shift_id, cashier_id, opening_cash, total_cash_sales, cash_refunds, expected_cash, actual_counted_cash, cash_shortage, cash_overage, discrepancy_amount, status, reconciled_at)
       VALUES (?, 'REC-FIN-1', ?, ?, '500.00', '180.00', '30.00', '650.00', '625.00', '25.00', '0.00', '-25.00', 'closed', ?)`
    ).run(crypto.randomUUID(), shiftId, cashierId, seededIso);

    // Completed cash sale: gross 200, discount 20 => net 180, refunded 30 (COGS 80 on 2 qty)
    const sale1Id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO pos_sales (id, transaction_reference, idempotency_key, shift_id, cashier_id, business_date, receipt_number, payment_method, payment_status, status, gross_amount, discount_amount, net_amount, refunded_amount, created_at)
       VALUES (?, 'TX-FIN-1', 'IDEM-FIN-1', ?, ?, ?, 'RCP-FIN-1', 'cash', 'paid', 'completed', '200.00', '20.00', '180.00', '30.00', ?)`
    ).run(sale1Id, shiftId, cashierId, todayBdate, seededIso);
    db.prepare(
      `INSERT INTO pos_sale_items (id, sale_id, product_id, product_name, quantity, unit_price, unit_cost, line_discount, line_total)
       VALUES (?, ?, ?, 'Special Injera Meal', '2.000', '100.00', '40.00', '20.00', '180.00')`
    ).run(crypto.randomUUID(), sale1Id, prodId);

    // Completed digital (telebirr) sale: 100.00 (COGS 40 on 1 qty)
    const sale2Id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO pos_sales (id, transaction_reference, idempotency_key, shift_id, cashier_id, business_date, receipt_number, payment_method, payment_status, status, gross_amount, discount_amount, net_amount, refunded_amount, created_at)
       VALUES (?, 'TX-FIN-2', 'IDEM-FIN-2', ?, ?, ?, 'RCP-FIN-2', 'telebirr', 'paid', 'completed', '100.00', '0.00', '100.00', '0.00', ?)`
    ).run(sale2Id, shiftId, cashierId, todayBdate, seededIso);
    db.prepare(
      `INSERT INTO pos_sale_items (id, sale_id, product_id, product_name, quantity, unit_price, unit_cost, line_discount, line_total)
       VALUES (?, ?, ?, 'Special Injera Meal', '1.000', '100.00', '40.00', '0.00', '100.00')`
    ).run(crypto.randomUUID(), sale2Id, prodId);

    // Approved linked cash refund on sale1 for 30.00
    db.prepare(
      `INSERT INTO sale_refunds (id, refund_reference, sale_id, shift_id, refund_type, refund_amount, payment_method, reason, cashier_id, approved_by, status, created_at, completed_at)
       VALUES (?, 'RF-FIN-1', ?, ?, 'partial', '30.00', 'cash', 'Item cold', ?, ?, 'completed', ?, ?)`
    ).run(crypto.randomUUID(), sale1Id, shiftId, cashierId, loginRes.body.user.id, seededIso, seededIso);

    // Approved operating expense 50.00 & stock loss 40.00
    db.prepare(
      `INSERT INTO expenses (id, expense_number, category, description, amount, payment_method, shift_id, expense_date, status, recorded_by, created_at)
       VALUES (?, 'EXP-FIN-1', 'utilities', 'Gas cylinder', '50.00', 'cash', ?, ?, 'approved', ?, ?)`
    ).run(crypto.randomUUID(), shiftId, todayBdate, loginRes.body.user.id, seededIso);
    db.prepare(
      `INSERT INTO inventory_transactions (id, transaction_number, product_id, inventory_location_id, transaction_type, quantity, unit_cost, total_cost, balance_after, performed_by, created_at)
       VALUES (?, 'ITX-FIN-1', ?, ?, 'wastage', '1.000', '40.00', '40.00', '5.000', ?, ?)`
    ).run(crypto.randomUUID(), prodId, locId, loginRes.body.user.id, seededIso);

    // Verify unfiltered today owner dashboard calculations
    const fullDash = await jsonReq("/owner/dashboard?period=today&payment_method=all", { headers: saHeaders });
    assert.equal(fullDash.status, 200);
    // Gross sales = 200 + 100 = 300.00; Net sales = (180 + 100) - 30 = 250.00; COGS = 80 + 40 = 120.00; Gross profit = 130.00
    assert.equal(fullDash.body.financial_overview.gross_sales, "300.00");
    assert.equal(fullDash.body.financial_overview.net_sales, "250.00");
    assert.equal(fullDash.body.financial_overview.cogs_total, "120.00");
    assert.equal(fullDash.body.financial_overview.gross_profit, "130.00");
    assert.equal(fullDash.body.financial_overview.cash_sales, "150.00");
    assert.equal(fullDash.body.financial_overview.digital_sales, "100.00");
    assert.equal(fullDash.body.financial_overview.total_refunds, "30.00");
    assert.equal(fullDash.body.financial_overview.total_discounts, "20.00");
    assert.equal(fullDash.body.financial_overview.total_expenses, "50.00");
    // Operating profit = gross profit (130.00) - expenses (50.00) = 80.00
    assert.equal(fullDash.body.financial_overview.estimated_operating_profit, "80.00");
    assert.equal(fullDash.body.financial_overview.cash_shortage, "25.00");
    assert.equal(
      fullDash.body.inventory_overview.total_inventory_value,
      (Number(emptyDash.body.inventory_overview.total_inventory_value) + 200).toFixed(2)
    );
    assert.equal(fullDash.body.inventory_overview.stock_loss_value_etb, "40.00");

    // Verify valuation report returns our seeded product row cleanly
    const repValSeeded = await jsonReq("/reports/inventory-valuation", { headers: saHeaders });
    assert.equal(repValSeeded.status, 200);
    assert.ok(Array.isArray(repValSeeded.body) && repValSeeded.body.some((r: any) => r.product_code === "SKU-FIN-01"));

    // Verify payment_method=digital filters KPI + charts consistently
    const digitalDash = await jsonReq("/owner/dashboard?period=today&payment_method=digital", {
      headers: saHeaders,
    });
    assert.equal(digitalDash.status, 200);
    assert.equal(digitalDash.body.financial_overview.total_transactions, 1);
    assert.equal(digitalDash.body.financial_overview.net_sales, "100.00");
    assert.equal(digitalDash.body.charts.sales_by_product[0]?.revenue, "100.00");

    // Verify Cashiers without owner.dashboard.view permission receive 403
    const staffToken = createAccessToken({
      userId: cashierId,
      username: "cashier.qa",
      isSuperAdmin: false,
      roleName: "Cashier",
    }).token;
    const forbiddenDash = await jsonReq("/owner/dashboard", {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(forbiddenDash.status, 403);

    // Verify SSE /owner/events/stream connects with valid auth & emits initial connected frame
    const sseAbort = new AbortController();
    const sseResp = await fetch(`${baseUrl}/owner/events/stream`, {
      headers: { Authorization: `Bearer ${saToken}` },
      signal: sseAbort.signal,
    });
    assert.equal(sseResp.status, 200);
    assert.ok((sseResp.headers.get("content-type") || "").includes("text/event-stream"));
    const sseReader = sseResp.body!.getReader();
    const firstChunk = await sseReader.read();
    const firstText = Buffer.from(firstChunk.value!).toString("utf8");
    assert.ok(firstText.includes("event: connected"));
    sseAbort.abort();

    // Verify simulated DB failure on /owner/dashboard returns clean JSON 503 (never HTML)
    let breakDb = false;
    const brokenApp = createApiApp({
      getDatabase: () => {
        if (breakDb) throw new Error("Simulated SQLite read failure");
        return db;
      },
    });
    breakDb = true;
    const brokenServer = await new Promise<http.Server>((resolve) => {
      const s = brokenApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const bAddr = brokenServer.address() as { port: number };
      // Pass invalid/no DB during middleware auth OR mock user + failing query
      const brokenResp = await fetch(`http://127.0.0.1:${bAddr.port}/api/v1/owner/dashboard`, {
        headers: { Authorization: `Bearer ${saToken}` },
      });
      assert.equal(brokenResp.status, 503);
      assert.ok((brokenResp.headers.get("content-type") || "").includes("application/json"));
      const brokenJson = (await brokenResp.json()) as { detail: string };
      assert.ok(brokenJson.detail.toLowerCase().includes("database"));
    } finally {
      await new Promise<void>((resolve) => brokenServer.close(() => resolve()));
    }
  });

  test("20. Super Admin WebAuthn passkeys enforce ECDSA signature, origin, UP/UV flags, single-use challenge, replay counter, and revocation", async () => {
    authRateLimiter.clearAll();
    const saLogin = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, password: "abcdefgh", portal: "super_admin" }),
    });
    assert.equal(saLogin.status, 200);
    const saToken = saLogin.body.access_token as string;
    const saHeaders = { Authorization: `Bearer ${saToken}`, "Content-Type": "application/json" };

    // Non-Super-Admin must receive 403 on passkey management routes
    const staffUser = db.prepare("SELECT id, username FROM users WHERE is_super_admin = 0 LIMIT 1").get() as {
      id: string;
      username: string;
    };
    const staffToken = createAccessToken({
      userId: staffUser.id,
      username: staffUser.username,
      isSuperAdmin: false,
      roleName: "Cashier",
    }).token;
    const deniedCreds = await jsonReq("/auth/webauthn/credentials", {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(deniedCreds.status, 403);

    // Helper: create a real ECDSA P-256 virtual FIDO2 authenticator in Node crypto
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const xBytes = Buffer.from(jwk.x, "base64url");
    const yBytes = Buffer.from(jwk.y, "base64url");
    const credIdBytes = crypto.randomBytes(32);
    const credIdB64Url = credIdBytes.toString("base64url");

    // Encode CBOR COSE ES256 public key: {1: 2, 3: -7, -1: 1, -2: x, -3: y}
    const cosePublicKey = Buffer.concat([
      Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
      xBytes,
      Buffer.from([0x22, 0x58, 0x20]),
      yBytes,
    ]);

    const originUrl = baseUrl.replace(/\/api\/v1$/, "");
    const rpIdHash = crypto.createHash("sha256").update("127.0.0.1", "utf8").digest();

    const buildAttestationPayload = (challenge: string, origin: string, signCount = 1) => {
      const clientDataJSON = Buffer.from(
        JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }),
        "utf8"
      ).toString("base64url");
      const flags = Buffer.from([0x45]); // UP (0x01) | UV (0x04) | AT (0x40)
      const countBuf = Buffer.alloc(4);
      countBuf.writeUInt32BE(signCount);
      const aaguid = Buffer.alloc(16, 0);
      const credLenBuf = Buffer.alloc(2);
      credLenBuf.writeUInt16BE(credIdBytes.length);
      const authData = Buffer.concat([rpIdHash, flags, countBuf, aaguid, credLenBuf, credIdBytes, cosePublicKey]);

      const prefix = Buffer.from([0xa3, 0x63, ...Buffer.from("fmt"), 0x64, ...Buffer.from("none"), 0x67, ...Buffer.from("attStmt"), 0xa0, 0x68, ...Buffer.from("authData")]);
      const lenHeader = Buffer.from([0x58, authData.length]);
      const attestationObject = Buffer.concat([prefix, lenHeader, authData]).toString("base64url");

      return {
        id: credIdB64Url,
        rawId: credIdB64Url,
        type: "public-key",
        authenticatorAttachment: "platform",
        clientExtensionResults: {},
        response: {
          clientDataJSON,
          attestationObject,
          transports: ["internal"],
        },
      };
    };

    const buildAssertionPayload = (
      challenge: string,
      origin: string,
      signCount: number,
      opts?: { uv?: boolean; tamperSig?: boolean }
    ) => {
      const clientDataStr = JSON.stringify({
        type: "webauthn.get",
        challenge,
        origin,
        crossOrigin: false,
      });
      const clientDataJSON = Buffer.from(clientDataStr, "utf8").toString("base64url");
      const clientDataHash = crypto.createHash("sha256").update(clientDataStr, "utf8").digest();
      const flagsByte = opts?.uv === false ? 0x01 : 0x05; // UP=0x01, UV=0x04
      const countBuf = Buffer.alloc(4);
      countBuf.writeUInt32BE(signCount);
      const authData = Buffer.concat([rpIdHash, Buffer.from([flagsByte]), countBuf]);
      const sigData = Buffer.concat([authData, clientDataHash]);
      const signature = crypto.sign("sha256", sigData, privateKey);
      if (opts?.tamperSig) {
        signature[signature.length - 1] ^= 0xff;
      }
      return {
        id: credIdB64Url,
        rawId: credIdB64Url,
        type: "public-key",
        authenticatorAttachment: "platform",
        clientExtensionResults: {},
        response: {
          clientDataJSON,
          authenticatorData: authData.toString("base64url"),
          signature: signature.toString("base64url"),
          userHandle: Buffer.from(saLogin.body.user.id, "utf8").toString("base64url"),
        },
      };
    };

    // Step 1: Begin passkey registration
    const regOptsRes = await jsonReq("/auth/webauthn/register/options", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(regOptsRes.status, 200);
    const regChallenge = regOptsRes.body.options.challenge as string;

    // Wrong origin must be rejected cleanly
    const badOriginReg = await jsonReq("/auth/webauthn/register/verify", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        device_name: "Evil Origin Key",
        credential: buildAttestationPayload(regChallenge, "https://attacker.example", 1),
      }),
    });
    assert.equal(badOriginReg.status, 400);

    // Valid origin & attestation succeeds
    const goodReg = await jsonReq("/auth/webauthn/register/verify", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        device_name: "Test Virtual YubiKey",
        credential: buildAttestationPayload(regChallenge, originUrl, 1),
      }),
    });
    assert.equal(goodReg.status, 201);
    const createdPasskeyId = goodReg.body.id as string;

    // Replay of the same single-use registration challenge must fail
    const replayReg = await jsonReq("/auth/webauthn/register/verify", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        device_name: "Replayed Key",
        credential: buildAttestationPayload(regChallenge, originUrl, 1),
      }),
    });
    assert.equal(replayReg.status, 400);

    // List registered passkeys
    const listRes = await jsonReq("/auth/webauthn/credentials", { headers: saHeaders });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.length, 1);
    assert.equal(listRes.body[0].device_name, "Test Virtual YubiKey");

    // Step 2: Public passkey login options reject non-Super-Admin
    const nonSuperOpts = await jsonReq("/auth/webauthn/login/options", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: staffUser.username }),
    });
    assert.equal(nonSuperOpts.status, 400);

    // Valid login options for Super Admin
    const loginOpts1 = await jsonReq("/auth/webauthn/login/options", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME }),
    });
    assert.equal(loginOpts1.status, 200);
    const authChallenge1 = loginOpts1.body.options.challenge as string;

    // Reject UV=0 (unverified biometric/PIN flag)
    const noUvRes = await jsonReq("/auth/webauthn/login/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        credential: buildAssertionPayload(authChallenge1, originUrl, 2, { uv: false }),
      }),
    });
    assert.equal(noUvRes.status, 401);

    // Reject tampered signature
    const badSigRes = await jsonReq("/auth/webauthn/login/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        credential: buildAssertionPayload(authChallenge1, originUrl, 2, { tamperSig: true }),
      }),
    });
    assert.equal(badSigRes.status, 401);

    // Valid ECDSA signature + increasing counter=2 issues real session tokens
    const passkeyAuthOk = await jsonReq("/auth/webauthn/login/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        credential: buildAssertionPayload(authChallenge1, originUrl, 2),
      }),
    });
    assert.equal(passkeyAuthOk.status, 200);
    assert.ok(passkeyAuthOk.body.access_token);
    assert.equal(passkeyAuthOk.body.user.username, SA_USERNAME);
    assert.equal(passkeyAuthOk.body.user.is_super_admin, true);

    // Replay counter attack check: counter=2 (not > stored counter 2) must fail
    const loginOpts2 = await jsonReq("/auth/webauthn/login/options", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME }),
    });
    assert.equal(loginOpts2.status, 200);
    const authChallenge2 = loginOpts2.body.options.challenge as string;

    const clonedCounterRes = await jsonReq("/auth/webauthn/login/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        credential: buildAssertionPayload(authChallenge2, originUrl, 2),
      }),
    });
    assert.equal(clonedCounterRes.status, 401);

    // Step 3: Revoke passkey & verify subsequent passkey login is blocked
    const revokeRes = await jsonReq(`/auth/webauthn/credentials/${createdPasskeyId}`, {
      method: "DELETE",
      headers: saHeaders,
    });
    assert.equal(revokeRes.status, 200);

    const revokedVerifyRes = await jsonReq("/auth/webauthn/login/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: SA_USERNAME,
        credential: buildAssertionPayload(authChallenge2, originUrl, 3),
      }),
    });
    assert.equal(revokedVerifyRes.status, 401);
  });

  test("21. Initial setup email/phone persistence, staff password reset session revocation, forced change, deactivation & strict RBAC", async () => {
    authRateLimiter.clearAll();

    // 21a. Isolated DB verifies optional email & phone_number on initial Super Admin setup + duplicate lock
    const setupDir = fs.mkdtempSync(path.join(os.tmpdir(), "selam-setup-meta-"));
    const setupDb = openDatabase(path.join(setupDir, "setup_meta.db"));
    const setupApp = createApiApp({ getDatabase: () => setupDb });
    const setupServer = await new Promise<http.Server>((resolve) => {
      const s = setupApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const addr = setupServer.address() as { port: number };
      const setupBase = `http://127.0.0.1:${addr.port}/api/v1`;

      const badEmailRes = await fetch(`${setupBase}/auth/super-admin/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "Owner Admin",
          username: "owneradmin",
          email: "not-an-email",
          phone_number: "+251911000001",
          password: "abcdefgh",
          confirm_password: "abcdefgh",
        }),
      });
      assert.equal(badEmailRes.status, 422);

      const okSetupRes = await fetch(`${setupBase}/auth/super-admin/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "Owner Admin",
          username: "owneradmin",
          email: "owner@selamhospital.org",
          phone_number: "+251911000001",
          password: "abcdefgh",
          confirm_password: "abcdefgh",
        }),
      });
      assert.equal(okSetupRes.status, 201);
      const okBody = await okSetupRes.json();
      assert.equal(okBody.email, "owner@selamhospital.org");
      assert.equal(okBody.phone_number, "+251911000001");
      assert.equal(okBody.is_super_admin, true);

      const secondSetupRes = await fetch(`${setupBase}/auth/super-admin/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "Second Admin",
          username: "secondadmin",
          password: "abcdefgh",
          confirm_password: "abcdefgh",
        }),
      });
      assert.equal(secondSetupRes.status, 403);
    } finally {
      await new Promise<void>((resolve) => setupServer.close(() => resolve()));
      setupDb.close();
      fs.rmSync(setupDir, { recursive: true, force: true });
    }

    // 21b. Log in as Super Admin on main QA DB
    const saLogin = await jsonReq("/auth/super-admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: SA_USERNAME, password: "abcdefgh", portal: "super_admin" }),
    });
    assert.equal(saLogin.status, 200);
    const saHeaders = {
      Authorization: `Bearer ${saLogin.body.access_token}`,
      "Content-Type": "application/json",
    };

    const rolesRes = await jsonReq("/roles", { headers: saHeaders });
    assert.equal(rolesRes.status, 200);
    const cashierRole = rolesRes.body.find((r: any) => r.role_name === "Cashier");
    const superRole = rolesRes.body.find((r: any) => r.role_name === "Super Admin");
    const deptsRes = await jsonReq("/departments", { headers: saHeaders });
    const cashierDept = deptsRes.body[0];

    // Create a Cashier staff user with permanent credentials (no initial forced change)
    const createStaff = await jsonReq("/users", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        full_name: "Selam Cashier",
        username: "cashier.rbac",
        role_id: cashierRole.id,
        department_id: cashierDept.id,
        position: "POS Cashier",
        password: "cashierpw",
        confirm_password: "cashierpw",
        must_change_password: false,
      }),
    });
    assert.equal(createStaff.status, 201);
    const createdStaffId = createStaff.body.id as string;

    // Staff signs in via staff portal
    const staffLogin1 = await jsonReq("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "cashier.rbac", password: "cashierpw", portal: "staff" }),
    });
    assert.equal(staffLogin1.status, 200);
    const staffToken1 = staffLogin1.body.access_token as string;
    const staffRefresh1 = staffLogin1.body.refresh_token as string;
    const staffHeaders1 = {
      Authorization: `Bearer ${staffToken1}`,
      "Content-Type": "application/json",
    };

    // Strict RBAC checks: Cashier cannot create Super Admin, modify users, modify roles, view users, view Owner Finance, or view Payroll
    assert.equal((await jsonReq("/users", { headers: staffHeaders1 })).status, 403);
    assert.equal(
      (
        await jsonReq("/users", {
          method: "POST",
          headers: staffHeaders1,
          body: JSON.stringify({
            full_name: "Rogue Admin",
            username: "rogueadmin",
            role_id: superRole.id,
            password: "roguepass",
            confirm_password: "roguepass",
          }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await jsonReq(`/users/${createdStaffId}`, {
          method: "PUT",
          headers: staffHeaders1,
          body: JSON.stringify({ role_id: superRole.id }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await jsonReq(`/roles/${cashierRole.id}/permissions`, {
          method: "PUT",
          headers: staffHeaders1,
          body: JSON.stringify({ permission_names: ["users.manage", "roles.manage"] }),
        })
      ).status,
      403
    );
    assert.equal((await jsonReq("/owner/dashboard", { headers: staffHeaders1 })).status, 403);
    assert.equal((await jsonReq("/payroll/dashboard", { headers: staffHeaders1 })).status, 403);

    // Super Admin resets staff password -> SQL runs cleanly (200), revokes all prior staff sessions immediately
    const resetRes = await jsonReq(`/users/${createdStaffId}/reset-password`, {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        temporary_password: "tempresetpw",
        confirm_temporary_password: "tempresetpw",
        revoke_sessions: true,
      }),
    });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body.must_change_password, true);

    // Prior Bearer access token & refresh token must be rejected immediately (401)
    assert.equal((await jsonReq("/auth/me", { headers: staffHeaders1 })).status, 401);
    assert.equal(
      (
        await jsonReq("/auth/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refresh_token: staffRefresh1 }),
        })
      ).status,
      401
    );

    // Staff signs in with temporary password -> must_change_password=true blocks operational routes until changed
    const staffLogin2 = await jsonReq("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "cashier.rbac", password: "tempresetpw", portal: "staff" }),
    });
    assert.equal(staffLogin2.status, 200);
    assert.equal(staffLogin2.body.user.must_change_password, true);
    const staffHeaders2 = {
      Authorization: `Bearer ${staffLogin2.body.access_token}`,
      "Content-Type": "application/json",
    };
    assert.equal((await jsonReq("/products", { headers: staffHeaders2 })).status, 403);

    // Staff sets personal permanent password -> operational access restored
    const staffChangePw = await jsonReq("/auth/change-password", {
      method: "POST",
      headers: staffHeaders2,
      body: JSON.stringify({
        current_password: "tempresetpw",
        new_password: "personalpw",
        confirm_password: "personalpw",
      }),
    });
    assert.equal(staffChangePw.status, 200);

    const staffLogin3 = await jsonReq("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "cashier.rbac", password: "personalpw", portal: "staff" }),
    });
    assert.equal(staffLogin3.status, 200);
    assert.equal(staffLogin3.body.user.must_change_password, false);
    const staffHeaders3 = { Authorization: `Bearer ${staffLogin3.body.access_token}` };
    assert.equal((await jsonReq("/products", { headers: staffHeaders3 })).status, 200);

    // Super Admin deactivates staff account -> active session revoked & login denied (403)
    const deactivateRes = await jsonReq(`/users/${createdStaffId}/status`, {
      method: "PATCH",
      headers: saHeaders,
      body: JSON.stringify({ is_active: false }),
    });
    assert.equal(deactivateRes.status, 200);
    assert.equal(deactivateRes.body.is_active, false);
    assert.equal((await jsonReq("/auth/me", { headers: staffHeaders3 })).status, 403);
    assert.equal(
      (
        await jsonReq("/auth/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refresh_token: staffLogin3.body.refresh_token }),
        })
      ).status,
      401
    );

    const blockedLogin = await jsonReq("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "cashier.rbac", password: "personalpw", portal: "staff" }),
    });
    assert.equal(blockedLogin.status, 403);
  });

  test("22. Full 10-step Initial Super Admin Signup -> Login -> Dashboard -> Lock -> Restart -> Data Preservation", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "selam-e2e10-"));
    const e2eDbPath = path.join(dir, "e2e10.db");
    let e2eDb = openDatabase(e2eDbPath);

    // Seed pre-existing cafeteria product & category records to verify non-destructive preservation
    const catRow = e2eDb.prepare("SELECT id FROM product_categories LIMIT 1").get() as { id: string };
    const unitRow = e2eDb.prepare("SELECT id FROM units_of_measure LIMIT 1").get() as { id: string };
    const prodId = crypto.randomUUID();
    e2eDb
      .prepare(
        `INSERT INTO products (id, product_code, product_name, category_id, unit_id, selling_price, purchase_price, is_active, is_available_for_service, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`
      )
      .run(prodId, "SKU-E2E-001", "Selam Shiro Meal", catRow.id, unitRow.id, 180, 90, utcNowIso(), utcNowIso());

    let e2eApp = createApiApp({ getDatabase: () => e2eDb });
    let e2eServer = await new Promise<http.Server>((resolve) => {
      const s = e2eApp.listen(0, "127.0.0.1", () => resolve(s));
    });

    try {
      const addr1 = e2eServer.address() as { port: number };
      const api1 = `http://127.0.0.1:${addr1.port}/api/v1`;

      // Step 1: No Super Admin exists -> signup gate open (health + bootstrap-status)
      const health1 = await (await fetch(`${api1}/health`)).json();
      const bs1 = await (await fetch(`${api1}/auth/bootstrap-status`)).json();
      assert.equal(health1.super_admin_initialized, false);
      assert.equal(bs1.super_admin_initialized, false);
      assert.equal(bs1.setup_open, true);

      // Step 2: Initial Super Admin signup succeeds (201)
      const signupRes = await fetch(`${api1}/auth/super-admin/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "Hospital Owner Admin",
          username: "hospitaladmin",
          email: "admin@selamhospital.org",
          phone_number: "+251911223344",
          password: "selamowner",
          confirm_password: "selamowner",
        }),
      });
      assert.equal(signupRes.status, 201);
      const signupUser = await signupRes.json();
      assert.equal(signupUser.username, "hospitaladmin");
      assert.equal(signupUser.role_name, "Super Admin");
      assert.equal(signupUser.is_super_admin, true);

      // Step 3: Account persisted in database
      const storedUser = e2eDb
        .prepare("SELECT username, is_super_admin, is_initial_super_admin, is_active, email, phone_number FROM users WHERE id = ?")
        .get(signupUser.id) as {
        username: string;
        is_super_admin: number;
        is_initial_super_admin: number;
        is_active: number;
        email: string;
        phone_number: string;
      };
      assert.equal(storedUser.username, "hospitaladmin");
      assert.equal(storedUser.is_super_admin, 1);
      assert.equal(storedUser.is_initial_super_admin, 1);
      assert.equal(storedUser.is_active, 1);
      assert.equal(storedUser.email, "admin@selamhospital.org");
      assert.equal(storedUser.phone_number, "+251911223344");

      // Step 4: Signup locks immediately -> bootstrap-status triggers Login view
      const bs2 = await (await fetch(`${api1}/auth/bootstrap-status`)).json();
      assert.equal(bs2.super_admin_initialized, true);
      assert.equal(bs2.initial_setup_completed, true);
      assert.equal(bs2.setup_open, false);

      // Step 5: Newly created Super Admin logs in
      const loginRes = await fetch(`${api1}/auth/super-admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "hospitaladmin",
          password: "selamowner",
          portal: "super_admin",
        }),
      });
      assert.equal(loginRes.status, 200);
      const loginJson = await loginRes.json();
      assert.ok(loginJson.access_token);
      assert.equal(loginJson.user.username, "hospitaladmin");

      // Step 6: Super Admin Dashboard endpoints open cleanly
      const saHeaders = { Authorization: `Bearer ${loginJson.access_token}` };
      const overviewRes = await fetch(`${api1}/auth/super-admin/security-overview`, { headers: saHeaders });
      assert.equal(overviewRes.status, 200);
      const usersRes = await fetch(`${api1}/users`, { headers: saHeaders });
      assert.equal(usersRes.status, 200);

      // Step 7: Repeated Super Admin signup is rejected (403)
      const repeatSignup = await fetch(`${api1}/auth/super-admin/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "Second Admin",
          username: "secondadmin",
          password: "selamsecond",
          confirm_password: "selamsecond",
        }),
      });
      assert.equal(repeatSignup.status, 403);

      // Step 8: Simulate server restart (close & reopen DB + Express server) -> signup remains locked
      await new Promise<void>((resolve) => e2eServer.close(() => resolve()));
      e2eDb.close();
      e2eDb = openDatabase(e2eDbPath);
      e2eApp = createApiApp({ getDatabase: () => e2eDb });
      e2eServer = await new Promise<http.Server>((resolve) => {
        const s = e2eApp.listen(0, "127.0.0.1", () => resolve(s));
      });
      const addr2 = e2eServer.address() as { port: number };
      const api2 = `http://127.0.0.1:${addr2.port}/api/v1`;

      const bsAfterRestart = await (await fetch(`${api2}/auth/bootstrap-status`)).json();
      assert.equal(bsAfterRestart.super_admin_initialized, true);
      assert.equal(bsAfterRestart.setup_open, false);
      const repeatAfterRestart = await fetch(`${api2}/auth/super-admin/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "Restart Intruder",
          username: "intruder",
          password: "selamowner",
          confirm_password: "selamowner",
        }),
      });
      assert.equal(repeatAfterRestart.status, 403);

      // Step 9: Incorrect password is rejected (401)
      const badLogin = await fetch(`${api2}/auth/super-admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "hospitaladmin",
          password: "wrongpasswd",
          portal: "super_admin",
        }),
      });
      assert.equal(badLogin.status, 401);

      // Step 10: Pre-existing cafeteria records remain intact
      const preservedProd = e2eDb
        .prepare("SELECT product_code, product_name, selling_price FROM products WHERE id = ?")
        .get(prodId) as { product_code: string; product_name: string; selling_price: string | number };
      assert.equal(preservedProd.product_code, "SKU-E2E-001");
      assert.equal(preservedProd.product_name, "Selam Shiro Meal");
      assert.equal(Number(preservedProd.selling_price), 180);
    } finally {
      await new Promise<void>((resolve) => e2eServer.close(() => resolve()));
      e2eDb.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});



