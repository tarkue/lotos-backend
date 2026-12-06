"""Store the Lumi H5P exercise separately from homework Markdown."""

import sqlalchemy as sa

from alembic import op

revision = "0f9e8b7c6d51"
down_revision = "d1b6e0c312ab"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "homework_assignments", sa.Column("h5p_activity", sa.JSON(), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("homework_assignments", "h5p_activity")
