"""会话 CRUD 与从快照重算 history。"""
import json
from datetime import datetime
from uuid import uuid4

from sqlalchemy import select, func
from sqlalchemy.orm import Session

from app.common.exceptions import BusinessException
from app.database import SessionLocal
from app.models.chat_conversation import ChatConversation

MAX_CONVERSATIONS_PER_USER = 50
MAX_ROUNDS_IN_SNAPSHOT = 20
# 首页一键巡检专用会话：按标题或快照 source 复用，避免每次新建会话。
PATROL_CONVERSATION_TITLE = "系统一键巡检"
PATROL_SNAPSHOT_SOURCE = "patrol"


def _empty_snapshot(user_id: int, conversation_id: str) -> dict:
    return {
        "version": 2,
        "owner": user_id,
        "conversationId": conversation_id,
        "expiresAt": 0,
        "draft": "",
        "messages": [],
    }


def _parse_snapshot(row: ChatConversation) -> dict:
    try:
        data = json.loads(row.snapshot_json or "{}")
    except json.JSONDecodeError:
        return _empty_snapshot(row.user_id, row.id)
    if data.get("conversationId") != row.id:
        return _empty_snapshot(row.user_id, row.id)
    return data


def _sync_meta_from_snapshot(row: ChatConversation, snap: dict) -> None:
    messages = snap.get("messages") or []
    if not isinstance(messages, list):
        messages = []
    messages = messages[-MAX_ROUNDS_IN_SNAPSHOT:]
    snap["messages"] = messages
    row.message_count = len(messages)
    row.snapshot_json = json.dumps(snap, ensure_ascii=False)
    row.snapshot_version = int(snap.get("version") or 2)
    for m in reversed(messages):
        if isinstance(m, dict) and m.get("question"):
            row.last_question = str(m["question"])[:500]
            break
    else:
        row.last_question = None


def get_owned(db: Session, conversation_id: str, user_id: int) -> ChatConversation:
    row = db.get(ChatConversation, conversation_id)
    if not row or row.user_id != user_id or row.deleted_at is not None:
        raise BusinessException("会话不存在", code=404)
    return row


def list_conversations(db: Session, user_id: int, page: int = 1, page_size: int = 50):
    q = (
        select(ChatConversation)
        .where(ChatConversation.user_id == user_id, ChatConversation.deleted_at.is_(None))
        .order_by(ChatConversation.update_time.desc())
    )
    total = db.scalar(
        select(func.count()).select_from(ChatConversation).where(
            ChatConversation.user_id == user_id, ChatConversation.deleted_at.is_(None)
        )
    ) or 0
    rows = db.scalars(q.offset((page - 1) * page_size).limit(page_size)).all()
    return rows, total


def _find_patrol_conversation(db: Session, user_id: int) -> ChatConversation | None:
    row = db.scalar(
        select(ChatConversation)
        .where(
            ChatConversation.user_id == user_id,
            ChatConversation.deleted_at.is_(None),
            ChatConversation.title == PATROL_CONVERSATION_TITLE,
        )
        .order_by(ChatConversation.update_time.desc())
        .limit(1)
    )
    if row:
        return row
    rows = db.scalars(
        select(ChatConversation).where(
            ChatConversation.user_id == user_id,
            ChatConversation.deleted_at.is_(None),
        )
    ).all()
    for candidate in rows:
        snap = _parse_snapshot(candidate)
        if snap.get("source") == PATROL_SNAPSHOT_SOURCE:
            return candidate
    return None


