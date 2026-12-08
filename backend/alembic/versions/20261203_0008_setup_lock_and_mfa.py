"""Add persistent system_bootstrap_state, user_mfa_settings, and mfa_challenges tables

Revision ID: 20261203_0008
Revises: 20261130_0007
Create Date: 2026-12-03 10:30:00+00:00
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261203_0008"
down_revision = "20261130_0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "system_bootstrap_state",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("initial_setup_completed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column(
            "initial_super_admin_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("initial_super_admin_username", sa.String(length=80), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lock_source", sa.String(length=40), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )

    op.create_table(
        "user_mfa_settings",
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("mfa_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("totp_secret", sa.String(length=128), nullable=True),
        sa.Column("backup_codes_hashes", sa.Text(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column("enrolled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )

    op.create_table(
        "mfa_challenges",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("token_hash", sa.String(length=128), nullable=False, unique=True),
        sa.Column("remember_me", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("device_id", sa.String(length=120), nullable=True),
        sa.Column("failed_attempts", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )
    op.create_index("ix_mfa_challenges_user_id", "mfa_challenges", ["user_id"])

    op.execute(
        sa.text(
            """
            INSERT INTO system_bootstrap_state (id, initial_setup_completed, updated_at)
            VALUES ('primary', false, NOW())
            ON CONFLICT (id) DO NOTHING;
            """
        )
    )
    op.execute(
        sa.text(
            """
            UPDATE system_bootstrap_state
            SET initial_setup_completed = true,
                initial_super_admin_id = sub.id,
                initial_super_admin_username = sub.username,
                completed_at = COALESCE(completed_at, sub.created_at),
                lock_source = COALESCE(lock_source, 'migration_backfill'),
                updated_at = NOW()
            FROM (
                SELECT id, username, created_at
                FROM users
                WHERE is_initial_super_admin IS TRUE OR is_super_admin IS TRUE
                ORDER BY is_initial_super_admin DESC, created_at ASC
                LIMIT 1
            ) sub
            WHERE system_bootstrap_state.id = 'primary';
            """
        )
    )


def downgrade() -> None:
    op.drop_index("ix_mfa_challenges_user_id", table_name="mfa_challenges")
    op.drop_table("mfa_challenges")
    op.drop_table("user_mfa_settings")
    op.drop_table("system_bootstrap_state")
