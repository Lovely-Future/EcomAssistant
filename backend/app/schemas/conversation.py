from pydantic import BaseModel, Field


class ConversationSummary(BaseModel):
    id: str
    title: str
    last_question: str | None = None
    message_count: int = 0
    has_pending_confirm: bool = False
    update_time: str | None = None


class ConversationCreate(BaseModel):
    title: str | None = Field(default=None, max_length=200)


class SnapshotPayload(BaseModel):
    version: int = 2
    owner: int
    conversationId: str = Field(pattern="^[0-9a-f]{32}$")
    expiresAt: int = 0
    draft: str = Field(default="", max_length=1000)
    messages: list[dict] = Field(default_factory=list)


class ConversationPatch(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    snapshot: SnapshotPayload | None = None
    has_pending_confirm: bool | None = None