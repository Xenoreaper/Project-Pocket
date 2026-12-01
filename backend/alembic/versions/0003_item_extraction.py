"""
Store the extraction result with each saved item.

Purely additive: three new nullable columns on `saved_items`. Existing rows keep
NULL, which means "not extracted yet". `tests/test_migrations.py` checks that the
result matches `app/models.py`.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-01
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# Revision identifiers used by Alembic.
revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the columns. SQLite can add nullable columns without rebuilding the table."""
    op.add_column("saved_items", sa.Column("extraction_status", sa.String(), nullable=True))
    op.add_column(
        "saved_items", sa.Column("extraction_data", sa.JSON(none_as_null=True), nullable=True)
    )
    op.add_column("saved_items", sa.Column("extraction_error", sa.String(), nullable=True))


def downgrade() -> None:
    """Drop the columns. This deletes all stored extraction results (they can be recreated)."""
    op.drop_column("saved_items", "extraction_error")
    op.drop_column("saved_items", "extraction_data")
    op.drop_column("saved_items", "extraction_status")
