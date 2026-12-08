"""Add is_initial_super_admin column and partial unique index on users

Revision ID: 20261130_0007
Revises: 20261130_0006
Create Date: 2026-11-30 01:35:00+00:00
"""

from alembic import op
import sqlalchemy as sa


revision = "20261130_0007"
down_revision = "20261130_0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "is_initial_super_admin",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.create_index(
        "uq_users_initial_super_admin",
        "users",
        ["is_initial_super_admin"],
        unique=True,
        postgresql_where=sa.text("is_initial_super_admin IS TRUE"),
    )


def downgrade() -> None:
    op.drop_index("uq_users_initial_super_admin", table_name="users")
    op.drop_column("users", "is_initial_super_admin")
