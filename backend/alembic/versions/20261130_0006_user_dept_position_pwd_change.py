"""Add department_id, position, and last_password_change_at to users

Revision ID: 20261130_0006
Revises: 20261129_0005
Create Date: 2026-11-30 01:15:00+00:00
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261130_0006"
down_revision = "20261129_0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("department_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column("users", sa.Column("position", sa.String(length=120), nullable=True))
    op.add_column("users", sa.Column("last_password_change_at", sa.DateTime(timezone=True), nullable=True))
    op.create_foreign_key(
        "fk_users_department_id",
        "users",
        "departments",
        ["department_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_users_department_id", "users", ["department_id"])


def downgrade() -> None:
    op.drop_index("ix_users_department_id", table_name="users")
    op.drop_constraint("fk_users_department_id", "users", type_="foreignkey")
    op.drop_column("users", "last_password_change_at")
    op.drop_column("users", "position")
    op.drop_column("users", "department_id")
