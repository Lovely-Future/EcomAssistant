"""LangGraph 检查点：SQLite 持久化（方案 Phase 3）。"""
import sqlite3
from functools import lru_cache

from langgraph.checkpoint.sqlite import SqliteSaver

from app.config import BASE_DIR

_CHECKPOINT_DB = BASE_DIR / "data" / "langgraph_checkpoints.db"
_CHECKPOINT_DB.parent.mkdir(parents=True, exist_ok=True)


@lru_cache(maxsize=1)
def get_checkpointer() -> SqliteSaver:
    conn = sqlite3.connect(str(_CHECKPOINT_DB), check_same_thread=False)
    saver = SqliteSaver(conn)
    saver.setup()
    return saver