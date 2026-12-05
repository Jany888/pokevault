"""Readable data directories and image caches without exposing private files."""
import logging
import os
from pathlib import Path
import stat

logger = logging.getLogger(__name__)
_POSIX = os.name == "posix"


def _set_mode(path, mode):
    current = path.lstat()
    if not stat.S_ISLNK(current.st_mode) and stat.S_IMODE(current.st_mode) != mode:
        path.chmod(mode)
        return 1
    return 0


def ensure_directory(path):
    """Use 755 for this directory and any newly created parents, even with umask 077."""
    path = Path(path)
    missing = []
    parent = path
    while not parent.exists():
        missing.append(parent)
        parent = parent.parent
    path.mkdir(parents=True, exist_ok=True, mode=0o755)
    if _POSIX:
        for directory in dict.fromkeys([*reversed(missing), path]):
            _set_mode(directory, 0o755)
    return path


def readable_image_file(path):
    if _POSIX:
        _set_mode(Path(path), 0o644)


def repair_tree(root, *, readable_images=False):
    """Repair existing storage only; never follow symlinks or change ownership."""
    root = Path(root)
    if not _POSIX or root.is_symlink() or not root.is_dir():
        return 0
    changed = 0
    def repair(path, mode):
        nonlocal changed
        try:
            changed += _set_mode(path, mode)
        except OSError as error:
            logger.warning("Cannot repair storage permissions for %s: %s", path, error)
    repair(root, 0o755)
    for directory, folders, files in os.walk(root, followlinks=False, onerror=lambda error: logger.warning("Cannot inspect storage permissions: %s", error)):
        directory = Path(directory)
        folders[:] = [name for name in folders if not (directory / name).is_symlink()]
        for name in folders:
            repair(directory / name, 0o755)
        if readable_images:
            for name in files:
                path = directory / name
                if path.is_file() and not path.is_symlink():
                    repair(path, 0o644)
    return changed


def repair_storage_permissions():
    data = Path(os.getenv("DATA_DIR", "/app/data"))
    image_roots = [Path(os.getenv("CARD_IMAGE_CACHE_DIR", str(data / "card-images"))),
                   Path(os.getenv("POKEDEX_IMAGE_CACHE_DIR", str(data / "pokedex-images")))]
    roots = [data, Path("/app/db"), Path(os.getenv("BACKUP_DIR", "/app/backups")),
             Path(os.getenv("DEBUG_LOG_PATH", "/app/data/logs/pokevault-debug.log")).parent,
             Path(os.getenv("SCAN_UPLOAD_DIR", "") or str(data / "scan-uploads")),
             Path(os.getenv("SCAN_TRACE_STORAGE_DIR", "") or str(data / "scan-traces")),
             Path(os.getenv("FETCH_LOG_PATH", str(data / "fetch-logs" / "failures.jsonl"))).parent]
    if os.getenv("SCAN_TRACE_DIR", "").strip():
        roots.append(Path(os.environ["SCAN_TRACE_DIR"]))
    roots = sorted(set(roots), key=lambda path: len(path.parts))
    visited = []
    changed = 0
    for root in roots:
        if not any(root.is_relative_to(parent) for parent in visited):
            changed += repair_tree(root)
            visited.append(root)
    for root in image_roots:
        changed += repair_tree(root, readable_images=True)
    logger.info("Storage permissions checked: directories 755, image files 644; %s paths repaired", changed)
    return changed


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    repair_storage_permissions()
