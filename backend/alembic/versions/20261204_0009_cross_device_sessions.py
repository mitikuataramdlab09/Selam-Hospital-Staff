"""Add cross-device session tracking columns to refresh_tokens and mfa_challenges

Revision ID: 20261204_0009
Revises: 20261203_0008
Create Date: 2026-12-04 00:30:00+00:00
"""

from alembic import op
import sqlalchemy as sa


revision = "20261204_0009"
down_revision = "20261203_0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("refresh_tokens", sa.Column("device_id", sa.String(length=120), nullable=True))
    op.add_column("refresh_tokens", sa.Column("device_name", sa.String(length=160), nullable=True))
    op.add_column("refresh_tokens", sa.Column("platform", sa.String(length=40), nullable=True))
    op.add_column("refresh_tokens", sa.Column("last_active_at", sa.DateTime(timezone=True), nullable=True))

    op.add_column("mfa_challenges", sa.Column("device_name", sa.String(length=160), nullable=True))
    op.add_column("mfa_challenges", sa.Column("platform", sa.String(length=40), nullable=True))


def downgrade() -> None:
    op.drop_column("mfa_challenges", "platform")
    op.drop_column("mfa_challenges", "device_name")

    op.drop_column("refresh_tokens", "last_active_at")
    op.drop_column("refresh_tokens", "platform")
    op.drop_column("refresh_tokens", "device_name")
    op.drop_column("refresh_tokens", "device_id")
