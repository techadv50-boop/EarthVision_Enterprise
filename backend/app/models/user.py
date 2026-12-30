"""User, Role, and Permission models with RBAC."""

import json
from datetime import datetime, timezone
from typing import List, Optional

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String, Table, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.base import Base

SATPASS_FEATURES = ("track", "predict", "watch", "history", "imagery")

user_roles = Table(
    "user_roles",
    Base.metadata,
    Column("user_id", Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    Column("role_id", Integer, ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True),
)

role_permissions = Table(
    "role_permissions",
    Base.metadata,
    Column("role_id", Integer, ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True),
    Column(
        "permission_id",
        Integer,
        ForeignKey("permissions.id", ondelete="CASCADE"),
        primary_key=True,
    ),
)


class Permission(Base):
    __tablename__ = "permissions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    description: Mapped[Optional[str]] = mapped_column(String(255))
    resource: Mapped[str] = mapped_column(String(50), nullable=False)
    action: Mapped[str] = mapped_column(String(50), nullable=False)

    roles: Mapped[List["Role"]] = relationship(
        secondary=role_permissions, back_populates="permissions"
    )


class Role(Base):
    __tablename__ = "roles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    description: Mapped[Optional[str]] = mapped_column(String(255))

    users: Mapped[List["User"]] = relationship(secondary=user_roles, back_populates="roles")
    permissions: Mapped[List[Permission]] = relationship(
        secondary=role_permissions, back_populates="roles"
    )


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    username: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name: Mapped[Optional[str]] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_superuser: Mapped[bool] = mapped_column(Boolean, default=False)
    organization: Mapped[Optional[str]] = mapped_column(String(255))
    access_status: Mapped[str] = mapped_column(String(32), default="approved")
    blocked_features: Mapped[Optional[str]] = mapped_column(Text, default="[]")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
    )

    roles: Mapped[List[Role]] = relationship(secondary=user_roles, back_populates="users")
    projects: Mapped[List["Project"]] = relationship(back_populates="owner")  # noqa: F821
    bookmarks: Mapped[List["Bookmark"]] = relationship(back_populates="user")  # noqa: F821
    aois: Mapped[List["AreaOfInterest"]] = relationship(back_populates="user")  # noqa: F821
    subscription: Mapped[Optional["Subscription"]] = relationship(back_populates="user")  # noqa: F821
    api_keys: Mapped[List["APIKey"]] = relationship(back_populates="user")  # noqa: F821
    copernicus_token: Mapped[Optional["CopernicusToken"]] = relationship(  # noqa: F821
        back_populates="user", uselist=False
    )
    analysis_jobs: Mapped[List["AnalysisJob"]] = relationship(back_populates="user")  # noqa: F821

    def has_permission(self, resource: str, action: str) -> bool:
        if self.is_superuser:
            return True
        for role in self.roles:
            for perm in role.permissions:
                if perm.resource == resource and perm.action == action:
                    return True
        return False

    def has_role(self, role_name: str) -> bool:
        return any(role.name == role_name for role in self.roles)

    def is_citation_admin(self) -> bool:
        return bool(self.is_superuser or self.has_role("admin"))

    def portal_status(self) -> str:
        status = (self.access_status or "approved").strip().lower()
        if status not in ("pending", "approved", "restricted"):
            return "approved" if self.is_active else "restricted"
        return status

    def can_access_portal(self) -> bool:
        return bool(self.is_active) and self.portal_status() == "approved"

    def blocked_feature_list(self) -> list[str]:
        """SatPass tabs this account may open, but whose estimation is turned off."""
        if self.is_citation_admin():
            return []
        raw = self.blocked_features or "[]"
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError):
            return []
        if not isinstance(parsed, list):
            return []
        seen: list[str] = []
        for item in parsed:
            name = str(item).strip().lower()
            if name in SATPASS_FEATURES and name not in seen:
                seen.append(name)
        return seen

    def set_blocked_features(self, names: list[str] | None) -> None:
        cleaned: list[str] = []
        for item in names or []:
            name = str(item).strip().lower()
            if name in SATPASS_FEATURES and name not in cleaned:
                cleaned.append(name)
        self.blocked_features = json.dumps(cleaned)
