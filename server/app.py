"""Words API: 自研用户管理 + 学习进度同步（仅管理员建号，强制鉴权）。"""
import datetime
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
from contextlib import contextmanager
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

DATA_DIR = os.environ.get("WORDS_DATA_DIR", "/data")
STATIC_DIR = os.environ.get("WORDS_STATIC_DIR", "/app")
DB_PATH = os.path.join(DATA_DIR, "words.db")
COOKIE_NAME = "words_session"
SESSION_TTL_SECONDS = 30 * 86400
LOCK_SECONDS = 15 * 60
MAX_FAILED_ATTEMPTS = 5
MAX_PUSH_ITEMS = 2000
MAX_PAYLOAD_CHARS = 200000

app = FastAPI(title="Words API", docs_url=None, redoc_url=None, openapi_url=None)


def now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def iso_offset(seconds: int) -> str:
    return (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=seconds)).isoformat(
        timespec="seconds"
    )


@contextmanager
def db():
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=5000")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return "scrypt$" + salt.hex() + "$" + dk.hex()


def verify_password(password: str, stored: str) -> bool:
    try:
        alg, salt_hex, hash_hex = stored.split("$")
        if alg != "scrypt":
            return False
        dk = hashlib.scrypt(
            password.encode("utf-8"), salt=bytes.fromhex(salt_hex), n=16384, r=8, p=1, dklen=32
        )
        return hmac.compare_digest(dk, bytes.fromhex(hash_hex))
    except Exception:
        return False


def client_ip(request: Request) -> str:
    return (
        request.headers.get("cf-connecting-ip")
        or request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        or (request.client.host if request.client else "")
    )


def audit(c: sqlite3.Connection, actor_id: int, action: str, target: str = "", detail: str = "") -> None:
    c.execute(
        "INSERT INTO audit_log (actor_id, action, target, detail, created_at) VALUES (?,?,?,?,?)",
        (actor_id, action, target, detail, now_iso()),
    )


