"""增量 schema：create_all 无法新增的列在此补齐。"""
import logging

from sqlalchemy import inspect, text

from app.database import engine

logger = logging.getLogger(__name__)


def apply_lightweight_migrations() -> None:
    insp = inspect(engine)
    tables = set(insp.get_table_names())
    if "agent_runs" not in tables:
        return
    cols = {c["name"] for c in insp.get_columns("agent_runs")}
    if "conversation_id" in cols:
        return
    logger.info("迁移 agent_runs：添加 conversation_id 列")
    with engine.begin() as conn:
        conn.execute(
            text(
                "ALTER TABLE agent_runs ADD COLUMN conversation_id VARCHAR(32) NULL COMMENT '数据分析对话会话 ID'"
            )
        )
        try:
            conn.execute(text("CREATE INDEX ix_agent_runs_conversation_id ON agent_runs (conversation_id)"))
        except Exception:
            # 索引已存在时忽略
            pass