def get_or_create_patrol_conversation(db: Session, user_id: int) -> ChatConversation:
    """每用户至多一个未删除的巡检会话，供 patrol 与 stream_chat 绑定。"""
    row = _find_patrol_conversation(db, user_id)
    if row:
        return row
    count = db.scalar(
        select(func.count()).select_from(ChatConversation).where(
            ChatConversation.user_id == user_id, ChatConversation.deleted_at.is_(None)
        )
    ) or 0
    if count >= MAX_CONVERSATIONS_PER_USER:
        raise BusinessException(f"最多保留 {MAX_CONVERSATIONS_PER_USER} 个会话", code=400)
    cid = uuid4().hex
    snap = _empty_snapshot(user_id, cid)
    snap["source"] = PATROL_SNAPSHOT_SOURCE
    row = ChatConversation(
        id=cid,
        user_id=user_id,
        title=PATROL_CONVERSATION_TITLE,
        snapshot_json=json.dumps(snap, ensure_ascii=False),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def create_conversation(db: Session, user_id: int, title: str | None = None) -> ChatConversation:
    count = db.scalar(
        select(func.count()).select_from(ChatConversation).where(
            ChatConversation.user_id == user_id, ChatConversation.deleted_at.is_(None)
        )
    ) or 0
    if count >= MAX_CONVERSATIONS_PER_USER:
        raise BusinessException(f"最多保留 {MAX_CONVERSATIONS_PER_USER} 个会话", code=400)
    cid = uuid4().hex
    snap = _empty_snapshot(user_id, cid)
    row = ChatConversation(
        id=cid,
        user_id=user_id,
        title=(title or "新对话")[:200],
        snapshot_json=json.dumps(snap, ensure_ascii=False),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def conversation_to_summary(row: ChatConversation) -> dict:
    return {
        "id": row.id,
        "title": row.title,
        "last_question": row.last_question,
        "message_count": row.message_count,
        "has_pending_confirm": row.has_pending_confirm,
        "update_time": row.update_time.isoformat() if row.update_time else None,
    }


def conversation_to_detail(row: ChatConversation) -> dict:
    snap = _parse_snapshot(row)
    return {**conversation_to_summary(row), "snapshot": snap}


def patch_conversation(
    db: Session,
    conversation_id: str,
    user_id: int,
    *,
    title: str | None = None,
    snapshot: dict | None = None,
    has_pending_confirm: bool | None = None,
) -> ChatConversation:
    row = get_owned(db, conversation_id, user_id)
    if title is not None:
        row.title = title[:200]
    if has_pending_confirm is not None:
        row.has_pending_confirm = has_pending_confirm
    if snapshot is not None:
        if snapshot.get("conversationId") != conversation_id:
            raise BusinessException("快照与会话 ID 不一致", code=400)
        if snapshot.get("owner") != user_id:
            raise BusinessException("快照归属不一致", code=400)
        _sync_meta_from_snapshot(row, snapshot)
    db.commit()
    db.refresh(row)
    return row


def soft_delete(db: Session, conversation_id: str, user_id: int) -> None:
    row = get_owned(db, conversation_id, user_id)
    row.deleted_at = datetime.now()
    db.commit()


def sync_patrol_snapshot_after_run(
    db: Session,
    conversation_id: str,
    user_id: int,
    *,
    question: str,
    answer: str,
    run_id: int | None,
    result_payload: dict,
) -> None:
    """巡检完成后写入专用会话快照，避免对话页打开为空或被改成「新对话」。"""
    row = get_owned(db, conversation_id, user_id)
    snap = _parse_snapshot(row)
    snap["source"] = PATROL_SNAPSHOT_SOURCE
    messages = [m for m in (snap.get("messages") or []) if isinstance(m, dict)]
    next_id = max((int(m["id"]) for m in messages if isinstance(m.get("id"), int)), default=0) + 1
    err_text = result_payload.get("error") or ""
    if not isinstance(err_text, str):
        err_text = str(err_text) if err_text else ""
    query_failed = bool(result_payload.get("query_failed"))
    raw_result = result_payload.get("result")
    if isinstance(raw_result, dict):
        snapshot_result = {
            **raw_result,
            "rows": raw_result.get("rows") if isinstance(raw_result.get("rows"), list) else [],
            "columns": raw_result.get("columns") if isinstance(raw_result.get("columns"), list) else [],
        }
    else:
        snapshot_result = None
    raw_plan = result_payload.get("plan")
    if isinstance(raw_plan, dict):
        snapshot_plan = {**raw_plan, "pending_actions": list(raw_plan.get("pending_actions") or [])}
    else:
        snapshot_plan = None
    round_item = {
        "id": next_id,
        "question": question[:1000],
        "answer": (answer or "")[:8000],
        "steps": [],
        "done": True,
        "completed": not err_text and not query_failed,
        "stopped": False,
        "error": err_text[:500],
        "runId": run_id,
        "result": snapshot_result,
        "plan": snapshot_plan,
    }
    messages.append(round_item)
    snap["messages"] = messages[-MAX_ROUNDS_IN_SNAPSHOT:]
    row.title = PATROL_CONVERSATION_TITLE
    row.has_pending_confirm = bool(result_payload.get("confirmation"))
    _sync_meta_from_snapshot(row, snap)
    db.commit()


def history_from_snapshot(conversation_id: str, user_id: int) -> list[dict[str, str]]:
    """从服务端快照重算 history，供 stream_chat 使用。"""
    with SessionLocal() as db:
        row = get_owned(db, conversation_id, user_id)
        snap = _parse_snapshot(row)
    messages = snap.get("messages") or []
    turns: list[dict[str, str]] = []
    for m in messages:
        if not isinstance(m, dict):
            continue
        if not (m.get("completed") and m.get("done") and not m.get("error") and not m.get("stopped")):
            continue
        q = (m.get("question") or "").strip()
        a = (m.get("answer") or "").strip()
        if q:
            turns.append({"role": "user", "content": q[:500]})
        if a:
            turns.append({"role": "assistant", "content": a[:500]})
    return turns[-6:]