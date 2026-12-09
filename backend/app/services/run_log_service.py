"""本人最近运行摘要，供对话图节点直调（与 MCP query_logs 契约一致）。"""
from sqlalchemy import select

from app.database import SessionLocal
from app.observability.models import AgentRun


def query_recent_runs(user_id: int, exclude_run_id: int | None = None, limit: int = 5) -> list[dict]:
    with SessionLocal() as db:
        query = select(AgentRun).where(AgentRun.user_id == user_id)
        runs = db.scalars(query.order_by(AgentRun.id.desc()).limit(limit))
        rows = [
            {
                "run_id": row.id,
                "question": row.question,
                "status": row.status,
                "route": row.route,
                "elapsed_ms": row.elapsed_ms,
            }
            for row in runs
        ]
    if exclude_run_id is not None:
        rows = [row for row in rows if row["run_id"] != exclude_run_id]
    return rows