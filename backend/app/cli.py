import argparse
from datetime import timedelta
import getpass
import json
import secrets
import sys
from sqlalchemy import func, select, text, update

from app.core.database import SessionLocal
from app.core.security import (
    hash_password,
    hash_token,
    utc_now,
    validate_super_admin_initial_password,
)
from app.models.rbac import Role
from app.models.user import PasswordRecoveryToken, RefreshToken, User
from app.services.audit_service import record_audit_log
from app.services.bootstrap import (
    create_first_super_admin,
    is_initial_setup_completed,
    seed_rbac_and_defaults,
)


def cmd_bootstrap_admin(args: argparse.Namespace) -> int:
    full_name = (args.full_name or input("Super Admin Full Name: ")).strip()
    username = (args.username or input("Super Admin Username: ")).strip()
    email = args.email if args.email is not None else input("Super Admin Email (optional): ").strip()
    phone = args.phone if args.phone is not None else input("Super Admin Phone (optional): ").strip()

    password = getpass.getpass("Super Admin Password (8-12 lowercase letters a-z): ")
    confirm = getpass.getpass("Confirm Password: ")
    if password != confirm:
        print("Error: Passwords do not match.", file=sys.stderr)
        return 1

    with SessionLocal() as db:
        try:
            user = create_first_super_admin(
                db,
                full_name=full_name,
                username=username,
                password=password,
                email=email or None,
                phone_number=phone or None,
                lock_source="cli_bootstrap",
            )
            print(f"Super Admin '{user.username}' (ID: {user.id}) created successfully.")
            return 0
        except Exception as exc:
            db.rollback()
            print(f"Bootstrap failed: {exc}", file=sys.stderr)
            return 1


def cmd_recover_super_admin(args: argparse.Namespace) -> int:
    username = (args.username or input("Super Admin Username to recover: ")).strip().lower()
    password = getpass.getpass("New Password (8-12 lowercase letters a-z): ")
    confirm = getpass.getpass("Confirm New Password: ")
    if password != confirm:
        print("Error: Passwords do not match.", file=sys.stderr)
        return 1
    err = validate_super_admin_initial_password(password)
    if err:
        print(f"Error: {err}", file=sys.stderr)
        return 1

    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.username == username, User.is_super_admin.is_(True)))
        if user is None:
            print("Error: Super Admin account not found.", file=sys.stderr)
            return 1

        now = utc_now()
        user.password_hash = hash_password(password)
        user.failed_login_attempts = 0
        user.locked_until = None
        if args.activate:
            user.is_active = True
        if args.force_change:
            user.must_change_password = True
        else:
            user.must_change_password = False
        user.last_password_change_at = now

        db.execute(
            update(RefreshToken)
            .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )
        db.execute(
            update(PasswordRecoveryToken)
            .where(
                PasswordRecoveryToken.user_id == user.id,
                PasswordRecoveryToken.status.in_(["pending", "authorized"]),
                PasswordRecoveryToken.used_at.is_(None),
                PasswordRecoveryToken.revoked_at.is_(None),
            )
            .values(status="revoked", revoked_at=now)
        )
        record_audit_log(
            db,
            user_id=user.id,
            user_role="Super Admin",
            action="SUPER_ADMIN_RECOVERED_CLI",
            module_name="auth",
            record_type="user",
            record_id=str(user.id),
            description=(
                f"Super Admin '{user.username}' credentials recovered via server CLI "
                f"(activated={bool(args.activate)}, force_change={bool(args.force_change)})."
            ),
            severity="critical",
        )
        db.commit()
        print(f"Super Admin '{user.username}' recovered and all active sessions revoked.")
        return 0


def cmd_issue_recovery_code(args: argparse.Namespace) -> int:
    username = (args.username or input("Username for one-time recovery code: ")).strip().lower()
    if not username:
        print("Error: Username is required.", file=sys.stderr)
        return 1

    ttl_minutes = max(5, min(60, int(args.ttl_minutes or 15)))
    now = utc_now()
    expires_at = now + timedelta(minutes=ttl_minutes)
    raw_code = f"REC-{secrets.token_urlsafe(9)}"

    with SessionLocal() as db:
        user = db.scalar(select(User).where(func.lower(User.username) == username))
        if user is None:
            print(f"Error: User '{username}' not found.", file=sys.stderr)
            return 1
        if not user.is_active:
            print(f"Error: Account '{user.username}' is inactive.", file=sys.stderr)
            return 1

        db.execute(
            update(PasswordRecoveryToken)
            .where(
                PasswordRecoveryToken.user_id == user.id,
                PasswordRecoveryToken.status.in_(["pending", "authorized"]),
                PasswordRecoveryToken.used_at.is_(None),
                PasswordRecoveryToken.revoked_at.is_(None),
            )
            .values(status="revoked", revoked_at=now)
        )
        rec = PasswordRecoveryToken(
            user_id=user.id,
            requested_by_username=user.username,
            token_hash=hash_token(raw_code),
            reason=args.reason or "Authorized via server CLI",
            requested_ip="local-cli",
            status="authorized",
            delivery_channel="server_cli",
            failed_attempts=0,
            authorized_by=user.id,
            authorized_at=now,
            expires_at=expires_at,
        )
        db.add(rec)
        db.flush()
        record_audit_log(
            db,
            user_id=user.id,
            user_role=user.role.role_name if user.role else None,
            action="PASSWORD_RECOVERY_AUTHORIZED",
            module_name="auth",
            record_type="password_recovery",
            record_id=str(rec.id),
            description=f"One-time recovery code issued for '{user.username}' via server CLI.",
            severity="high",
        )
        db.commit()
        print(
            json.dumps(
                {
                    "request_id": str(rec.id),
                    "username": user.username,
                    "recovery_code": raw_code,
                    "expires_at": expires_at.isoformat(),
                    "ttl_minutes": ttl_minutes,
                    "single_use": True,
                },
                indent=2,
            )
        )
    return 0


