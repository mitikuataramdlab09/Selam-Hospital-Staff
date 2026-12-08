"""Add super_admin_invitations, password_recovery_tokens, license_configurations, and users.created_by

Revision ID: 20261129_0004
Revises: 20261129_0003
Create Date: 2026-11-29 06:00:00+00:00
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261129_0004"
down_revision = "20261129_0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "created_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )

    op.create_table(
        "super_admin_invitations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("token_hash", sa.String(length=128), nullable=False),
        sa.Column("intended_username", sa.String(length=80), nullable=True),
        sa.Column("intended_full_name", sa.String(length=150), nullable=True),
        sa.Column("note", sa.String(length=300), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "used_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("is_revoked", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("token_hash", name="uq_super_admin_invitations_token_hash"),
    )
    op.create_index("ix_super_admin_invitations_token_hash", "super_admin_invitations", ["token_hash"])
    op.create_index("ix_super_admin_invitations_expires_at", "super_admin_invitations", ["expires_at"])
    op.create_index("ix_super_admin_invitations_created_by", "super_admin_invitations", ["created_by"])

    op.create_table(
        "password_recovery_tokens",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("token_hash", sa.String(length=128), nullable=True),
        sa.Column("status", sa.String(length=24), nullable=False, server_default=sa.text("'pending'")),
        sa.Column("requested_by_username", sa.String(length=80), nullable=False),
        sa.Column("reason", sa.String(length=300), nullable=True),
        sa.Column("requested_ip", sa.String(length=64), nullable=True),
        sa.Column(
            "authorized_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("authorized_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("token_hash", name="uq_password_recovery_tokens_token_hash"),
    )
    op.create_index("ix_password_recovery_tokens_user_id", "password_recovery_tokens", ["user_id"])
    op.create_index("ix_password_recovery_tokens_status", "password_recovery_tokens", ["status"])
    op.create_index("ix_password_recovery_tokens_token_hash", "password_recovery_tokens", ["token_hash"])

    op.create_table(
        "license_configurations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("licensed_organization_name", sa.String(length=200), nullable=True),
        sa.Column("license_status", sa.String(length=64), nullable=True),
        sa.Column("notes", sa.String(length=500), nullable=True),
        sa.Column(
            "updated_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("license_configurations")
    op.drop_index("ix_password_recovery_tokens_token_hash", table_name="password_recovery_tokens")
    op.drop_index("ix_password_recovery_tokens_status", table_name="password_recovery_tokens")
    op.drop_index("ix_password_recovery_tokens_user_id", table_name="password_recovery_tokens")
    op.drop_table("password_recovery_tokens")
    op.drop_index("ix_super_admin_invitations_created_by", table_name="super_admin_invitations")
    op.drop_index("ix_super_admin_invitations_expires_at", table_name="super_admin_invitations")
    op.drop_index("ix_super_admin_invitations_token_hash", table_name="super_admin_invitations")
    op.drop_table("super_admin_invitations")
    op.drop_column("users", "created_by")
