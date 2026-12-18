from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from contextlib import asynccontextmanager
from slowapi import _rate_limit_exceeded_handler
from slowapi.middleware import SlowAPIMiddleware
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
import logging
import os
import time
from pathlib import Path
from api.auth import require_admin_api_access

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

# Share route-specific limits with the default application middleware.
from services.request_limits import limiter


def read_app_version() -> str:
    """Read the release version from the repository VERSION file."""
    env_version = os.environ.get("APP_VERSION")
    if env_version:
        return env_version

    for candidate in (
        Path(__file__).resolve().parent.parent / "VERSION",
        Path(__file__).resolve().parent / "VERSION",
        Path("/app/VERSION"),
    ):
        try:
            version = candidate.read_text(encoding="utf-8").strip()
            if version:
                return version
        except OSError:
            continue
    return "0.0.0"


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    logger.info("Starting PokeVault API...")
    from services.storage_permissions import repair_storage_permissions
    repair_storage_permissions()
    from api.auth import env_user_mode
    _forced_mode = env_user_mode(warn_invalid=True)
    if _forced_mode == "single":
        logger.warning(
            "USER_MODE=single: single-user mode is forced and the login screen is disabled "
            "regardless of the stored setting. This is a local recovery hatch - unset it once "
            "you have regained access, and do not leave it set on a public install."
        )
    elif _forced_mode == "multi":
        logger.info("USER_MODE=multi: multi-user mode is forced; the in-app toggle is disabled.")
    current_version = read_app_version()
    from database import DATABASE_URL, SessionLocal, engine, init_db
    from services.auth import bootstrap_admin
    from services.pre_upgrade_backup import maybe_create_pre_upgrade_backup, record_successful_app_version
    from models import Base
    from services.sqlite_database import apply_pending_restore
    if apply_pending_restore(engine, Base.metadata, os.getenv("BACKUP_DIR", "/app/backups")):
        logger.info("Applied validated SQLite restore before startup; the previous database was backed up")
    maybe_create_pre_upgrade_backup(engine, DATABASE_URL, current_version)
    init_db()
    logger.info("Database initialized")
    from services.trade_binders import upgrade_trade_binder_stock
    upgrade_trade_binder_stock(engine)
    from services.wc_collection_repair import repair_wc_collections
    try:
        repair_wc_collections(engine)
    except Exception:
        logger.exception('WC collection repair could not complete; changes rolled back and existing data retained')
    from services.primary_set_repair import repair_primary_sets
    try:
        repair_primary_sets(engine)
    except Exception:
        logger.exception('Primary expansion repair could not complete; changes rolled back and existing data retained')

    db = SessionLocal()
    try:
        bootstrap_admin(db)
        from services.shop_sync import ensure_default_shops
        ensure_default_shops(db)
        from models import Setting
        from services.debug_logging import configure_debug_logging
        debug_setting = db.query(Setting).filter(Setting.key == "debug_mode").first()
        configure_debug_logging(debug_setting is not None and debug_setting.value == "true")
    finally:
        db.close()

    from services.scheduler import start_scheduler
    start_scheduler()
    record_successful_app_version(engine, current_version)

    yield

    # Shutdown
    from services.scheduler import stop_scheduler
    stop_scheduler()
    logger.info("Shutdown complete")


app = FastAPI(
    title="PokeVault API",
    version=read_app_version(),
    description="Complete Pokemon TCG collection management system",
    lifespan=lifespan,
    dependencies=[Depends(require_admin_api_access)],
)

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
app.add_middleware(SlowAPIMiddleware)