def init_db() -> None:
    with db() as c:
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                display_name TEXT NOT NULL DEFAULT '',
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
                created_at TEXT NOT NULL,
                last_login_at TEXT
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
            CREATE TABLE IF NOT EXISTS user_items (
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                store TEXT NOT NULL,
                item_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (user_id, store, item_id)
            );
            CREATE INDEX IF NOT EXISTS idx_items_sync ON user_items(user_id, updated_at);
            CREATE INDEX IF NOT EXISTS idx_items_store ON user_items(user_id, store);
            CREATE TABLE IF NOT EXISTS login_attempts (
                key TEXT PRIMARY KEY,
                fails INTEGER NOT NULL DEFAULT 0,
                locked_until TEXT
            );
            CREATE TABLE IF NOT EXISTS audit_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                actor_id INTEGER NOT NULL,
                action TEXT NOT NULL,
                target TEXT NOT NULL DEFAULT '',
                detail TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            """
        )
        cnt = c.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        init_user = os.environ.get("INIT_ADMIN_USER", "").strip()
        init_pass = os.environ.get("INIT_ADMIN_PASSWORD", "")
        if cnt == 0 and init_user and init_pass:
            c.execute(
                "INSERT INTO users (username, display_name, password_hash, role, status, created_at) "
                "VALUES (?,?,?,?,?,?)",
                (init_user, "管理员", hash_password(init_pass), "admin", "active", now_iso()),
            )
            audit(c, 1, "init_admin", init_user)
            print(f"[init] created admin user: {init_user}", flush=True)


init_db()


def check_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    if not origin:
        return
    host = request.headers.get("host", "")
    if origin not in (f"https://{host}", f"http://{host}"):
        raise HTTPException(status_code=403, detail="非法来源")


def current_user(request: Request) -> Dict[str, Any]:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        raise HTTPException(status_code=401, detail="未登录")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    with db() as c:
        row = c.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
            "WHERE s.token_hash = ? AND s.expires_at > ?",
            (token_hash, now_iso()),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=401, detail="登录已过期")
    if row["status"] != "active":
        raise HTTPException(status_code=403, detail="账号已禁用")
    return dict(row)


def require_admin(user: Dict[str, Any] = Depends(current_user)) -> Dict[str, Any]:
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="需要管理员权限")
    return user


def public_user(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "role": row["role"],
        "status": row["status"],
        "created_at": row["created_at"],
        "last_login_at": row["last_login_at"],
    }


def user_stats(c: sqlite3.Connection, uid: int) -> Dict[str, Any]:
    """Match the personal analysis page: unique words, chapter time in seconds, second-based timeStamp."""
    word_rows = c.execute(
        "SELECT payload FROM user_items WHERE user_id = ? AND store = 'RecordDB.wordRecords'", (uid,)
    ).fetchall()
    chapter_rows = c.execute(
        "SELECT payload FROM user_items WHERE user_id = ? AND store = 'RecordDB.chapterRecords'", (uid,)
    ).fetchall()
    words = set()
    total_wrong = 0
    last_ts = 0
    dicts: Dict[str, int] = {}
    for r in word_rows:
        try:
            p = json.loads(r["payload"])
        except Exception:
            continue
        if not isinstance(p, dict):
            continue
        word = p.get("word")
        if isinstance(word, str) and word:
            words.add(word)
        total_wrong += int(p.get("wrongCount") or 0)
        ts = p.get("timeStamp") or 0
        if isinstance(ts, (int, float)) and ts > last_ts:
            last_ts = int(ts)
        d = p.get("dict")
        if isinstance(d, str):
            dicts[d] = dicts.get(d, 0) + 1
    total_seconds = 0.0
    for r in chapter_rows:
        try:
            p = json.loads(r["payload"])
        except Exception:
            continue
        if not isinstance(p, dict):
            continue
        word_count = p.get("wordCount") or 0
        seconds = p.get("time") or 0
        if isinstance(word_count, (int, float)) and isinstance(seconds, (int, float)) and word_count > 0 and seconds > 0:
            # Same cap as collect.ts: a chapter left open counts at most 30s per word.
            total_seconds += min(seconds, word_count * 30)
        ts = p.get("timeStamp") or 0
        if isinstance(ts, (int, float)) and ts > last_ts:
            last_ts = int(ts)
    item_count = c.execute("SELECT COUNT(*) FROM user_items WHERE user_id = ?", (uid,)).fetchone()[0]
    top_dicts = sorted(dicts.items(), key=lambda kv: -kv[1])[:5]
    return {
        "word_count": len(words),
        "record_count": len(word_rows),
        "practice_seconds": round(total_seconds, 1),
        "practice_minutes": round(total_seconds / 60.0, 1),
        "wrong_count": total_wrong,
        # Records store timeStamp in seconds; the admin UI formats it as milliseconds.
        "last_practice_at": last_ts * 1000 if last_ts else None,
        "item_count": item_count,
        "top_dicts": [{"dict": k, "count": v} for k, v in top_dicts],
    }


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class ChangePasswordIn(BaseModel):
    old_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=6, max_length=256)


class CreateUserIn(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=6, max_length=256)
    display_name: str = Field(default="", max_length=64)
    role: str = Field(default="user")


class UpdateUserIn(BaseModel):
    display_name: Optional[str] = Field(default=None, max_length=64)
    role: Optional[str] = None
    status: Optional[str] = None
    password: Optional[str] = Field(default=None, min_length=6, max_length=256)


class SyncItem(BaseModel):
    store: str = Field(min_length=1, max_length=64)
    item_id: str = Field(min_length=1, max_length=256)
    payload: Dict[str, Any]
    updated_at: int = Field(ge=0)


class PushIn(BaseModel):
    items: List[SyncItem] = Field(max_length=MAX_PUSH_ITEMS)


def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        secure=True,
        samesite="lax",
        path="/",
    )


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/auth/login")
def login(body: LoginIn, request: Request, response: Response):
    key = body.username.strip().lower()
    with db() as c:
        attempt = c.execute("SELECT * FROM login_attempts WHERE key = ?", (key,)).fetchone()
        if attempt and attempt["locked_until"] and attempt["locked_until"] > now_iso():
            raise HTTPException(status_code=429, detail="尝试次数过多，请稍后再试")
        row = c.execute("SELECT * FROM users WHERE username = ?", (body.username.strip(),)).fetchone()
        if row is None or not verify_password(body.password, row["password_hash"]):
            fails = (attempt["fails"] if attempt else 0) + 1
            locked_until = iso_offset(LOCK_SECONDS) if fails >= MAX_FAILED_ATTEMPTS else None
            c.execute(
                "INSERT INTO login_attempts (key, fails, locked_until) VALUES (?,?,?) "
                "ON CONFLICT(key) DO UPDATE SET fails=excluded.fails, locked_until=excluded.locked_until",
                (key, fails, locked_until),
            )
            raise HTTPException(status_code=401, detail="用户名或密码错误")
        if row["status"] != "active":
            raise HTTPException(status_code=403, detail="账号已禁用")
        c.execute("DELETE FROM login_attempts WHERE key = ?", (key,))
        token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        c.execute(
            "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)",
            (token_hash, row["id"], now_iso(), iso_offset(SESSION_TTL_SECONDS)),
        )
        c.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now_iso(), row["id"]))
        audit(c, row["id"], "login", client_ip(request))
    set_session_cookie(response, token)
    return public_user(dict(row))


@app.post("/api/auth/logout")
def logout(request: Request, response: Response, user=Depends(current_user)):
    token = request.cookies.get(COOKIE_NAME, "")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    with db() as c:
        c.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
        audit(c, user["id"], "logout")
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"ok": True}


@app.get("/api/me")
def me(user=Depends(current_user)):
    with db() as c:
        stats = user_stats(c, user["id"])
    return {**public_user(user), "stats": stats}


@app.post("/api/me/change-password")
def change_password(body: ChangePasswordIn, user=Depends(current_user), _=Depends(check_origin)):
    with db() as c:
        row = c.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        if not verify_password(body.old_password, row["password_hash"]):
            raise HTTPException(status_code=400, detail="原密码错误")
        c.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(body.new_password), user["id"])
        )
        c.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
        audit(c, user["id"], "change_password")
    return {"ok": True, "message": "密码已修改，请重新登录"}


@app.get("/api/me/pull")
def pull(since: int = 0, limit: int = 10000, user=Depends(current_user)):
    limit = max(1, min(limit, 10000))
    with db() as c:
        rows = c.execute(
            "SELECT store, item_id, payload, updated_at FROM user_items "
            "WHERE user_id = ? AND updated_at > ? ORDER BY updated_at ASC LIMIT ?",
            (user["id"], since, limit),
        ).fetchall()
    items = [
        {
            "store": r["store"],
            "item_id": r["item_id"],
            "payload": json.loads(r["payload"]),
            "updated_at": r["updated_at"],
        }
        for r in rows
    ]
    return {"items": items, "count": len(items), "server_time": int(datetime.datetime.now().timestamp() * 1000)}


@app.post("/api/me/push")
def push(body: PushIn, user=Depends(current_user), _=Depends(check_origin)):
    accepted = 0
    conflicts = 0
    with db() as c:
        for item in body.items:
            payload_str = json.dumps(item.payload, ensure_ascii=False, separators=(",", ":"))
            if len(payload_str) > MAX_PAYLOAD_CHARS:
                raise HTTPException(status_code=413, detail="单条记录过大")
            old = c.execute(
                "SELECT updated_at FROM user_items WHERE user_id = ? AND store = ? AND item_id = ?",
                (user["id"], item.store, item.item_id),
            ).fetchone()
            if old is not None and old["updated_at"] > item.updated_at:
                conflicts += 1
                continue
            c.execute(
                "INSERT INTO user_items (user_id, store, item_id, payload, updated_at) VALUES (?,?,?,?,?) "
                "ON CONFLICT(user_id, store, item_id) DO UPDATE SET "
                "payload=excluded.payload, updated_at=excluded.updated_at",
                (user["id"], item.store, item.item_id, payload_str, item.updated_at),
            )
            accepted += 1
        audit(c, user["id"], "push", f"accepted={accepted},conflicts={conflicts}")
    return {"accepted": accepted, "conflicts": conflicts}


@app.get("/api/admin/overview")
def admin_overview(admin=Depends(require_admin)):
    with db() as c:
        total = c.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        active = c.execute("SELECT COUNT(*) FROM users WHERE status = 'active'").fetchone()[0]
        rows = c.execute("SELECT id FROM users").fetchall()
        stats = [user_stats(c, r["id"]) for r in rows]
    return {
        "total_users": total,
        "active_users": active,
        "total_words": sum(s["word_count"] for s in stats),
        "total_practice_minutes": round(sum(s["practice_seconds"] for s in stats) / 60.0, 1),
        "total_wrong": sum(s["wrong_count"] for s in stats),
        "total_items": sum(s["item_count"] for s in stats),
    }


@app.get("/api/admin/users")
def admin_users(admin=Depends(require_admin)):
    with db() as c:
        rows = c.execute("SELECT * FROM users ORDER BY id ASC").fetchall()
        result = [{**public_user(dict(r)), "stats": user_stats(c, r["id"])} for r in rows]
    return {"users": result, "count": len(result)}


@app.post("/api/admin/users")
def admin_create_user(body: CreateUserIn, request: Request, admin=Depends(require_admin), _=Depends(check_origin)):
    if body.role not in ("user", "admin"):
        raise HTTPException(status_code=400, detail="role 只能是 user 或 admin")
    username = body.username.strip()
    with db() as c:
        exists = c.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        if exists:
            raise HTTPException(status_code=409, detail="用户名已存在")
        c.execute(
            "INSERT INTO users (username, display_name, password_hash, role, status, created_at) "
            "VALUES (?,?,?,?,?,?)",
            (username, body.display_name.strip(), hash_password(body.password), body.role, "active", now_iso()),
        )
        uid = c.execute("SELECT last_insert_rowid()").fetchone()[0]
        audit(c, admin["id"], "create_user", username, f"role={body.role} ip={client_ip(request)}")
        row = c.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    return public_user(dict(row))


@app.patch("/api/admin/users/{user_id}")
def admin_update_user(
    user_id: int, body: UpdateUserIn, request: Request, admin=Depends(require_admin), _=Depends(check_origin)
):
    if body.role is not None and body.role not in ("user", "admin"):
        raise HTTPException(status_code=400, detail="role 只能是 user 或 admin")
    if body.status is not None and body.status not in ("active", "disabled"):
        raise HTTPException(status_code=400, detail="status 只能是 active 或 disabled")
    with db() as c:
        row = c.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="用户不存在")
        if user_id == admin["id"] and (
            (body.role and body.role != "admin") or (body.status and body.status != "active")
        ):
            raise HTTPException(status_code=400, detail="不能降级或禁用当前管理员自己")
        fields = []
        values: List[Any] = []
        if body.display_name is not None:
            fields.append("display_name = ?")
            values.append(body.display_name.strip())
        if body.role is not None:
            fields.append("role = ?")
            values.append(body.role)
        if body.status is not None:
            fields.append("status = ?")
            values.append(body.status)
        if body.password is not None:
            fields.append("password_hash = ?")
            values.append(hash_password(body.password))
            c.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        if fields:
            values.append(user_id)
            c.execute("UPDATE users SET " + ", ".join(fields) + " WHERE id = ?", values)
        audit(c, admin["id"], "update_user", row["username"], f"fields={','.join(fields)} ip={client_ip(request)}")
        updated = c.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return public_user(dict(updated))


@app.get("/api/admin/users/{user_id}/items")
def admin_user_items(
    user_id: int, store: Optional[str] = None, limit: int = 500, admin=Depends(require_admin)
):
    limit = max(1, min(limit, 10000))
    with db() as c:
        exists = c.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
        if exists is None:
            raise HTTPException(status_code=404, detail="用户不存在")
        if store:
            rows = c.execute(
                "SELECT store, item_id, payload, updated_at FROM user_items "
                "WHERE user_id = ? AND store = ? ORDER BY updated_at DESC LIMIT ?",
                (user_id, store, limit),
            ).fetchall()
        else:
            rows = c.execute(
                "SELECT store, item_id, payload, updated_at FROM user_items "
                "WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
    items = [
        {
            "store": r["store"],
            "item_id": r["item_id"],
            "payload": json.loads(r["payload"]),
            "updated_at": r["updated_at"],
        }
        for r in rows
    ]
    return {"user_id": user_id, "items": items, "count": len(items)}


@app.get("/api/admin/audit")
def admin_audit(limit: int = 100, admin=Depends(require_admin)):
    limit = max(1, min(limit, 500))
    with db() as c:
        rows = c.execute(
            "SELECT a.*, u.username FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id "
            "ORDER BY a.id DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return {"logs": [dict(r) for r in rows]}


@app.get("/{full_path:path}")
def serve_static(full_path: str):
    """单进程托管 Vite 构建产物；未匹配路径回退 index.html 给前端路由。"""
    # Old cached pages may still request Vercel insights; never serve index.html as JavaScript.
    if full_path.startswith("_vercel/"):
        raise HTTPException(status_code=404, detail="Not Found")
    base = os.path.realpath(STATIC_DIR)
    if full_path:
        candidate = os.path.realpath(os.path.join(base, full_path))
        if candidate.startswith(base + os.sep) and os.path.isfile(candidate):
            return FileResponse(candidate)
    index = os.path.join(base, "index.html")
    if os.path.isfile(index):
        # SPA fallback is HTML; never let a CDN cache it as a .js/.css asset when a path misses.
        return FileResponse(index, headers={"Cache-Control": "no-store"})
    raise HTTPException(status_code=404, detail="前端构建产物不存在")
