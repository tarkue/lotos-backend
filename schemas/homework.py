from datetime import datetime, timezone
from typing import Optional, List
from pydantic import BaseModel, ConfigDict, Field, field_serializer, model_validator
from schemas.code_homework import CodeHomework, PublicCodeHomework, CaseResult
from models.Enums import (
    HomeworkSubmissionFormat,
    HomeworkSubmissionStatus, HomeworkReviewResult
)
from schemas.file import FileResponse
from schemas.base import ORMModel, PaginationMeta


class HomeworkH5pActivity(BaseModel):
    id: str = Field(pattern=r"^[1-9][0-9]{0,9}$")
    title: str = Field(default="", max_length=120)


class HomeworkCreateRequest(BaseModel):
    description: str = Field(..., min_length=1, max_length=5000, pattern=r"\S")
    allowed_formats: List[HomeworkSubmissionFormat] = Field(..., min_length=1)
    deadline: datetime
    code_config: CodeHomework | None = None

    @model_validator(mode="after")
    def validate_code_format(self):
        has_code = HomeworkSubmissionFormat.code in self.allowed_formats
        if has_code != bool(self.code_config) or (
            has_code and len(self.allowed_formats) != 1
        ):
            raise ValueError("Для проверки кода нужен отдельный формат и конфигурация.")
        return self


class CodeLessonCreate(HomeworkCreateRequest):
    title: str = Field(min_length=1, max_length=255)
    position: int = Field(ge=1)
    code_config: CodeHomework


class H5pHomeworkCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=255, pattern=r"\S")
    position: int = Field(ge=1)
    description: str = Field(default="", max_length=5000)
    deadline: datetime
    h5p_activity: HomeworkH5pActivity


class HomeworkDescriptionUpdate(BaseModel):
    description: str = Field(max_length=5000)
    h5p_activity: HomeworkH5pActivity | None = None


class HomeworkResponse(ORMModel):
    h5p_activity: HomeworkH5pActivity | None = None
    code_config: PublicCodeHomework | None = None
    id: int
    course_id: int
    module_id: int
    material_id: int
    created_by: Optional[int] = None
    description: str
    allowed_formats: List[HomeworkSubmissionFormat]
    deadline: datetime
    created_at: datetime

    @field_serializer("deadline")
    def serialize_deadline(self, value: datetime) -> datetime:
        if self.code_config and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value


class HomeworkSubmissionResponse(ORMModel):
    id: int
    assignment_id: int
    student_id: int
    full_name: Optional[str] = None
    group_name: Optional[str] = None
    text_answer: Optional[str] = None
    code_results: list[CaseResult] | None = None
    status: HomeworkSubmissionStatus
    review_result: Optional[HomeworkReviewResult] = None
    review_comment: Optional[str] = None
    reviewed_by: Optional[int] = None
    reviewed_at: Optional[datetime] = None
    submitted_at: datetime
    updated_at: datetime
    files: List[FileResponse] = []


class PaginatedHomeworkSubmissionsResponse(PaginationMeta):
    submissions: List[HomeworkSubmissionResponse] = []


class HomeworkReviewRequest(BaseModel):
    review_result: HomeworkReviewResult
    review_comment: Optional[str] = Field(None, max_length=5000)


class HomeworkStudentItemResponse(HomeworkResponse):
    status: Optional[HomeworkSubmissionStatus] = None
    can_resubmit: bool = False
    submission: Optional[HomeworkSubmissionResponse] = None