@app.middleware("http")
async def prevent_failed_public_response_caching(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith(("/api/public", "/api/checklists/lists", "/api/pokedex", "/api/shops")) and response.status_code >= 400:
        response.headers["Cache-Control"] = "no-store"
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=os.environ.get("CORS_ORIGINS", "").split(",") if os.environ.get("CORS_ORIGINS") else ["*"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)



@app.middleware("http")
async def debug_request_logging(request: Request, call_next):
    from services.debug_logging import is_debug_logging_enabled

    if not is_debug_logging_enabled():
        return await call_next(request)

    started = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        logger.exception("Request failed: %s %s", request.method, getattr(request.scope.get('route'), 'path', '/api/unmatched'))
        raise

    duration_ms = (time.perf_counter() - started) * 1000
    logger.debug(
        "Feature request: %s %s -> %s %.1fms",
        request.method,
        getattr(request.scope.get('route'), 'path', '/api/unmatched'),
        response.status_code,
        duration_ms,
    )
    return response

# Include routers
from api import auth, cards, collection, sets, wishlist, binders, decks, dashboard, analytics, sync, products, trades, export, backup, settings, images, pokedex, profile, scan_jobs, guest, checklists
from api.recognize import router as recognize_router
from api.variant_artwork import router as variant_artwork_router
from api.pricecharting import router as pricecharting_router
from api.graded_collections import router as graded_collections_router
from api.shopping_cart import router as shopping_cart_router
from api.prices import router as prices_router
from api.catalogue_transfer import router as catalogue_transfer_router
from api.saved_views import router as saved_views_router
from api.binder_planner import router as binder_planner_router
from api.shops import router as shops_router
from api.proxies import router as proxies_router

app.include_router(auth.router, prefix="/api/auth", tags=["auth"])

# Strict rate limit on login and first-run setup: 5 attempts per minute per IP.
@app.middleware("http")
async def login_rate_limit(request: Request, call_next):
    if request.url.path in {"/api/auth/login", "/api/auth/setup"} and request.method == "POST":
        client_ip = get_remote_address(request)
        # Use in-memory counter
        import time
        now = time.time()
        if not hasattr(app.state, "_login_attempts"):
            app.state._login_attempts = {}
        attempts = app.state._login_attempts
        # Clean old entries
        attempts = {k: v for k, v in attempts.items() if now - v[-1] < 60}
        app.state._login_attempts = attempts
        # Check this IP
        ip_attempts = attempts.get(client_ip, [])
        ip_attempts = [t for t in ip_attempts if now - t < 60]
        if len(ip_attempts) >= 5:
            from fastapi.responses import JSONResponse
            return JSONResponse(
                status_code=429,
                content={"detail": "Too many authentication attempts. Try again in 1 minute."},
            )
        ip_attempts.append(now)
        attempts[client_ip] = ip_attempts
    return await call_next(request)
app.include_router(cards.router, prefix="/api/cards", tags=["cards"])
app.include_router(recognize_router, prefix="/api/cards", tags=["recognize"])
app.include_router(scan_jobs.router, prefix="/api/cards", tags=["scan-jobs"])
app.include_router(collection.router, prefix="/api/collection", tags=["collection"])
app.include_router(sets.router, prefix="/api/sets", tags=["sets"])
app.include_router(wishlist.router, prefix="/api/wishlist", tags=["wishlist"])
app.include_router(dashboard.router, prefix="/api/dashboard", tags=["dashboard"])
app.include_router(analytics.router, prefix="/api/analytics", tags=["analytics"])
app.include_router(sync.router, prefix="/api/sync", tags=["sync"])
app.include_router(products.router, prefix="/api/products", tags=["products"])
app.include_router(trades.router, prefix="/api/trades", tags=["trades"])
app.include_router(export.router, prefix="/api/export", tags=["export"])
app.include_router(backup.router, prefix="/api/backup", tags=["backup"])
app.include_router(catalogue_transfer_router, prefix="/api/catalogue-transfer", tags=["catalogue-transfer"])
app.include_router(settings.router, prefix="/api/settings", tags=["settings"])
app.include_router(images.router, prefix="/api/images", tags=["images"])
app.include_router(checklists.router, prefix="/api/checklists", tags=["checklists"])
app.include_router(pokedex.router, prefix="/api/pokedex", tags=["pokedex"])
app.include_router(variant_artwork_router, prefix="/api/variant-artwork", tags=["variant-artwork"])
app.include_router(pricecharting_router, prefix="/api/pricecharting", tags=["pricecharting"])
app.include_router(graded_collections_router, prefix="/api/graded", tags=["graded"])
app.include_router(shopping_cart_router, prefix="/api/cart", tags=["cart"])
app.include_router(saved_views_router, prefix="/api/saved-views", tags=["saved-views"])
app.include_router(binder_planner_router, prefix="/api/binder-planner", tags=["binder-planner"])
app.include_router(shops_router, prefix="/api/shops", tags=["shops"])
app.include_router(proxies_router, prefix="/api/proxies", tags=["proxies"])
app.include_router(prices_router, prefix="/api/prices", tags=["prices"])
app.include_router(profile.router, prefix="/api/profile", tags=["profile"])


@app.get("/api/health")
def health_check():
    return {"status": "ok", "service": "pokemon-tcg-collection"}
