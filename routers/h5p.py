import json
import re
from datetime import UTC, datetime, timedelta
from typing import Annotated

import jwt
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, StringConstraints
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import settings
from core.database import get_db
from core.dependencies import get_current_teacher, get_current_user
from helpers.students.access_helper import require_course_enrollment
from models import HomeworkAssignment, User
from service.course_service import check_course_access

router = APIRouter(prefix="/h5p", tags=["H5P"])
ContentId = Annotated[str, StringConstraints(pattern=r"^[1-9][0-9]{0,9}$")]
H5P_BLOCK = re.compile(
    r"^ {0,3}```h5p[ \t]*\r?\n(\{[^\r\n]*\})[ \t]*\r?\n {0,3}```[ \t]*\r?$",
    re.MULTILINE,
)


class EditorSession(BaseModel):
    content_id: ContentId | None = None


class PlayerSession(BaseModel):
    content_id: ContentId


class SessionTicket(BaseModel):
    ticket: str


def contains_activity(description: str, content_id: str) -> bool:
    for block in H5P_BLOCK.finditer(description):
        try:
            activity = json.loads(block[1])
        except json.JSONDecodeError:
            continue
        if (
            isinstance(activity, dict)
            and activity.get("type") == "lumi"
            and activity.get("id") == content_id
        ):
            return True
    return False


def session_ticket(
    response: Response, user: User, course_id: int, scope: str, content_id: str | None
) -> SessionTicket:
    if len(settings.H5P_LUMI_SECRET) < 32:
        raise HTTPException(503, "Lumi H5P is not configured")
    response.headers["Cache-Control"] = "no-store"
    return SessionTicket(
        ticket=jwt.encode(
            {
                "iss": "lotos",
                "aud": "lotos-h5p",
                "sub": str(user.id),
                "course": course_id,
                "scope": scope,
                "content": content_id,
                "exp": datetime.now(UTC) + timedelta(minutes=2),
            },
            settings.H5P_LUMI_SECRET,
            algorithm="HS256",
        )
    )


@router.post("/courses/{course_id}/editor-session")
async def editor_session(
    course_id: int,
    data: EditorSession,
    response: Response,
    user: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> SessionTicket:
    await check_course_access(course_id, user, db, allow_admin=True)
    return session_ticket(response, user, course_id, "edit", data.content_id)


@router.post("/courses/{course_id}/homework/{homework_id}/player-session")
async def player_session(
    course_id: int,
    homework_id: int,
    data: PlayerSession,
    response: Response,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> SessionTicket:
    try:
        await check_course_access(course_id, user, db, allow_admin=True)
    except HTTPException as error:
        if error.status_code != 403:
            raise
        await require_course_enrollment(course_id, user, db)

    description = await db.scalar(
        select(HomeworkAssignment.description).where(
            HomeworkAssignment.id == homework_id,
            HomeworkAssignment.course_id == course_id,
        )
    )
    if not description or not contains_activity(description, data.content_id):
        raise HTTPException(404, "H5P exercise not found in this homework")
    return session_ticket(response, user, course_id, "play", data.content_id)
