import logging
import os
import re
import secrets

from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute

from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from jose import JWTError
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from database import get_db, get_setting, save_setting
from models import User
from services.auth import (
    AdminSetupClosed, AdminUsernameTaken, admin_setup_required, create_initial_admin,
    create_access_token, decode_token, hash_password, verify_password,
)

class PrivateValidationRoute(APIRoute):
    """Authentication validation errors must never echo submitted credentials."""
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request):
            try:
                return await handler(request)
            except RequestValidationError as error:
                detail = [{key: item[key] for key in ("loc", "msg", "type") if key in item} for item in error.errors()]
                raise HTTPException(status_code=422, detail=detail) from None
        return handle


router = APIRouter(route_class=PrivateValidationRoute)
logger = logging.getLogger(__name__)

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login", auto_error=False)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: dict


class InitialAdminRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    username: str = Field(min_length=2, max_length=32)
    password: SecretStr = Field(min_length=12, max_length=72)
    confirm_password: SecretStr = Field(min_length=12, max_length=72)

    @field_validator("username")
    @classmethod
    def valid_username(cls, value):
        value = value.strip()
        if len(value) < 2 or any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError("Username must contain 2–32 visible characters")
        return value

    @field_validator("password", "confirm_password")
    @classmethod
    def valid_password(cls, value):
        raw = value.get_secret_value()
        if not raw.strip() or len(raw.encode("utf-8")) > 72:
            raise ValueError("Password is too long or blank; use at most 72 UTF-8 bytes")
        return value

    @model_validator(mode="after")
    def passwords_match(self):
        if not secrets.compare_digest(self.password.get_secret_value().encode("utf-8"), self.confirm_password.get_secret_value().encode("utf-8")):
            raise ValueError("Passwords do not match")
        return self


class CreateUserRequest(BaseModel):
    username: str
    password: str
    role: str = "trainer"
    avatar_id: int | None = None
    must_change_password: bool = False


class UpdateUserRequest(BaseModel):
    username: str | None = None
    password: str | None = None
    role: str | None = None
    is_active: bool | None = None
    avatar_id: int | None = None


class ForceChangePasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    new_password: SecretStr = Field(min_length=12, max_length=72)
    confirm_password: SecretStr = Field(min_length=12, max_length=72)

    @field_validator("new_password", "confirm_password")
    @classmethod
    def valid_new_password(cls, value):
        raw = value.get_secret_value()
        if not raw.strip() or len(raw.encode("utf-8")) > 72:
            raise ValueError("Password must not be blank or exceed 72 UTF-8 bytes")
        return value

    @model_validator(mode="after")
    def matching_passwords(self):
        if not secrets.compare_digest(self.new_password.get_secret_value().encode(), self.confirm_password.get_secret_value().encode()):
            raise ValueError("Passwords do not match")
        return self


class ChangePasswordRequest(ForceChangePasswordRequest):
    current_password: SecretStr


def validate_avatar_id(avatar_id: int | None):
    if avatar_id is not None and (avatar_id < 1 or avatar_id > 151):
        raise HTTPException(status_code=400, detail="avatar_id must be 1-151")


def field_was_set(model: BaseModel, field_name: str) -> bool:
    if hasattr(model, "model_fields_set"):
        return field_name in model.model_fields_set
    return field_name in model.__fields_set__


def active_admin_count(db: Session) -> int:
    return db.query(User).filter(User.role == "admin", User.is_active == True).count()


def ensure_keeps_active_admin(db: Session, user: User, data: UpdateUserRequest):
    next_role = data.role if data.role is not None else user.role
    next_is_active = data.is_active if data.is_active is not None else user.is_active
    removes_active_admin = user.role == "admin" and user.is_active and (
        next_role != "admin" or not next_is_active
    )
    if removes_active_admin and active_admin_count(db) <= 1:
        raise HTTPException(status_code=400, detail="At least one active admin account is required")


def _sync_public_handle_for_username(db: Session, user: User, username: str) -> None:
    from services import public_profile as pp

    if not user.is_profile_public:
        user.public_handle = None
        return
    try:
        pp.assign_public_handle(db, user, trainer_name=username)
    except pp.HandleConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    except pp.HandleError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None


def env_user_mode(*, warn_invalid: bool = False) -> str | None:
    if warn_invalid and os.getenv("USER_MODE"):
        logger.warning("USER_MODE is ignored: administrator login is always required.")
    return None


def mode_is_env_locked() -> bool:
    return True


