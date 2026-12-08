"""
Bookkeeping for the background extraction worker.

Purely additive: two new nullable columns on `saved_items`. `extraction_attempts`
counts failed attempts with a retryable cause (an LLM request error), and
`extraction_next_attempt_at` says when the worker may try again. Both live in the
database instead of in memory, so a restart of the server forgets nothing. Existing
rows keep NULL, which reads as "no failed attempt, due now". `tests/test_migrations.py`
checks that the result matches `app/models.py`.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-08
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# Revision identifiers used by Alembic.
revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the columns. SQLite can add nullable columns without rebuilding the table."""
    op.add_column("saved_items", sa.Column("extraction_attempts", sa.Integer(), nullable=True))
    op.add_column(
        "saved_items", sa.Column("extraction_next_attempt_at", sa.DateTime(), nullable=True)
    )


def downgrade() -> None:
    """Drop the columns. Only the retry bookkeeping is lost, no extraction result."""
    op.drop_column("saved_items", "extraction_next_attempt_at")
    op.drop_column("saved_items", "extraction_attempts")
