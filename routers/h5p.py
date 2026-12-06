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
from models.Enums import MaterialType
from schemas.course import MaterialCreateRequest
from schemas.homework import H5pHomeworkCreate, HomeworkResponse
from service.course_service import check_course_access
from service.homework_service import create_homework_assignment
from service.material_service import create_material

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


@router.post("/courses/{course_id}/modules/{module_id}/homework", status_code=201)
async def create_h5p_homework(
    course_id: int,
    module_id: int,
    data: H5pHomeworkCreate,
    user: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> HomeworkResponse:
    material = await create_material(
        course_id,
        module_id,
        MaterialCreateRequest(
            type=MaterialType.text, title=data.title, position=data.position
        ),
        user,
        db,
        commit=False,
    )
    assignment = await create_homework_assignment(
        course_id=course_id,
        module_id=module_id,
        material_id=material.id,
        description=data.description,
        allowed_formats=[],
        deadline=data.deadline,
        user=user,
        db=db,
        h5p_activity=data.h5p_activity,
    )
    return HomeworkResponse.model_validate(assignment)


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

    assignment = await db.scalar(
        select(HomeworkAssignment).where(
            HomeworkAssignment.id == homework_id,
            HomeworkAssignment.course_id == course_id,
        )
    )
    if assignment is None:
        raise HTTPException(404, "H5P exercise not found in this homework")
    activity = assignment.h5p_activity
    matches = (
        activity.get("id") == data.content_id
        if activity
        else contains_activity(assignment.description, data.content_id)
    )
    if not matches:
        raise HTTPException(404, "H5P exercise not found in this homework")
    return session_ticket(response, user, course_id, "play", data.content_id)