def multi_user_enabled(db: Session) -> bool:
    return True


def get_admin(db: Session) -> User:
    admin = db.query(User).filter(User.role == "admin", User.is_active == True).order_by(User.id).first()
    if not admin:
        raise HTTPException(status_code=503, detail="Administrator account is unavailable")
    return admin


def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> User:
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        payload = decode_token(token)
        user_id = payload.get("sub")
        if user_id is None or payload.get("role") != "admin":
            raise HTTPException(status_code=401, detail="Invalid token")
        user_id = int(user_id)
    except (JWTError, TypeError, ValueError):
        raise HTTPException(status_code=401, detail="Invalid token")
    admin = get_admin(db)
    if admin.id != user_id:
        raise HTTPException(status_code=401, detail="Administrator authentication required")
    return admin


def get_optional_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    if not token:
        return None
    try:
        return get_current_user(token=token, db=db)
    except HTTPException:
        return None


def require_admin_api_access(
    request: Request,
    token: str = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
):
    path = request.url.path
    if request.method == "POST" and path in {"/api/auth/login", "/api/auth/setup"}:
        return
    if request.method == "POST" and path in {"/api/cart/quote", "/api/cart/shares", "/api/cart/resolve-selection"}:
        return
    if request.method == 'POST' and path in {'/api/saved-views/resolve', '/api/saved-views/summary', '/api/saved-views/shares', '/api/saved-views/cart-snapshot', '/api/saved-views/cart-items', '/api/proxies/resolve-decklist', '/api/recognize/public'}:
        return
    if request.method == 'PUT' and re.fullmatch(r'/api/cart/shares/[A-Za-z0-9_-]{32}', path):
        return  # The secret link grants access only to an explicitly editable cart.
    if request.method in {"GET", "HEAD"}:
        if path in {'/api/saved-views', '/api/saved-views/rarities'}:
            return  # The read route exposes only published views and sources.
        if re.fullmatch(r'/api/saved-views/shares/[A-Za-z0-9_-]{32}', path):
            return
        if re.fullmatch(r'/api/graded/lists/[0-9]+/cards/[0-9]+/photos/(?:front|back)', path):
            return  # The endpoint independently checks graded-list publication.
        if path in {"/api/health", "/api/auth/mode", "/api/checklists/summary", "/api/settings/public-pricing", "/api/settings/public-scanner", "/api/settings/public-contacts", "/api/settings/exchange-rate", "/api/pricecharting/history", "/api/prices/history"}:
            return
        if path in {"/api/cart/catalogue", "/api/proxies/search"} or re.fullmatch(r"/api/cart/(?:cards/[^/]+|shares/[A-Za-z0-9_-]{32})", path):
            return
        if re.fullmatch(r"/api/checklists/collections(?:/[^/]+(?:/value)?)?", path):
            return
        if re.fullmatch(r"/api/checklists/lists(?:/[0-9]+(?:/image)?)?", path):
            return
        if re.fullmatch(r"/api/images/(?:card/[^/]+/(?:small|large)|set/[^/]+/(?:logo|symbol))", path):
            return
        # Built-in Pokémon artwork is public, like catalogue card images.
        # Normal <img> requests and proxy PDFs do not carry the API bearer header.
        if re.fullmatch(r"/api/pokedex/images/(?:sprites|artwork)/[^/]+\.png", path):
            return
        # Each read route independently checks publication and enabled language.
        if path in {'/api/pokedex', '/api/pokedex/visibility'} or re.fullmatch(r'/api/pokedex/[1-9]\d{0,3}(?::[a-z]+(?:-[xyz])?)?(?:/cards)?', path):
            return
        if path in {'/api/binder-planner/sizes', '/api/binder-planner/by-source'} or re.fullmatch(r'/api/binder-planner/artworks/[A-Za-z0-9_-]+/image', path):
            return
        if path in {'/api/shops', '/api/shops/offers'} or re.fullmatch(r'/api/shops/[0-9]+(?:/offers)?', path):
            return
    return get_current_user(token=token, db=db)


