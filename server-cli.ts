import "dotenv/config";
import crypto from "node:crypto";
import {
  isInitialSetupCompleted,
  markInitialSetupCompleted,
  openDatabase,
  recordAuditLog,
  resolveSqlitePath,
} from "./server/db.ts";
import {
  generateRecoveryCode,
  getRecoveryConfig,
  hashPassword,
  hashToken,
  normalizeUsername,
  utcNowIso,
  validateStrictLowercasePassword,
  validateSuperAdminInitialPassword,
} from "./server/security.ts";

function parseArgs(argv: string[]): { command: string; flags: Record<string, string | boolean> } {
  const [command = "status", ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { command, flags };
}

function run(): void {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const dbPath = typeof flags.db === "string" ? flags.db : resolveSqlitePath();
  const db = openDatabase(dbPath);

  try {
    if (command === "status") {
      const supers = db
        .prepare(
          `SELECT u.id, u.username, u.full_name, u.is_active, u.is_initial_super_admin,
                  u.failed_login_attempts, u.locked_until, u.must_change_password, r.role_name
           FROM users u
           LEFT JOIN roles r ON r.id = u.role_id
           WHERE u.is_super_admin = 1
           ORDER BY u.created_at ASC`
        )
        .all();
      const totalUsers = (db.prepare("SELECT COUNT(*) as c FROM users").get() as { c: number }).c;
      const openRecoveryRequests = (
        db
          .prepare(
            "SELECT COUNT(*) as c FROM password_recovery_tokens WHERE status IN ('pending', 'authorized') AND used_at IS NULL AND revoked_at IS NULL"
          )
          .get() as { c: number }
      ).c;
      const initialSetupCompleted = isInitialSetupCompleted(db);
      console.log(
        JSON.stringify(
          {
            database: dbPath,
            total_users: totalUsers,
            super_admin_count: supers.length,
            initial_setup_completed: initialSetupCompleted,
            setup_open: !initialSetupCompleted,
            open_recovery_requests: openRecoveryRequests,
            super_admins: supers,
          },
          null,
          2
        )
      );
      return;
    }

    if (command === "list-recovery-requests") {
      const rows = db
        .prepare(
          `SELECT id, user_id, requested_by_username, status, delivery_channel, reason, requested_ip,
                  failed_attempts, authorized_at, expires_at, used_at, revoked_at, created_at
           FROM password_recovery_tokens
           ORDER BY created_at DESC
           LIMIT 50`
        )
        .all();
      console.log(JSON.stringify({ database: dbPath, recovery_requests: rows }, null, 2));
      return;
    }

    if (command === "issue-recovery-code") {
      const username = normalizeUsername(flags.username);
      if (!username) {
        console.error("Required flag: --username <username> [--reason \"<text>\"] [--ttl-minutes 15]");
        process.exit(1);
      }

      const user = db
        .prepare(
          `SELECT u.id, u.username, u.is_active, u.is_super_admin, r.role_name
           FROM users u
           LEFT JOIN roles r ON r.id = u.role_id
           WHERE LOWER(u.username) = LOWER(?)`
        )
        .get(username) as
        | { id: string; username: string; is_active: number; is_super_admin: number; role_name: string | null }
        | undefined;

      if (!user) {
        console.error(`No user found with username '${username}'.`);
        process.exit(1);
      }
      if (!user.is_active) {
        console.error(`Account '${user.username}' is inactive. Reactivate it before issuing recovery.`);
        process.exit(1);
      }

      const recCfg = getRecoveryConfig();
      const requestedTtl = Number(flags["ttl-minutes"] || recCfg.expiryMinutes);
      const ttlMinutes = Number.isFinite(requestedTtl) && requestedTtl >= 5 && requestedTtl <= 60 ? requestedTtl : recCfg.expiryMinutes;
      const reason = typeof flags.reason === "string" && flags.reason.trim() ? flags.reason.trim() : "Authorized via server CLI";
      const nowIso = utcNowIso();
      const expiresAt = utcNowIso(ttlMinutes * 60 * 1000);
      const rawCode = generateRecoveryCode();
      const requestId = crypto.randomUUID();

      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(
          `UPDATE password_recovery_tokens
           SET status = 'revoked', revoked_at = ?
           WHERE user_id = ? AND status IN ('pending', 'authorized') AND used_at IS NULL AND revoked_at IS NULL`
        ).run(nowIso, user.id);

        db.prepare(
          `INSERT INTO password_recovery_tokens (
            id, user_id, requested_by_username, token_hash, reason, requested_ip,
            status, delivery_channel, failed_attempts, authorized_by, authorized_at, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, 'local-cli', 'authorized', 'server_cli', 0, ?, ?, ?, ?)`
        ).run(requestId, user.id, user.username, hashToken(rawCode), reason, user.id, nowIso, expiresAt, nowIso);

        recordAuditLog(db, {
          userId: user.id,
          userRole: user.role_name || (user.is_super_admin ? "Super Admin" : null),
          action: "PASSWORD_RECOVERY_AUTHORIZED",
          moduleName: "auth",
          recordType: "password_recovery",
          recordId: requestId,
          description: `One-time recovery code issued for '${user.username}' via server CLI (expires in ${ttlMinutes} minutes).`,
          severity: "high",
        });
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      }

      console.log(
        JSON.stringify(
          {
            request_id: requestId,
            username: user.username,
            recovery_code: rawCode,
            expires_at: expiresAt,
            ttl_minutes: ttlMinutes,
            single_use: true,
          },
          null,
          2
        )
      );
      return;
    }

    if (command === "bootstrap-admin") {
      if (isInitialSetupCompleted(db)) {
        const existing = db.prepare("SELECT id, username FROM users WHERE is_super_admin = 1 LIMIT 1").get() as
          | { id: string; username: string }
          | undefined;
        console.error(
          `Initial Super Admin setup is permanently locked${existing ? ` ('${existing.username}')` : ""}. Use 'recover-super-admin' or 'issue-recovery-code' instead.`
        );
        process.exit(1);
      }
      const fullName = String(flags["full-name"] || "").trim();
      const username = normalizeUsername(flags.username);
      const password = String(flags.password || "");
      if (!fullName || !username || !password) {
        console.error("Required flags: --full-name <name> --username <username> --password <password>");
        process.exit(1);
      }
      const pwErr = validateSuperAdminInitialPassword(password);
      if (pwErr) {
        console.error(`Invalid password: ${pwErr}`);
        process.exit(1);
      }
      const role = db.prepare("SELECT id FROM roles WHERE role_name = 'Super Admin'").get() as
        | { id: string }
        | undefined;
      if (!role) {
        console.error("Super Admin role is missing.");
        process.exit(1);
      }
      const nowIso = utcNowIso();
      const userId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO users (
          id, full_name, username, password_hash, role_id, is_active, is_super_admin,
          is_initial_super_admin, must_change_password, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 1, 1, 1, 0, ?, ?)`
      ).run(userId, fullName, username, hashPassword(password), role.id, nowIso, nowIso);

      markInitialSetupCompleted(db, { userId, username, lockSource: "cli_bootstrap" });

      recordAuditLog(db, {
        userId,
        userRole: "Super Admin",
        action: "SUPER_ADMIN_BOOTSTRAPPED",
        moduleName: "auth",
        recordType: "user",
        recordId: userId,
        description: `Initial Super Admin '${username}' bootstrapped via Node CLI.`,
        severity: "high",
      });
      console.log(`Initial Super Admin '${username}' created in ${dbPath}.`);
      return;
    }

    if (command === "recover-super-admin") {
      const username = normalizeUsername(flags.username);
      const password = String(flags.password || "");
      const activate = Boolean(flags.activate);
      const forceChange = Boolean(flags["force-change"]);

      if (!username || !password) {
        console.error(
          "Required flags: --username <username> --password <8-12 lowercase letters> [--activate] [--force-change]"
        );
        process.exit(1);
      }

      const user = db
        .prepare("SELECT id, username, is_active, is_super_admin FROM users WHERE LOWER(username) = LOWER(?) AND is_super_admin = 1")
        .get(username) as { id: string; username: string; is_active: number; is_super_admin: number } | undefined;

      if (!user) {
        console.error(`No Super Admin account found with username '${username}'.`);
        process.exit(1);
      }

      const pwErr = validateStrictLowercasePassword(password);
      if (pwErr) {
        console.error(`Invalid password: ${pwErr}`);
        process.exit(1);
      }

      const nowIso = utcNowIso();
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(
          `UPDATE users SET
            password_hash = ?, failed_login_attempts = 0, locked_until = NULL,
            is_active = ?, must_change_password = ?, last_password_change_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          hashPassword(password),
          activate ? 1 : user.is_active,
          forceChange ? 1 : 0,
          nowIso,
          nowIso,
          user.id
        );

        db.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(
          nowIso,
          user.id
        );

        db.prepare(
          `UPDATE password_recovery_tokens
           SET status = 'revoked', revoked_at = ?
           WHERE user_id = ? AND status IN ('pending', 'authorized') AND used_at IS NULL AND revoked_at IS NULL`
        ).run(nowIso, user.id);

        recordAuditLog(db, {
          userId: user.id,
          userRole: "Super Admin",
          action: "SUPER_ADMIN_CLI_RECOVERED",
          moduleName: "auth",
          recordType: "user",
          recordId: user.id,
          description: `Super Admin '${user.username}' password recovered and lockout cleared via Node CLI.`,
          severity: "critical",
        });
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      }

      console.log(`Super Admin '${user.username}' recovered successfully (lockout cleared, prior sessions revoked).`);
      return;
    }

    console.error(
      `Unknown command '${command}'. Supported: status | list-recovery-requests | issue-recovery-code | bootstrap-admin | recover-super-admin`
    );
    process.exit(1);
  } finally {
    db.close();
  }
}

run();