def cmd_list_recovery_requests(_: argparse.Namespace) -> int:
    with SessionLocal() as db:
        rows = db.scalars(
            select(PasswordRecoveryToken).order_by(PasswordRecoveryToken.created_at.desc()).limit(50)
        ).all()
        print(
            json.dumps(
                [
                    {
                        "id": str(r.id),
                        "username": r.requested_by_username,
                        "status": r.status,
                        "delivery_channel": r.delivery_channel,
                        "failed_attempts": r.failed_attempts,
                        "expires_at": r.expires_at.isoformat() if r.expires_at else None,
                        "used_at": r.used_at.isoformat() if r.used_at else None,
                        "revoked_at": r.revoked_at.isoformat() if r.revoked_at else None,
                        "created_at": r.created_at.isoformat(),
                    }
                    for r in rows
                ],
                indent=2,
            )
        )
    return 0


def cmd_seed_rbac(_: argparse.Namespace) -> int:
    with SessionLocal() as db:
        seed_rbac_and_defaults(db)
        print("System roles, permissions, organization profile, and Phase 1-3 defaults seeded.")
    return 0


def cmd_status(_: argparse.Namespace) -> int:
    with SessionLocal() as db:
        db.execute(text("SELECT 1"))
        super_admins = db.scalars(select(User).where(User.is_super_admin.is_(True))).all()
        total_users = db.scalar(select(func.count(User.id))) or 0
        total_roles = db.scalar(select(func.count(Role.id))) or 0
        setup_completed = is_initial_setup_completed(db)
        print(
            f"Database: connected | Roles: {total_roles} | Total Users: {total_users} | "
            f"Initial Setup Completed: {setup_completed}"
        )
        if not setup_completed and not super_admins:
            print("Super Admin status: NOT INITIALIZED (setup open)")
        else:
            for sa in super_admins:
                print(
                    f"Super Admin: username={sa.username}, active={sa.is_active}, "
                    f"locked={bool(sa.locked_until)}, must_change_password={sa.must_change_password}"
                )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Selam Cafeteria Management System Admin CLI")
    subparsers = parser.add_subparsers(dest="command", required=True)

    p_boot = subparsers.add_parser("bootstrap-admin", help="Create the initial Super Admin account safely.")
    p_boot.add_argument("--full-name", default=None)
    p_boot.add_argument("--username", default=None)
    p_boot.add_argument("--email", default=None)
    p_boot.add_argument("--phone", default=None)
    p_boot.set_defaults(func=cmd_bootstrap_admin)

    p_rec = subparsers.add_parser("recover-super-admin", help="Authorized server-side Super Admin credential recovery.")
    p_rec.add_argument("--username", default=None)
    p_rec.add_argument("--activate", action="store_true", help="Also reactivate the Super Admin if deactivated.")
    p_rec.add_argument("--force-change", action="store_true", help="Require password update on next login.")
    p_rec.set_defaults(func=cmd_recover_super_admin)

    p_issue = subparsers.add_parser("issue-recovery-code", help="Authorize and issue a one-time REC-... password recovery code.")
    p_issue.add_argument("--username", default=None)
    p_issue.add_argument("--reason", default=None)
    p_issue.add_argument("--ttl-minutes", type=int, default=15)
    p_issue.set_defaults(func=cmd_issue_recovery_code)

    p_list_rec = subparsers.add_parser("list-recovery-requests", help="List recent password recovery requests.")
    p_list_rec.set_defaults(func=cmd_list_recovery_requests)

    p_seed = subparsers.add_parser("seed-rbac", help="Seed system roles, permissions, and defaults.")
    p_seed.set_defaults(func=cmd_seed_rbac)

    p_status = subparsers.add_parser("status", help="Inspect database connectivity and Super Admin status.")
    p_status.set_defaults(func=cmd_status)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