@router.post("/login", response_model=TokenResponse)
def login(request: Request, form_data: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    user = get_admin(db)
    if user.username != form_data.username or not verify_password(form_data.password, user.hashed_password):
        raise HTTPException(status_code=401, detail="Incorrect username or password")
    token = create_access_token({"sub": str(user.id), "role": user.role})
    return TokenResponse(
        access_token=token,
        user={
            "id": user.id,
            "username": user.username,
            "role": user.role,
            "avatar_id": user.avatar_id,
            "must_change_password": user.must_change_password,
        },
    )


@router.get("/me")
def get_me(current_user: User = Depends(get_current_user)):
    return {
        "id": current_user.id,
        "username": current_user.username,
        "role": current_user.role,
        "avatar_id": current_user.avatar_id,
        "must_change_password": current_user.must_change_password,
    }


@router.get("/mode")
def get_auth_mode(db: Session = Depends(get_db), response: Response = None):
    if response is not None:
        response.headers["Cache-Control"] = "no-store"
    required = admin_setup_required(db)
    result = {"multi_user": True, "locked": True, "single_admin": True, "guest_collection": True, "setup_required": required}
    if required:
        result["setup_username"] = os.getenv("ADMIN_USERNAME") or "admin"
    return result


def _queue_initial_catalogue(bind):
    from sqlalchemy.orm import sessionmaker
    from models import Card
    from services.sync_jobs import enqueue
    try:
        with sessionmaker(bind=bind)() as db:
            if db.query(Card.id).first() is None:
                enqueue(db, "catalogue", automatic=True)
    except Exception:
        logger.exception("Could not queue the initial catalogue import after administrator setup")


@router.post("/setup", response_model=TokenResponse, status_code=201)
def setup_administrator(data: InitialAdminRequest, background_tasks: BackgroundTasks, response: Response, db: Session = Depends(get_db)):
    try:
        admin = create_initial_admin(db, data.username, data.password.get_secret_value())
    except (AdminSetupClosed, AdminUsernameTaken) as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    response.headers["Cache-Control"] = "no-store"
    background_tasks.add_task(_queue_initial_catalogue, db.get_bind())
    return TokenResponse(access_token=create_access_token({"sub": str(admin.id), "role": "admin"}), user={
        "id": admin.id, "username": admin.username, "role": "admin", "avatar_id": admin.avatar_id, "must_change_password": False,
    })


def set_auth_mode(
    enabled: bool = Body(..., embed=True),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin only")
    if mode_is_env_locked():
        raise HTTPException(
            status_code=409,
            detail="User mode is pinned by the USER_MODE environment variable and cannot be changed here",
        )
    save_setting("multi_user_mode", str(enabled).lower())
    return {"multi_user": enabled}


def list_users(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    users = db.query(User).order_by(User.id.asc()).all()
    return [
        {
            "id": u.id,
            "username": u.username,
            "role": u.role,
            "is_active": u.is_active,
            "avatar_id": u.avatar_id,
            "created_at": str(u.created_at),
        }
        for u in users
    ]


def create_user(
    data: CreateUserRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    validate_avatar_id(data.avatar_id)
    existing = db.query(User).filter(User.username == data.username).first()
    if existing:
        raise HTTPException(status_code=400, detail="Username already exists")
    user = User(
        username=data.username,
        hashed_password=hash_password(data.password),
        role=data.role,
        is_active=True,
        avatar_id=data.avatar_id,
        must_change_password=data.must_change_password,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return {"id": user.id, "username": user.username, "role": user.role, "is_active": user.is_active, "avatar_id": user.avatar_id}


def update_user(
    user_id: int,
    data: UpdateUserRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    if field_was_set(data, "avatar_id"):
        validate_avatar_id(data.avatar_id)
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    ensure_keeps_active_admin(db, user, data)
    if data.username is not None:
        _sync_public_handle_for_username(db, user, data.username)
        user.username = data.username
    if data.password is not None:
        user.hashed_password = hash_password(data.password)
    if data.role is not None:
        user.role = data.role
    if data.is_active is not None:
        user.is_active = data.is_active
    if field_was_set(data, "avatar_id"):
        user.avatar_id = data.avatar_id
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Trainer name or public URL is already taken") from None
    return {"id": user.id, "username": user.username, "role": user.role, "is_active": user.is_active, "avatar_id": user.avatar_id}


def delete_user(
    user_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot delete yourself")
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    # Delete all user-owned data first (foreign key constraints)
    from models import (
        Binder,
        BinderCard,
        Card,
        CollectionCardPhoto,
        CollectionItem,
        CustomCardMatch,
        ImageCache,
        PortfolioSnapshot,
        PriceHistory,
        ProductCard,
        ProductLedgerEntry,
        ProductPurchase,
        Trade,
        TradeItem,
        UserSetting,
        WishlistItem,
    )
    owned_custom_card_ids = [
        card_id for (card_id,) in db.query(Card.id).filter(
            Card.is_custom == True,
            Card.custom_owner_id == user_id,
        ).all()
    ]
    db.query(BinderCard).filter(
        BinderCard.binder_id.in_(db.query(Binder.id).filter(Binder.user_id == user_id))
    ).delete(synchronize_session=False)
    db.query(Binder).filter(Binder.user_id == user_id).delete()
    db.query(ProductLedgerEntry).filter(ProductLedgerEntry.user_id == user_id).delete()
    db.query(ProductCard).filter(ProductCard.user_id == user_id).delete()
    db.query(CollectionCardPhoto).filter(CollectionCardPhoto.user_id == user_id).delete()
    db.query(CollectionItem).filter(CollectionItem.user_id == user_id).delete()
    db.query(WishlistItem).filter(WishlistItem.user_id == user_id).delete()
    db.query(ProductPurchase).filter(ProductPurchase.user_id == user_id).delete()
    db.query(TradeItem).filter(TradeItem.user_id == user_id).delete(
        synchronize_session=False
    )
    db.query(Trade).filter(Trade.user_id == user_id).delete(
        synchronize_session=False
    )
    db.query(PortfolioSnapshot).filter(PortfolioSnapshot.user_id == user_id).delete()
    db.query(UserSetting).filter(UserSetting.user_id == user_id).delete()
    if owned_custom_card_ids:
        db.query(CustomCardMatch).filter(
            CustomCardMatch.custom_card_id.in_(owned_custom_card_ids)
        ).delete(synchronize_session=False)
        db.query(PriceHistory).filter(
            PriceHistory.card_id.in_(owned_custom_card_ids)
        ).delete(synchronize_session=False)
        db.query(TradeItem).filter(
            TradeItem.card_id.in_(owned_custom_card_ids)
        ).update({"card_id": None}, synchronize_session=False)
        for card_id in owned_custom_card_ids:
            db.query(ImageCache).filter(
                ImageCache.image_key.like(f"card:{card_id}:%")
            ).delete(synchronize_session=False)
        db.query(Card).filter(Card.id.in_(owned_custom_card_ids)).delete(
            synchronize_session=False
        )
    traces_revoked = False
    try:
        from services.scan_trace import revoke_user_traces

        revoke_user_traces(user_id)
        traces_revoked = True
    except OSError as exc:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="User scanner diagnostics could not be deleted.",
        ) from exc
    db.delete(user)
    try:
        db.commit()
    except Exception:
        db.rollback()
        if traces_revoked:
            try:
                from services.scan_trace import clear_user_trace_revocation

                clear_user_trace_revocation(user_id)
            except OSError:
                logger.exception(
                    "Failed to clear scanner diagnostics revocation after user deletion rollback"
                )
        raise
    return {"message": "User deleted"}


@router.put("/me/password")
def change_password(
    data: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not verify_password(data.current_password.get_secret_value(), current_user.hashed_password):
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    current_user.hashed_password = hash_password(data.new_password.get_secret_value())
    current_user.must_change_password = False
    db.commit()
    return {"message": "Password changed"}


@router.put("/me/force-password")
def force_change_password(
    data: ForceChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not current_user.must_change_password:
        raise HTTPException(status_code=400, detail="Password change is not required")
    current_user.hashed_password = hash_password(data.new_password.get_secret_value())
    current_user.must_change_password = False
    db.commit()
    return {"message": "Password changed"}


@router.put("/me/avatar")
def change_avatar(data: dict, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    avatar_id = data.get("avatar_id")
    validate_avatar_id(avatar_id)
    current_user.avatar_id = avatar_id
    db.commit()
    return {"id": current_user.id, "username": current_user.username, "role": current_user.role, "avatar_id": current_user.avatar_id}


@router.put("/me/username")
def change_username(data: dict, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    new_username = (data.get("username") or "").strip()
    if not new_username or len(new_username) < 2:
        raise HTTPException(status_code=400, detail="Username must be at least 2 characters")
    if len(new_username) > 32:
        raise HTTPException(status_code=400, detail="Username must be at most 32 characters")
    existing = db.query(User).filter(User.username == new_username, User.id != current_user.id).first()
    if existing:
        raise HTTPException(status_code=409, detail="Username already taken")
    _sync_public_handle_for_username(db, current_user, new_username)
    current_user.username = new_username
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Trainer name or public URL is already taken") from None
    return {"id": current_user.id, "username": current_user.username, "role": current_user.role, "avatar_id": current_user.avatar_id}
