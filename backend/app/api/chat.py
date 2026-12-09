from typing import Annotated

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.common.response import Response
from app.dependencies.auth import get_current_user
from app.database import get_db
from app.models.user import User
from app.schemas.chat import ChatRequest, ConfirmRequest
from app.schemas.conversation import ConversationCreate, ConversationPatch
from app.services import chat_service, confirmation_service, conversation_service

router = APIRouter(prefix="/chat", tags=["AI对话"])


@router.get("/conversations")
def list_conversations(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=50),
):
    rows, total = conversation_service.list_conversations(db, current_user.id, page, page_size)
    return Response.success(
        data={
            "list": [conversation_service.conversation_to_summary(r) for r in rows],
            "total": total,
        }
    )


@router.post("/conversations")
def create_conversation(
    body: ConversationCreate,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
):
    row = conversation_service.create_conversation(db, current_user.id, body.title)
    return Response.success(data=conversation_service.conversation_to_detail(row))


@router.get("/conversations/{conversation_id}")
def get_conversation(
    conversation_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
):
    row = conversation_service.get_owned(db, conversation_id, current_user.id)
    return Response.success(data=conversation_service.conversation_to_detail(row))


@router.patch("/conversations/{conversation_id}")
def patch_conversation(
    conversation_id: str,
    body: ConversationPatch,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
):
    snap = body.snapshot.model_dump() if body.snapshot else None
    row = conversation_service.patch_conversation(
        db,
        conversation_id,
        current_user.id,
        title=body.title,
        snapshot=snap,
        has_pending_confirm=body.has_pending_confirm,
    )
    return Response.success(data=conversation_service.conversation_to_detail(row))


@router.delete("/conversations/{conversation_id}")
def delete_conversation(
    conversation_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
):
    conversation_service.soft_delete(db, conversation_id, current_user.id)
    return Response.success(message="已删除")


@router.post("/stream")
def chat_stream(
    body: ChatRequest, current_user: Annotated[User, Depends(get_current_user)]
):
    """会话归属与 history 以服务端快照为准。"""
    return StreamingResponse(
        chat_service.stream_chat(
            question=body.question,
            user_id=current_user.id,
            history=[turn.model_dump() for turn in body.history],
            conversation_id=body.conversation_id,
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/actions/confirm")
def confirm_actions(
    body: ConfirmRequest, current_user: Annotated[User, Depends(get_current_user)]
):
    result = confirmation_service.resume_actions(
        body.thread_id, body.approved, current_user.id
    )
    return Response.success(data=result)