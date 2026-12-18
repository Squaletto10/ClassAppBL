"""ClassSync backend: auth, classes, materials, calendar, chat, duck jump."""
from __future__ import annotations

import logging
import os
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from hashlib import sha1, sha256
from pathlib import Path
from typing import Any, List, Optional
from urllib.parse import quote, unquote, urlparse

import bcrypt
import jwt
import requests
from dotenv import load_dotenv
from fastapi import BackgroundTasks, Depends, FastAPI, APIRouter, HTTPException, UploadFile, File, Form, status, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse, Response
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorGridFSBucket
from pydantic import BaseModel, Field
from starlette.middleware.cors import CORSMiddleware

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

MONGO_URL = os.environ["MONGO_URL"]
DB_NAME = os.environ["DB_NAME"]
JWT_SECRET = os.environ["JWT_SECRET"]
JWT_ISSUER = os.environ.get("JWT_ISSUER", "classsync")
JWT_AUDIENCE = os.environ.get("JWT_AUDIENCE", "classsync-mobile")
ACCESS_MINUTES = int(os.environ.get("ACCESS_MINUTES", str(60 * 24 * 30)))  # 30 days: installed app, no daily login
EMERGENT_LLM_KEY = os.environ.get("EMERGENT_LLM_KEY", "")
APP_NAME = os.environ.get("APP_NAME", "classsync")
# Codice segreto dei rappresentanti: chi si registra con questo codice diventa ADMIN.
ADMIN_CODE = (os.environ.get("ADMIN_CODE") or "").strip().upper()
MAX_ADMINS = int(os.environ.get("MAX_ADMINS", "2"))
MAX_UPLOAD_MB = int(os.environ.get("MAX_UPLOAD_MB", "10"))   # photos, PDFs, documents
MAX_VIDEO_MB = int(os.environ.get("MAX_VIDEO_MB", "50"))     # videos and audio
# Cloudinary (free, ~25 GB): CLOUDINARY_URL = cloudinary://API_KEY:API_SECRET@CLOUD_NAME
CLOUDINARY_URL = (os.environ.get("CLOUDINARY_URL") or "").strip()
USE_CLOUDINARY = CLOUDINARY_URL.startswith("cloudinary://")
# Without Cloudinary (or Emergent) files are saved directly in MongoDB (GridFS).
USE_EMERGENT_STORAGE = bool(EMERGENT_LLM_KEY) and not USE_CLOUDINARY

STORAGE_BASE = (os.environ.get("INTEGRATION_PROXY_URL") or "").strip() or "https://integrations.emergentagent.com"
STORAGE_URL = STORAGE_BASE.rstrip("/") + "/objstore/api/v1/storage"

client = AsyncIOMotorClient(MONGO_URL)
db = client[DB_NAME]
gridfs = AsyncIOMotorGridFSBucket(db, bucket_name="uploads")

app = FastAPI(title="ClassSync API")
api = APIRouter(prefix="/api")
bearer = HTTPBearer(auto_error=False)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("classsync")

_storage_key: Optional[str] = None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def new_id() -> str:
    return uuid.uuid4().hex


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt(rounds=12)).decode()


def verify_password(pw: str, stored: str) -> bool:
    try:
        return bcrypt.checkpw(pw.encode(), stored.encode())
    except Exception:
        return False


def hash_secret(raw: str) -> str:
    return sha256(raw.encode()).hexdigest()


def is_admin_code(code: str) -> bool:
    # compare bytes: compare_digest on str raises TypeError for non-ASCII characters
    return bool(ADMIN_CODE) and secrets.compare_digest(code.strip().upper().encode(), ADMIN_CODE.encode())


def make_access_token(user_id: str, role: str, class_id: Optional[str]) -> str:
    payload = {
        "sub": user_id,
        "role": role,
        "class_id": class_id,
        "iss": JWT_ISSUER,
        "aud": JWT_AUDIENCE,
        "iat": now_utc(),
        "exp": now_utc() + timedelta(minutes=ACCESS_MINUTES),
        "jti": secrets.token_urlsafe(12),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm="HS256")


def decode_access_token(token: str) -> dict:
    try:
        return jwt.decode(
            token,
            JWT_SECRET,
            algorithms=["HS256"],
            issuer=JWT_ISSUER,
            audience=JWT_AUDIENCE,
        )
    except jwt.PyJWTError as e:
        raise HTTPException(status_code=401, detail=f"Invalid token: {e}")


async def current_user(creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer)) -> dict:
    if not creds:
        raise HTTPException(status_code=401, detail="Missing auth")
    claims = decode_access_token(creds.credentials)
    user = await db.users.find_one({"id": claims["sub"]}, {"_id": 0, "password_hash": 0})
    if not user or user.get("disabled"):
        raise HTTPException(status_code=401, detail="User not found or disabled")
    return user


def require_admin(user: dict = Depends(current_user)) -> dict:
    if user.get("role") != "ADMIN":
        raise HTTPException(status_code=403, detail="Admin only")
    return user


# ---------------------------------------------------------------------------
# Storage helpers: Cloudinary
# ---------------------------------------------------------------------------
def _cloudinary_conf() -> tuple[str, str, str]:
    u = urlparse(CLOUDINARY_URL)
    return u.hostname or "", unquote(u.username or ""), unquote(u.password or "")


def _cloudinary_resource_type(content_type: str) -> str:
    if content_type.startswith("image/") and content_type != "image/svg+xml":
        return "image"
    if content_type.startswith(("video/", "audio/")):
        return "video"
    return "raw"  # PDF, Word, ZIP, ...


def _cloudinary_put_sync(public_id: str, data: bytes, filename: str, content_type: str) -> str:
    """Signed upload; returns the file's https address on Cloudinary."""
    cloud, key, secret = _cloudinary_conf()
    ts = str(int(datetime.now(timezone.utc).timestamp()))
    signature = sha1(f"public_id={public_id}&timestamp={ts}{secret}".encode()).hexdigest()
    rtype = _cloudinary_resource_type(content_type)
    r = requests.post(
        f"https://api.cloudinary.com/v1_1/{cloud}/{rtype}/upload",
        data={"api_key": key, "timestamp": ts, "public_id": public_id, "signature": signature},
        files={"file": (filename or "file", data, content_type)},
        timeout=180,
    )
    if r.status_code >= 400:
        try:
            msg = r.json().get("error", {}).get("message", r.text)
        except Exception:
            msg = r.text
        raise RuntimeError(f"Cloudinary: {msg}")
    return r.json()["secure_url"]


# ---------------------------------------------------------------------------
# Storage helpers (Emergent Object Storage)
# ---------------------------------------------------------------------------
def _init_storage_sync() -> str:
    global _storage_key
    if _storage_key:
        return _storage_key
    r = requests.post(f"{STORAGE_URL}/init", json={"emergent_key": EMERGENT_LLM_KEY}, timeout=30)
    r.raise_for_status()
    _storage_key = r.json()["storage_key"]
    return _storage_key


def _put_sync(path: str, data: bytes, content_type: str) -> dict:
    key = _init_storage_sync()
    r = requests.put(
        f"{STORAGE_URL}/objects/{path}",
        headers={"X-Storage-Key": key, "Content-Type": content_type},
        data=data,
        timeout=120,
    )
    r.raise_for_status()
    return r.json()


def _get_sync(path: str) -> tuple[bytes, str]:
    global _storage_key
    key = _init_storage_sync()
    r = requests.get(f"{STORAGE_URL}/objects/{path}", headers={"X-Storage-Key": key}, timeout=60)
    if r.status_code == 503:
        _storage_key = None
        key = _init_storage_sync()
        r = requests.get(f"{STORAGE_URL}/objects/{path}", headers={"X-Storage-Key": key}, timeout=60)
    r.raise_for_status()
    return r.content, r.headers.get("Content-Type", "application/octet-stream")


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------
class RegisterIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    surname: str = Field(min_length=1, max_length=60)
    username: str = Field(min_length=3, max_length=40)
    password: str = Field(min_length=6, max_length=100)
    invite_code: Optional[str] = None  # optional - only used to join existing class
    # These are ignored server-side for security; role/class assigned by backend


class LoginIn(BaseModel):
    username: str
    password: str


class ClassConfigIn(BaseModel):
    name: str
    school: Optional[str] = None
    school_year: Optional[str] = None
    section: Optional[str] = None
    description: Optional[str] = None
    logo_path: Optional[str] = None
    primary_color: Optional[str] = "#7C3AED"
    secondary_color: Optional[str] = "#3B82F6"
    vice_representative: Optional[str] = None


class ClassPatchIn(BaseModel):
    name: Optional[str] = None
    school: Optional[str] = None
    school_year: Optional[str] = None
    section: Optional[str] = None
    description: Optional[str] = None
    logo_path: Optional[str] = None
    primary_color: Optional[str] = None
    secondary_color: Optional[str] = None
    vice_representative: Optional[str] = None


class SubjectIn(BaseModel):
    name: str
    color: Optional[str] = None
    order: Optional[int] = 0


class NoteIn(BaseModel):
    subject_id: str
    title: str
    description: Optional[str] = ""
    body: Optional[str] = ""
    attachments: List[dict] = []  # [{path, name, type, size}]


class EventIn(BaseModel):
    title: str
    type: str  # verifica | interrogazione | compito | evento | gita | assemblea | consegna | altro
    subject_id: Optional[str] = None
    date: str  # ISO date "YYYY-MM-DD"
    time: Optional[str] = None
    description: Optional[str] = ""
    attachment_path: Optional[str] = None
    # bassa | normale | alta | critica ("importantissimo": solo i rappresentanti)
    importance: Optional[str] = "normale"


EVENT_IMPORTANCE = ("bassa", "normale", "alta", "critica")


class HomeworkIn(BaseModel):
    title: str
    subject_id: Optional[str] = None
    due_date: str
    description: Optional[str] = ""
    attachment_path: Optional[str] = None


class AnnouncementIn(BaseModel):
    title: str
    body: str
    important: bool = False
    attachments: List[dict] = []


class MessageIn(BaseModel):
    text: str = ""
    reply_to: Optional[str] = None
    attachment_path: Optional[str] = None
    attachments: List[dict] = []  # [{path, name, type, size}]


class ReactionIn(BaseModel):
    emoji: str


class ScoreIn(BaseModel):
    score: int
    game: str = "duck"


class UpdateProfileIn(BaseModel):
    bio: Optional[str] = None
    username: Optional[str] = None
    avatar_path: Optional[str] = None


class ChangePasswordIn(BaseModel):
    old_password: str
    new_password: str = Field(min_length=6)


class UserAdminIn(BaseModel):
    role: Optional[str] = None
    disabled: Optional[bool] = None
    muted: Optional[bool] = None


# ---------------------------------------------------------------------------
# Startup: init indexes + storage
# ---------------------------------------------------------------------------
@app.on_event("startup")
async def on_startup() -> None:
    await db.users.create_index("username", unique=True)
    await db.classes.create_index("invite_hash")
    await db.subjects.create_index([("class_id", 1), ("order", 1)])
    await db.events.create_index([("class_id", 1), ("date", 1)])
    await db.messages.create_index([("class_id", 1), ("created_at", 1)])
    await db.scores.create_index([("class_id", 1), ("score", -1)])
    await db.files.create_index("path")
    if not ADMIN_CODE:
        log.warning("ADMIN_CODE non impostato: nessuno potrà registrarsi come rappresentante")
    log.info("Archivio file: %s", "Cloudinary" if USE_CLOUDINARY else "Emergent" if USE_EMERGENT_STORAGE else "MongoDB (GridFS)")
    if USE_EMERGENT_STORAGE:
        try:
            await run_in_threadpool(_init_storage_sync)
        except Exception as e:  # non-fatal
            log.warning(f"Storage init failed: {e}")


# ---------------------------------------------------------------------------
# Public: system state
# ---------------------------------------------------------------------------
@api.get("/")
async def root():
    return {"ok": True, "service": "classsync"}


@api.get("/bootstrap")
async def bootstrap():
    """Tell the client whether a class exists (so it can render onboarding)."""
    cls = await db.classes.find_one({}, {"_id": 0, "invite_hash": 0, "invite_code": 0})
    return {"has_class": bool(cls), "class": cls}


# ---------------------------------------------------------------------------
# AUTH
# ---------------------------------------------------------------------------
@api.post("/auth/register")
async def register(body: RegisterIn):
    username = body.username.strip().lower()
    existing = await db.users.find_one({"username": username})
    if existing:
        raise HTTPException(status_code=409, detail="Username già utilizzato")

    # Determine class + role.
    # - codice rappresentante (ADMIN_CODE) -> ADMIN, massimo MAX_ADMINS persone
    # - codice classe (invite) -> STUDENTE della classe
    cls = await db.classes.find_one({})
    code = (body.invite_code or "").strip().upper()
    if not code:
        raise HTTPException(status_code=400, detail="Inserisci il codice classe o il codice rappresentante")
    class_id: Optional[str] = cls["id"] if cls else None

    if is_admin_code(code):
        if await db.users.count_documents({"role": "ADMIN"}) >= MAX_ADMINS:
            raise HTTPException(status_code=409, detail=f"Ci sono già {MAX_ADMINS} rappresentanti")
        role = "ADMIN"
    elif cls and hash_secret(code) == cls.get("invite_hash"):
        role = "STUDENTE"
    elif not cls:
        raise HTTPException(status_code=400, detail="La classe non è ancora stata creata: serve il codice rappresentante")
    else:
        raise HTTPException(status_code=400, detail="Codice non valido")

    user = {
        "id": new_id(),
        "name": body.name.strip(),
        "surname": body.surname.strip(),
        "username": username,
        "password_hash": hash_password(body.password),
        "role": role,
        "class_id": class_id,
        "avatar_path": None,
        "bio": "",
        "disabled": False,
        "muted": False,
        "created_at": iso(now_utc()),
    }
    await db.users.insert_one(user)
    token = make_access_token(user["id"], user["role"], user.get("class_id"))
    return {
        "access_token": token,
        "user": _public_user(user),
        "needs_class_setup": cls is None,
    }


@api.post("/auth/login")
async def login(body: LoginIn):
    user = await db.users.find_one({"username": body.username.strip().lower()})
    if not user or not verify_password(body.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Credenziali non valide")
    if user.get("disabled"):
        raise HTTPException(status_code=403, detail="Account disabilitato")
    token = make_access_token(user["id"], user["role"], user.get("class_id"))
    return {"access_token": token, "user": _public_user(user)}


@api.get("/auth/me")
async def me(user: dict = Depends(current_user)):
    return {"user": user}


@api.post("/auth/change-password")
async def change_password(body: ChangePasswordIn, user: dict = Depends(current_user)):
    doc = await db.users.find_one({"id": user["id"]})
    if not doc or not verify_password(body.old_password, doc["password_hash"]):
        raise HTTPException(status_code=400, detail="Vecchia password errata")
    await db.users.update_one({"id": user["id"]}, {"$set": {"password_hash": hash_password(body.new_password)}})
    return {"ok": True}


class ClaimAdminIn(BaseModel):
    code: str


@api.post("/auth/claim-admin")
async def claim_admin(body: ClaimAdminIn, user: dict = Depends(current_user)):
    """Un utente già registrato diventa rappresentante inserendo il codice rappresentante."""
    if user.get("role") == "ADMIN":
        return {"user": user}
    if not is_admin_code(body.code):
        raise HTTPException(status_code=400, detail="Codice rappresentante non valido")
    if await db.users.count_documents({"role": "ADMIN"}) >= MAX_ADMINS:
        raise HTTPException(status_code=409, detail=f"Ci sono già {MAX_ADMINS} rappresentanti")
    await db.users.update_one({"id": user["id"]}, {"$set": {"role": "ADMIN"}})
    await _log_admin(user["id"], "user.claimed_admin", {})
    fresh = await db.users.find_one({"id": user["id"]}, {"_id": 0, "password_hash": 0})
    token = make_access_token(fresh["id"], fresh["role"], fresh.get("class_id"))
    return {"access_token": token, "user": fresh}


@api.patch("/auth/profile")
async def update_profile(body: UpdateProfileIn, user: dict = Depends(current_user)):
    upd: dict[str, Any] = {}
    if body.bio is not None:
        upd["bio"] = body.bio[:200]
    if body.username is not None:
        u = body.username.strip().lower()
        clash = await db.users.find_one({"username": u, "id": {"$ne": user["id"]}})
        if clash:
            raise HTTPException(status_code=409, detail="Username già in uso")
        upd["username"] = u
    if body.avatar_path is not None:
        upd["avatar_path"] = body.avatar_path
    if upd:
        await db.users.update_one({"id": user["id"]}, {"$set": upd})
    fresh = await db.users.find_one({"id": user["id"]}, {"_id": 0, "password_hash": 0})
    return {"user": fresh}


def _public_user(u: dict) -> dict:
    return {
        "id": u["id"],
        "name": u.get("name"),
        "surname": u.get("surname"),
        "username": u.get("username"),
        "role": u.get("role"),
        "class_id": u.get("class_id"),
        "avatar_path": u.get("avatar_path"),
        "bio": u.get("bio", ""),
        "disabled": u.get("disabled", False),
        "muted": u.get("muted", False),
    }


# ---------------------------------------------------------------------------
# CLASS SETUP + CONFIG
# ---------------------------------------------------------------------------
@api.post("/class/setup")
async def setup_class(body: ClassConfigIn, user: dict = Depends(current_user)):
    """Atomic first-class creation. Only allowed when NO class exists,
    and only for a representative (registered with the ADMIN_CODE)."""
    if user.get("role") != "ADMIN":
        raise HTTPException(status_code=403, detail="Solo i rappresentanti possono creare la classe")
    # Atomic reservation: only one user can win the upsert insert.
    from pymongo import ReturnDocument
    reserve = await db.meta.find_one_and_update(
        {"_id": "class_created"},
        {"$setOnInsert": {"by": user["id"], "at": iso(now_utc())}},
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    if reserve.get("by") != user["id"]:
        raise HTTPException(status_code=409, detail="Classe già configurata")
    existing_class = await db.classes.find_one({})
    if existing_class:
        raise HTTPException(status_code=409, detail="Classe già configurata")

    invite_raw = secrets.token_hex(3).upper()  # 6 hex chars, human-friendly
    cls = {
        "id": new_id(),
        "name": body.name,
        "school": body.school,
        "school_year": body.school_year,
        "section": body.section,
        "description": body.description or "",
        "logo_path": body.logo_path,
        "primary_color": body.primary_color or "#7C3AED",
        "secondary_color": body.secondary_color or "#3B82F6",
        "vice_representative": body.vice_representative,
        "representative_id": user["id"],
        "invite_hash": hash_secret(invite_raw),
        "invite_code": invite_raw,
        "created_at": iso(now_utc()),
        "updated_at": iso(now_utc()),
    }
    await db.classes.insert_one(cls)
    # Il creatore e l'eventuale altro rappresentante già registrato entrano nella classe.
    await db.users.update_many({"role": "ADMIN", "class_id": None}, {"$set": {"class_id": cls["id"]}})

    # Seed default subjects
    defaults = ["Matematica", "Italiano", "Storia", "Inglese", "Informatica", "Fisica", "Scienze"]
    subj_docs = [
        {"id": new_id(), "class_id": cls["id"], "name": n, "order": i, "color": None, "created_at": iso(now_utc())}
        for i, n in enumerate(defaults)
    ]
    if subj_docs:
        await db.subjects.insert_many(subj_docs)

    await _log_admin(user["id"], "class.created", {"class_id": cls["id"]})
    fresh_user = await db.users.find_one({"id": user["id"]}, {"_id": 0, "password_hash": 0})
    token = make_access_token(fresh_user["id"], fresh_user["role"], fresh_user["class_id"])
    return {
        "access_token": token,
        "user": fresh_user,
        "class": _public_class(cls),
        "invite_code": invite_raw,
    }


def _public_class(c: dict) -> dict:
    return {k: v for k, v in c.items() if k not in {"_id", "invite_hash", "invite_code"}}


@api.get("/class")
async def get_class(user: dict = Depends(current_user)):
    cls = await db.classes.find_one({"id": user.get("class_id")})
    if not cls:
        raise HTTPException(status_code=404, detail="Classe non trovata")
    return {"class": _public_class(cls)}


@api.patch("/class")
async def update_class(body: ClassPatchIn, user: dict = Depends(require_admin)):
    upd = {k: v for k, v in body.dict(exclude_unset=True).items() if v is not None}
    upd["updated_at"] = iso(now_utc())
    await db.classes.update_one({"id": user["class_id"]}, {"$set": upd})
    await _log_admin(user["id"], "class.updated", upd)
    cls = await db.classes.find_one({"id": user["class_id"]})
    return {"class": _public_class(cls)}


@api.post("/class/invite/regenerate")
async def regen_invite(user: dict = Depends(require_admin)):
    raw = secrets.token_hex(3).upper()
    await db.classes.update_one({"id": user["class_id"]}, {"$set": {"invite_hash": hash_secret(raw), "invite_code": raw}})
    await _log_admin(user["id"], "class.invite.regen", {})
    return {"invite_code": raw}


@api.get("/class/invite")
async def get_invite(user: dict = Depends(require_admin)):
    """Only representatives can read the current class code, to share it with classmates."""
    cls = await db.classes.find_one({"id": user["class_id"]})
    if not cls:
        raise HTTPException(status_code=404, detail="Classe non trovata")
    admins = await db.users.count_documents({"role": "ADMIN"})
    return {"invite_code": cls.get("invite_code"), "admins": admins, "max_admins": MAX_ADMINS}


# ---------------------------------------------------------------------------
# USERS (list + admin actions)
# ---------------------------------------------------------------------------
@api.get("/users")
async def list_users(user: dict = Depends(current_user)):
    cursor = db.users.find({"class_id": user["class_id"]}, {"_id": 0, "password_hash": 0})
    return {"users": [_public_user(u) async for u in cursor]}


@api.patch("/users/{user_id}")
async def admin_update_user(user_id: str, body: UserAdminIn, admin: dict = Depends(require_admin)):
    if user_id == admin["id"] and body.role and body.role != "ADMIN":
        raise HTTPException(status_code=400, detail="Non puoi rimuoverti dal ruolo ADMIN")
    target = await db.users.find_one({"id": user_id, "class_id": admin["class_id"]})
    if not target:
        raise HTTPException(status_code=404, detail="Utente non trovato")
    upd = {k: v for k, v in body.dict().items() if v is not None}
    if "role" in upd and upd["role"] not in ("ADMIN", "STUDENTE"):
        raise HTTPException(status_code=400, detail="Ruolo non valido")
    if upd.get("role") == "ADMIN" and target.get("role") != "ADMIN":
        if await db.users.count_documents({"role": "ADMIN"}) >= MAX_ADMINS:
            raise HTTPException(status_code=409, detail=f"Ci sono già {MAX_ADMINS} rappresentanti")
    await db.users.update_one({"id": user_id}, {"$set": upd})
    await _log_admin(admin["id"], "user.updated", {"target": user_id, **upd})
    fresh = await db.users.find_one({"id": user_id}, {"_id": 0, "password_hash": 0})
    return {"user": fresh}


@api.delete("/users/{user_id}")
async def admin_delete_user(user_id: str, admin: dict = Depends(require_admin)):
    if user_id == admin["id"]:
        raise HTTPException(status_code=400, detail="Non puoi eliminarti")
    cid = admin["class_id"]
    target = await db.users.find_one({"id": user_id, "class_id": cid})
    if not target:
        raise HTTPException(status_code=404, detail="Utente non trovato")
    if target.get("role") == "ADMIN":
        raise HTTPException(status_code=403, detail="Non puoi rimuovere un altro rappresentante")
    r = await db.users.delete_one({"id": user_id, "class_id": cid, "role": {"$ne": "ADMIN"}})
    # via anche notifiche, punteggi e voti dei premi; messaggi e materiali restano alla classe
    await db.push_subs.delete_many({"user_id": user_id})
    await db.scores.delete_many({"user_id": user_id, "class_id": cid})
    await db.award_votes.delete_many({"class_id": cid, "$or": [{"voter_id": user_id}, {"candidate_id": user_id}]})
    await _log_admin(admin["id"], "user.deleted", {"target": user_id})
    return {"deleted": r.deleted_count}


# ---------------------------------------------------------------------------
# SUBJECTS
# ---------------------------------------------------------------------------
@api.get("/subjects")
async def list_subjects(user: dict = Depends(current_user)):
    cursor = db.subjects.find({"class_id": user["class_id"]}, {"_id": 0}).sort("order", 1)
    return {"subjects": [s async for s in cursor]}


@api.post("/subjects")
async def create_subject(body: SubjectIn, admin: dict = Depends(require_admin)):
    doc = {
        "id": new_id(),
        "class_id": admin["class_id"],
        "name": body.name,
        "color": body.color,
        "order": body.order or 0,
        "created_at": iso(now_utc()),
    }
    await db.subjects.insert_one(doc)
    doc.pop("_id", None)
    return {"subject": doc}


@api.patch("/subjects/{sid}")
async def update_subject(sid: str, body: SubjectIn, admin: dict = Depends(require_admin)):
    await db.subjects.update_one({"id": sid, "class_id": admin["class_id"]}, {"$set": body.dict(exclude_none=True)})
    doc = await db.subjects.find_one({"id": sid}, {"_id": 0})
    return {"subject": doc}


@api.delete("/subjects/{sid}")
async def delete_subject(sid: str, admin: dict = Depends(require_admin)):
    r = await db.subjects.delete_one({"id": sid, "class_id": admin["class_id"]})
    return {"deleted": r.deleted_count}


# ---------------------------------------------------------------------------
# NOTES / MATERIALS
# ---------------------------------------------------------------------------
@api.get("/notes")
async def list_notes(
    user: dict = Depends(current_user),
    subject_id: Optional[str] = None,
    q: Optional[str] = None,
):
    filt: dict = {"class_id": user["class_id"]}
    if subject_id:
        filt["subject_id"] = subject_id
    if q:
        rx = re.escape(q.strip()[:100])  # plain text search: characters like ( + * mustn't break the query
        filt["$or"] = [
            {"title": {"$regex": rx, "$options": "i"}},
            {"description": {"$regex": rx, "$options": "i"}},
            {"author_name": {"$regex": rx, "$options": "i"}},
        ]
    cursor = db.notes.find(filt, {"_id": 0}).sort("created_at", -1)
    return {"notes": [n async for n in cursor]}


@api.post("/notes")
async def create_note(body: NoteIn, user: dict = Depends(current_user)):
    doc = {
        "id": new_id(),
        "class_id": user["class_id"],
        "subject_id": body.subject_id,
        "title": body.title,
        "description": body.description or "",
        "body": body.body or "",
        "attachments": body.attachments or [],
        "author_id": user["id"],
        "author_name": f"{user.get('name','')} {user.get('surname','')}".strip(),
        "created_at": iso(now_utc()),
    }
    await db.notes.insert_one(doc)
    doc.pop("_id", None)
    return {"note": doc}


@api.patch("/notes/{nid}")
async def update_note(nid: str, body: NoteIn, user: dict = Depends(current_user)):
    note = await db.notes.find_one({"id": nid, "class_id": user["class_id"]})
    if not note:
        raise HTTPException(status_code=404, detail="Appunto non trovato")
    if user["role"] != "ADMIN" and note["author_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="Non autorizzato")
    await db.notes.update_one({"id": nid}, {"$set": body.dict(exclude_unset=True)})
    doc = await db.notes.find_one({"id": nid}, {"_id": 0})
    return {"note": doc}


@api.delete("/notes/{nid}")
async def delete_note(nid: str, user: dict = Depends(current_user)):
    note = await db.notes.find_one({"id": nid, "class_id": user["class_id"]})
    if not note:
        raise HTTPException(status_code=404, detail="Appunto non trovato")
    if user["role"] != "ADMIN" and note["author_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="Non autorizzato")
    await db.notes.delete_one({"id": nid})
    if user["role"] == "ADMIN":
        await _log_admin(user["id"], "note.deleted", {"id": nid})
    return {"deleted": 1}


# ---------------------------------------------------------------------------
# CALENDAR EVENTS
# ---------------------------------------------------------------------------
@api.get("/events")
async def list_events(user: dict = Depends(current_user)):
    cursor = db.events.find({"class_id": user["class_id"]}, {"_id": 0}).sort("date", 1)
    return {"events": [e async for e in cursor]}


def _check_importance(importance: Optional[str], user: dict) -> str:
    imp = importance or "normale"
    if imp not in EVENT_IMPORTANCE:
        raise HTTPException(status_code=400, detail="Importanza non valida")
    if imp == "critica" and user.get("role") != "ADMIN":
        raise HTTPException(status_code=403, detail="Solo i rappresentanti possono creare avvisi importantissimi")
    return imp


@api.post("/events")
async def create_event(body: EventIn, bg: BackgroundTasks, user: dict = Depends(current_user)):
    """Tutti possono aggiungere eventi; solo gli admin possono usare l'importanza 'critica'."""
    data = body.dict()
    data["importance"] = _check_importance(body.importance, user)
    doc = {
        "id": new_id(),
        "class_id": user["class_id"],
        **data,
        "author_id": user["id"],
        "author_name": f"{user.get('name','')} {user.get('surname','')}".strip(),
        "created_at": iso(now_utc()),
    }
    await db.events.insert_one(doc)
    doc.pop("_id", None)
    if doc["importance"] == "critica":
        when = _it_date(doc["date"]) + (f" alle {doc['time']}" if doc.get("time") else "")
        bg.add_task(notify, user["class_id"], "critical", "🚨 Avviso importantissimo", f"{doc['title']} · {when}", "/calendar", exclude=user["id"])
    return {"event": doc}


async def _own_event(eid: str, user: dict) -> dict:
    ev = await db.events.find_one({"id": eid, "class_id": user["class_id"]})
    if not ev:
        raise HTTPException(status_code=404, detail="Evento non trovato")
    if user.get("role") != "ADMIN" and ev.get("author_id") != user["id"]:
        raise HTTPException(status_code=403, detail="Puoi modificare solo i tuoi eventi")
    return ev


@api.patch("/events/{eid}")
async def update_event(eid: str, body: EventIn, user: dict = Depends(current_user)):
    await _own_event(eid, user)
    upd = body.dict(exclude_unset=True)
    if "importance" in upd:
        upd["importance"] = _check_importance(upd["importance"], user)
    await db.events.update_one({"id": eid}, {"$set": upd})
    doc = await db.events.find_one({"id": eid}, {"_id": 0})
    return {"event": doc}


@api.delete("/events/{eid}")
async def delete_event(eid: str, user: dict = Depends(current_user)):
    await _own_event(eid, user)
    r = await db.events.delete_one({"id": eid})
    if user.get("role") == "ADMIN":
        await _log_admin(user["id"], "event.deleted", {"id": eid})
    return {"deleted": r.deleted_count}


# ---------------------------------------------------------------------------
# HOMEWORK (with personal completion)
# ---------------------------------------------------------------------------
@api.get("/homework")
async def list_homework(user: dict = Depends(current_user)):
    cursor = db.homework.find({"class_id": user["class_id"]}, {"_id": 0}).sort("due_date", 1)
    items = [h async for h in cursor]
    for h in items:
        h["completed"] = user["id"] in (h.get("completed_by") or [])
        h.pop("completed_by", None)
    return {"homework": items}


@api.post("/homework")
async def create_hw(body: HomeworkIn, admin: dict = Depends(require_admin)):
    doc = {
        "id": new_id(),
        "class_id": admin["class_id"],
        **body.dict(),
        "author_id": admin["id"],
        "completed_by": [],
        "created_at": iso(now_utc()),
    }
    await db.homework.insert_one(doc)
    doc.pop("_id", None)
    doc["completed"] = False
    doc.pop("completed_by", None)
    return {"homework": doc}


@api.post("/homework/{hid}/toggle")
async def toggle_hw(hid: str, user: dict = Depends(current_user)):
    hw = await db.homework.find_one({"id": hid, "class_id": user["class_id"]})
    if not hw:
        raise HTTPException(status_code=404, detail="Compito non trovato")
    done = user["id"] in (hw.get("completed_by") or [])
    op = "$pull" if done else "$addToSet"
    await db.homework.update_one({"id": hid}, {op: {"completed_by": user["id"]}})
    return {"completed": not done}


@api.delete("/homework/{hid}")
async def delete_hw(hid: str, admin: dict = Depends(require_admin)):
    r = await db.homework.delete_one({"id": hid, "class_id": admin["class_id"]})
    return {"deleted": r.deleted_count}


# ---------------------------------------------------------------------------
# ANNOUNCEMENTS
# ---------------------------------------------------------------------------
@api.get("/announcements")
async def list_ann(user: dict = Depends(current_user)):
    cursor = db.announcements.find({"class_id": user["class_id"]}, {"_id": 0}).sort("created_at", -1)
    items = [a async for a in cursor]
    for a in items:
        a["read_count"] = len(a.get("read_by") or [])
        a["read"] = user["id"] in (a.get("read_by") or [])
        a.pop("read_by", None)
    return {"announcements": items}


@api.post("/announcements")
async def create_ann(body: AnnouncementIn, bg: BackgroundTasks, admin: dict = Depends(require_admin)):
    doc = {
        "id": new_id(),
        "class_id": admin["class_id"],
        **body.dict(),
        "author_id": admin["id"],
        "reactions": {},
        "read_by": [],
        "created_at": iso(now_utc()),
    }
    await db.announcements.insert_one(doc)
    doc.pop("_id", None)
    doc["read_count"] = 0
    doc["read"] = False
    doc.pop("read_by", None)
    title = ("❗ " if body.important else "📢 ") + body.title
    bg.add_task(notify, admin["class_id"], "announcements", title, body.body[:160], "/more/announcements", exclude=admin["id"])
    return {"announcement": doc}


@api.post("/announcements/{aid}/read")
async def mark_read(aid: str, user: dict = Depends(current_user)):
    await db.announcements.update_one(
        {"id": aid, "class_id": user["class_id"]},
        {"$addToSet": {"read_by": user["id"]}},
    )
    return {"ok": True}


@api.post("/announcements/{aid}/react")
async def react_ann(aid: str, body: ReactionIn, user: dict = Depends(current_user)):
    key = f"reactions.{body.emoji}"
    await db.announcements.update_one(
        {"id": aid, "class_id": user["class_id"]},
        {"$addToSet": {key: user["id"]}},
    )
    return {"ok": True}


@api.delete("/announcements/{aid}")
async def delete_ann(aid: str, admin: dict = Depends(require_admin)):
    r = await db.announcements.delete_one({"id": aid, "class_id": admin["class_id"]})
    await _log_admin(admin["id"], "announcement.deleted", {"id": aid})
    return {"deleted": r.deleted_count}


# ---------------------------------------------------------------------------
# CHAT MESSAGES
# ---------------------------------------------------------------------------
@api.get("/messages")
async def list_messages(user: dict = Depends(current_user), limit: int = 200):
    # the LATEST `limit` messages (newest first), then flipped back to chronological order
    limit = max(1, min(limit, 500))
    cursor = db.messages.find({"class_id": user["class_id"]}, {"_id": 0}).sort("created_at", -1).limit(limit)
    items = [m async for m in cursor]
    items.reverse()
    return {"messages": items}


@api.post("/messages")
async def post_message(body: MessageIn, bg: BackgroundTasks, user: dict = Depends(current_user)):
    if user.get("muted"):
        raise HTTPException(status_code=403, detail="Sei stato silenziato")
    if not body.text.strip() and not body.attachments and not body.attachment_path:
        raise HTTPException(status_code=400, detail="Messaggio vuoto")
    doc = {
        "id": new_id(),
        "class_id": user["class_id"],
        "author_id": user["id"],
        "author_name": f"{user.get('name','')} {user.get('surname','')}".strip(),
        "author_avatar": user.get("avatar_path"),
        "text": body.text.strip(),
        "reply_to": body.reply_to,
        "attachment_path": body.attachment_path,
        "attachments": body.attachments or [],
        "reactions": {},
        "pinned": False,
        "deleted": False,
        "created_at": iso(now_utc()),
    }
    await db.messages.insert_one(doc)
    doc.pop("_id", None)
    preview = doc["text"][:140] or "📎 Allegato"
    bg.add_task(notify, user["class_id"], "chat", f"💬 {doc['author_name']}", preview, "/chat", exclude=user["id"], tag="chat")
    return {"message": doc}


@api.post("/messages/{mid}/react")
async def react_msg(mid: str, body: ReactionIn, user: dict = Depends(current_user)):
    await db.messages.update_one(
        {"id": mid, "class_id": user["class_id"]},
        {"$addToSet": {f"reactions.{body.emoji}": user["id"]}},
    )
    return {"ok": True}


@api.post("/messages/{mid}/pin")
async def pin_msg(mid: str, admin: dict = Depends(require_admin)):
    m = await db.messages.find_one({"id": mid, "class_id": admin["class_id"]})
    if not m:
        raise HTTPException(status_code=404, detail="Messaggio non trovato")
    await db.messages.update_one({"id": mid}, {"$set": {"pinned": not m.get("pinned", False)}})
    return {"pinned": not m.get("pinned", False)}


@api.post("/messages/{mid}/favorite")
async def fav_msg(mid: str, user: dict = Depends(current_user)):
    existing = await db.favorites.find_one({"user_id": user["id"], "message_id": mid})
    if existing:
        await db.favorites.delete_one({"user_id": user["id"], "message_id": mid})
        return {"favorited": False}
    await db.favorites.insert_one({"user_id": user["id"], "message_id": mid, "at": iso(now_utc())})
    return {"favorited": True}


@api.delete("/messages/{mid}")
async def delete_msg(mid: str, user: dict = Depends(current_user)):
    m = await db.messages.find_one({"id": mid, "class_id": user["class_id"]})
    if not m:
        raise HTTPException(status_code=404, detail="Messaggio non trovato")
    if user["role"] != "ADMIN" and m["author_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="Non autorizzato")
    await db.messages.update_one({"id": mid}, {"$set": {"deleted": True, "text": "", "attachments": []}})
    return {"ok": True}


# ---------------------------------------------------------------------------
# Punteggi minigiochi (game: "volo" = Aeroplanino, "bicipite" = Bicipite, "duck" = vecchio Duck Jump)
# ---------------------------------------------------------------------------
@api.post("/scores")
async def submit_score(body: ScoreIn, user: dict = Depends(current_user)):
    if body.score < 0 or body.score > 100000:
        raise HTTPException(status_code=400, detail="Punteggio non valido")
    game = body.game if body.game in ("duck", "volo", "bicipite", "quiz", "corsa") else "duck"
    key = {"user_id": user["id"], "class_id": user["class_id"], "game": game}
    if game == "duck":
        key = {"user_id": user["id"], "class_id": user["class_id"], "game": {"$in": [None, "duck"]}}
    existing = await db.scores.find_one(key)
    best = max(body.score, existing.get("score", 0) if existing else 0)
    doc = {
        "user_id": user["id"],
        "class_id": user["class_id"],
        "game": game,
        "name": f"{user.get('name','')} {user.get('surname','')}".strip(),
        "score": best,
        "updated_at": iso(now_utc()),
    }
    if existing:
        await db.scores.update_one({"_id": existing["_id"]}, {"$set": doc})
    else:
        await db.scores.insert_one(doc)
    return {"score": best, "personal_best": best}


@api.get("/scores")
async def leaderboard(game: str = "duck", user: dict = Depends(current_user)):
    gq = {"$in": [None, "duck"]} if game == "duck" else game
    cursor = db.scores.find({"class_id": user["class_id"], "game": gq}, {"_id": 0}).sort("score", -1).limit(50)
    return {"leaderboard": [s async for s in cursor]}


# ---------------------------------------------------------------------------
# PREMI DELLA CLASSE (votazioni anonime tra i compagni iscritti)
# ---------------------------------------------------------------------------
DEFAULT_AWARDS = [
    ("👑", "Il TOP del TOP della classe"),
    ("😂", "Il più simpatico"),
    ("⚡", "Il più fulminante (battuta sempre pronta)"),
    ("😎", "Il più elegante e alla moda"),
    ("⚽", "Il più sportivo"),
    ("💪", "Il più grosso muscolarmente"),
    ("📱", "Il re / la regina delle storie su Instagram"),
    ("😴", "Il più dormiglione"),
    ("🏃", "Sempre all'ultimo secondo (ma ce la fa)"),
    ("🍕", "Ha sempre la merenda e la condivide"),
    ("🎨", "Il più artista"),
    ("🕵️", "Il detective: sa tutto prima degli altri"),
    ("🗣️", "Il più chiacchierone con i prof"),
    ("🪄", "Il mago delle giustificazioni"),
    ("🧘", "Il più calmo"),
    ("🌟", "Sarà famoso tra 10 anni"),
    ("🏛️", "Il sindaco di Casaletto Spartano"),
]


class AwardIn(BaseModel):
    title: str = Field(min_length=3, max_length=80)
    emoji: str = Field(default="🏆", max_length=8)


class AwardVoteIn(BaseModel):
    candidate_id: str


async def _ensure_awards(class_id: str):
    # crea i premi di partenza una sola volta per classe
    res = await db.meta.update_one(
        {"_id": f"awards_seeded_{class_id}"}, {"$setOnInsert": {"at": iso(now_utc())}}, upsert=True
    )
    if res.upserted_id is not None:
        for i, (emoji, title) in enumerate(DEFAULT_AWARDS):
            await db.awards.insert_one({
                "id": new_id(), "class_id": class_id, "emoji": emoji, "title": title,
                "order": i, "created_at": iso(now_utc()),
            })


@api.get("/awards")
async def list_awards(user: dict = Depends(current_user)):
    cid = user["class_id"]
    await _ensure_awards(cid)
    members = [
        {"id": u["id"], "name": f"{u.get('name','')} {u.get('surname','')}".strip()}
        async for u in db.users.find({"class_id": cid}, {"_id": 0, "id": 1, "name": 1, "surname": 1})
    ]
    members.sort(key=lambda m: m["name"].lower())
    names = {m["id"]: m["name"] for m in members}
    awards = [a async for a in db.awards.find({"class_id": cid}, {"_id": 0}).sort("order", 1)]
    votes = [v async for v in db.award_votes.find({"class_id": cid}, {"_id": 0})]
    out = []
    for a in awards:
        counts: dict = {}
        mine = None
        total = 0
        for v in votes:
            if v["award_id"] != a["id"] or v["candidate_id"] not in names:
                continue
            counts[v["candidate_id"]] = counts.get(v["candidate_id"], 0) + 1
            total += 1
            if v["voter_id"] == user["id"]:
                mine = v["candidate_id"]
        results = sorted(
            [{"id": k, "name": names[k], "votes": n} for k, n in counts.items()],
            key=lambda r: (-r["votes"], r["name"].lower()),
        )
        out.append({**a, "results": results, "total": total, "my_vote": mine})
    return {"awards": out, "members": members}


@api.post("/awards/{award_id}/vote")
async def vote_award(award_id: str, body: AwardVoteIn, user: dict = Depends(current_user)):
    cid = user["class_id"]
    if not await db.awards.find_one({"id": award_id, "class_id": cid}):
        raise HTTPException(status_code=404, detail="Premio non trovato")
    if body.candidate_id == user["id"]:
        raise HTTPException(status_code=400, detail="Non puoi votare te stesso 😉")
    if not await db.users.find_one({"id": body.candidate_id, "class_id": cid}):
        raise HTTPException(status_code=400, detail="Compagno non trovato")
    await db.award_votes.update_one(
        {"class_id": cid, "award_id": award_id, "voter_id": user["id"]},
        {"$set": {"candidate_id": body.candidate_id, "updated_at": iso(now_utc())}},
        upsert=True,
    )
    return {"ok": True}


@api.delete("/awards/{award_id}/vote")
async def unvote_award(award_id: str, user: dict = Depends(current_user)):
    await db.award_votes.delete_one({"class_id": user["class_id"], "award_id": award_id, "voter_id": user["id"]})
    return {"ok": True}


@api.post("/awards")
async def add_award(body: AwardIn, user: dict = Depends(require_admin)):
    cid = user["class_id"]
    await _ensure_awards(cid)
    if await db.awards.count_documents({"class_id": cid}) >= 60:
        raise HTTPException(status_code=400, detail="Troppi premi (massimo 60)")
    last = await db.awards.find_one({"class_id": cid}, sort=[("order", -1)])
    doc = {
        "id": new_id(), "class_id": cid, "emoji": (body.emoji or "🏆").strip() or "🏆",
        "title": body.title.strip(), "order": (last["order"] + 1) if last else 0, "created_at": iso(now_utc()),
    }
    await db.awards.insert_one(doc)
    doc.pop("_id", None)
    return {"award": doc}


@api.delete("/awards/{award_id}")
async def delete_award(award_id: str, user: dict = Depends(require_admin)):
    await db.awards.delete_one({"id": award_id, "class_id": user["class_id"]})
    await db.award_votes.delete_many({"award_id": award_id, "class_id": user["class_id"]})
    return {"ok": True}


# ---------------------------------------------------------------------------
# POLLS (sondaggi)
# ---------------------------------------------------------------------------
class PollIn(BaseModel):
    question: str = Field(min_length=1, max_length=200)
    options: List[str] = Field(min_length=2, max_length=8)
    multi: bool = False  # single-choice for MVP
    # True = voto palese: everyone sees who voted what (voters are told before voting)
    public: bool = False


class VoteIn(BaseModel):
    option_index: int


def _poll_public(p: dict, user_id: str, names: Optional[dict] = None) -> dict:
    votes: dict = p.get("votes") or {}  # {option_index_str: [user_ids]}
    total = sum(len(v) for v in votes.values())
    my_choice = None
    for k, ids in votes.items():
        if user_id in ids:
            my_choice = int(k)
            break
    results = []
    for i, opt in enumerate(p["options"]):
        n = len(votes.get(str(i), []))
        item = {"index": i, "text": opt, "count": n, "pct": round(100 * n / total) if total else 0}
        if p.get("public"):
            item["voters"] = sorted((names or {}).get(u, "Utente eliminato") for u in votes.get(str(i), []))
        results.append(item)
    return {
        "id": p["id"], "question": p["question"], "options": p["options"],
        "results": results, "total": total, "my_choice": my_choice,
        "closed": p.get("closed", False),
        "public": bool(p.get("public")),
        "author_name": p.get("author_name"),
        "created_at": p.get("created_at"),
    }


@api.get("/polls")
async def list_polls(user: dict = Depends(current_user)):
    names = await _class_names(user["class_id"])
    cursor = db.polls.find({"class_id": user["class_id"]}, {"_id": 0}).sort("created_at", -1)
    return {"polls": [_poll_public(p, user["id"], names) async for p in cursor]}


async def _class_names(class_id: Optional[str]) -> dict:
    cursor = db.users.find({"class_id": class_id}, {"_id": 0, "id": 1, "name": 1, "surname": 1})
    return {u["id"]: f"{u.get('name', '')} {u.get('surname', '')}".strip() async for u in cursor}


@api.post("/polls")
async def create_poll(body: PollIn, bg: BackgroundTasks, admin: dict = Depends(require_admin)):
    doc = {
        "id": new_id(),
        "class_id": admin["class_id"],
        "question": body.question.strip(),
        "options": [o.strip() for o in body.options if o.strip()],
        "votes": {},
        "closed": False,
        "public": body.public,
        "author_id": admin["id"],
        "author_name": f"{admin.get('name','')} {admin.get('surname','')}".strip(),
        "created_at": iso(now_utc()),
    }
    if len(doc["options"]) < 2:
        raise HTTPException(status_code=400, detail="Servono almeno 2 opzioni")
    await db.polls.insert_one(doc)
    bg.add_task(notify, admin["class_id"], "polls", "📊 Nuovo sondaggio", doc["question"], "/more/polls", exclude=admin["id"])
    return {"poll": _poll_public(doc, admin["id"], await _class_names(admin["class_id"]))}


@api.post("/polls/{pid}/vote")
async def vote_poll(pid: str, body: VoteIn, user: dict = Depends(current_user)):
    poll = await db.polls.find_one({"id": pid, "class_id": user["class_id"]})
    if not poll:
        raise HTTPException(status_code=404, detail="Sondaggio non trovato")
    if poll.get("closed"):
        raise HTTPException(status_code=400, detail="Sondaggio chiuso")
    if body.option_index < 0 or body.option_index >= len(poll["options"]):
        raise HTTPException(status_code=400, detail="Opzione non valida")
    # Remove user from all options, then add to selected one (single-choice)
    votes: dict = poll.get("votes") or {}
    for k in list(votes.keys()):
        votes[k] = [u for u in votes[k] if u != user["id"]]
    votes.setdefault(str(body.option_index), []).append(user["id"])
    await db.polls.update_one({"id": pid}, {"$set": {"votes": votes}})
    fresh = await db.polls.find_one({"id": pid}, {"_id": 0})
    return {"poll": _poll_public(fresh, user["id"], await _class_names(user["class_id"]))}


@api.post("/polls/{pid}/close")
async def close_poll(pid: str, admin: dict = Depends(require_admin)):
    r = await db.polls.update_one({"id": pid, "class_id": admin["class_id"]}, {"$set": {"closed": True}})
    if r.matched_count == 0:
        raise HTTPException(status_code=404, detail="Sondaggio non trovato")
    return {"ok": True}


@api.delete("/polls/{pid}")
async def delete_poll(pid: str, admin: dict = Depends(require_admin)):
    r = await db.polls.delete_one({"id": pid, "class_id": admin["class_id"]})
    await _log_admin(admin["id"], "poll.deleted", {"id": pid})
    return {"deleted": r.deleted_count}


# ---------------------------------------------------------------------------
# BACHECA (board) - mini-avvisi da tutti
# ---------------------------------------------------------------------------
class BoardIn(BaseModel):
    text: str = Field(min_length=1, max_length=280)
    color: Optional[str] = None  # sticky-note color hint


@api.get("/board")
async def list_board(user: dict = Depends(current_user)):
    cursor = db.board.find({"class_id": user["class_id"]}, {"_id": 0}).sort("created_at", -1).limit(100)
    return {"notes": [n async for n in cursor]}


@api.post("/board")
async def create_board(body: BoardIn, user: dict = Depends(current_user)):
    if user.get("muted"):
        raise HTTPException(status_code=403, detail="Sei stato silenziato")
    doc = {
        "id": new_id(),
        "class_id": user["class_id"],
        "text": body.text.strip(),
        "color": body.color,
        "author_id": user["id"],
        "author_name": f"{user.get('name','')} {user.get('surname','')}".strip(),
        "created_at": iso(now_utc()),
    }
    await db.board.insert_one(doc)
    doc.pop("_id", None)
    return {"note": doc}


@api.delete("/board/{nid}")
async def delete_board(nid: str, user: dict = Depends(current_user)):
    note = await db.board.find_one({"id": nid, "class_id": user["class_id"]})
    if not note:
        raise HTTPException(status_code=404, detail="Nota non trovata")
    if user["role"] != "ADMIN" and note["author_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="Non autorizzato")
    await db.board.delete_one({"id": nid})
    return {"deleted": 1}


# ---------------------------------------------------------------------------
# DOMANDE / PROPOSTE ANONIME (leggibili solo dai rappresentanti)
# ---------------------------------------------------------------------------
SUGGESTION_KINDS = ("domanda", "proposta")
SUGGESTION_IMPORTANCE = ("bassa", "normale", "alta", "urgente")
SUGGESTION_STATUS = ("nuova", "letta", "risolta")


class SuggestionIn(BaseModel):
    kind: str = "proposta"
    text: str = Field(min_length=1, max_length=1000)
    importance: str = "normale"


class SuggestionStatusIn(BaseModel):
    status: str


@api.post("/suggestions")
async def create_suggestion(body: SuggestionIn, bg: BackgroundTasks, user: dict = Depends(current_user)):
    """Anonima: non salviamo chi l'ha scritta, solo la classe."""
    if body.kind not in SUGGESTION_KINDS:
        raise HTTPException(status_code=400, detail="Tipo non valido")
    if body.importance not in SUGGESTION_IMPORTANCE:
        raise HTTPException(status_code=400, detail="Importanza non valida")
    doc = {
        "id": new_id(),
        "class_id": user["class_id"],
        "kind": body.kind,
        "text": body.text.strip(),
        "importance": body.importance,
        "status": "nuova",
        # solo la data (senza ora) per non rendere riconoscibile l'autore
        "created_at": now_utc().date().isoformat(),
    }
    await db.suggestions.insert_one(doc)
    what = "Nuova domanda anonima" if body.kind == "domanda" else "Nuova proposta anonima"
    urgent = " (urgente)" if body.importance == "urgente" else ""
    # anonymous: no author in the text, and the author is not excluded (an admin writing one gets it too)
    bg.add_task(notify, user["class_id"], "suggestions", f"🙋 {what}{urgent}", body.text.strip()[:120], "/more/suggestions", only_admins=True)
    return {"ok": True}


@api.get("/suggestions")
async def list_suggestions(admin: dict = Depends(require_admin)):
    cursor = db.suggestions.find({"class_id": admin["class_id"]}, {"_id": 0}).sort("created_at", -1)
    return {"suggestions": [s async for s in cursor]}


@api.post("/suggestions/{sid}/status")
async def set_suggestion_status(sid: str, body: SuggestionStatusIn, admin: dict = Depends(require_admin)):
    if body.status not in SUGGESTION_STATUS:
        raise HTTPException(status_code=400, detail="Stato non valido")
    r = await db.suggestions.update_one({"id": sid, "class_id": admin["class_id"]}, {"$set": {"status": body.status}})
    if r.matched_count == 0:
        raise HTTPException(status_code=404, detail="Non trovata")
    return {"ok": True}


@api.delete("/suggestions/{sid}")
async def delete_suggestion(sid: str, admin: dict = Depends(require_admin)):
    r = await db.suggestions.delete_one({"id": sid, "class_id": admin["class_id"]})
    return {"deleted": r.deleted_count}


# ---------------------------------------------------------------------------
# ADMIN LOG
# ---------------------------------------------------------------------------
async def _log_admin(user_id: str, action: str, meta: dict) -> None:
    await db.admin_log.insert_one({
        "id": new_id(),
        "user_id": user_id,
        "action": action,
        "meta": meta,
        "at": iso(now_utc()),
    })


@api.get("/admin/log")
async def get_log(_admin: dict = Depends(require_admin)):
    cursor = db.admin_log.find({}, {"_id": 0}).sort("at", -1).limit(200)
    return {"log": [x async for x in cursor]}


@api.get("/admin/dashboard")
async def dashboard(admin: dict = Depends(require_admin)):
    cid = admin["class_id"]
    users = await db.users.count_documents({"class_id": cid})
    notes = await db.notes.count_documents({"class_id": cid})
    events = await db.events.count_documents({"class_id": cid})
    ann = await db.announcements.count_documents({"class_id": cid})
    msgs = await db.messages.count_documents({"class_id": cid})
    muted = await db.users.count_documents({"class_id": cid, "muted": True})
    sugg_new = await db.suggestions.count_documents({"class_id": cid, "status": "nuova"})
    return {"users": users, "notes": notes, "events": events, "announcements": ann, "messages": msgs, "muted": muted, "suggestions_new": sugg_new}


# ---------------------------------------------------------------------------
# FILE UPLOAD / DOWNLOAD via Emergent Object Storage
# ---------------------------------------------------------------------------
@api.post("/upload")
async def upload_file(file: UploadFile = File(...), user: dict = Depends(current_user)):
    data = await file.read()
    content_type = file.content_type or "application/octet-stream"
    limit_mb = MAX_VIDEO_MB if content_type.startswith(("video/", "audio/")) else MAX_UPLOAD_MB
    if len(data) > limit_mb * 1024 * 1024:
        raise HTTPException(status_code=413, detail=f"File troppo grande (max {limit_mb}MB)")
    if not data:
        raise HTTPException(status_code=400, detail="File vuoto")
    ext = (file.filename or "").rsplit(".", 1)[-1].lower() if "." in (file.filename or "") else "bin"
    ext = re.sub(r"[^a-z0-9]", "", ext)[:10] or "bin"
    base = f"{APP_NAME}/uploads/{user['id']}/{new_id()}"
    path = f"{base}.{ext}"
    url = None
    try:
        if USE_CLOUDINARY:
            # images/videos: Cloudinary adds the extension itself; other files keep it in the name
            public_id = path if _cloudinary_resource_type(content_type) == "raw" else base
            url = await run_in_threadpool(_cloudinary_put_sync, public_id, data, file.filename, content_type)
            stored_path = path
        elif USE_EMERGENT_STORAGE:
            result = await run_in_threadpool(_put_sync, path, data, content_type)
            stored_path = result["path"]
        else:
            await gridfs.upload_from_stream(path, data, metadata={"content_type": content_type})
            stored_path = path
    except Exception as e:
        log.exception("upload failed")
        raise HTTPException(status_code=500, detail=f"Upload fallito: {e}")
    await db.files.insert_one({
        "path": stored_path,
        "url": url,  # Cloudinary address (None when the file is in the database)
        "owner_id": user["id"],
        "class_id": user["class_id"],
        "name": file.filename,
        "type": content_type,
        "size": len(data),
        "created_at": iso(now_utc()),
    })
    return {"path": stored_path, "name": file.filename, "type": content_type, "size": len(data)}


@api.get("/files/{path:path}")
async def download_file(path: str, token: Optional[str] = Query(None), creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer)):
    # accept either Bearer header or ?token= for <img> on web
    raw_token = None
    if creds:
        raw_token = creds.credentials
    elif token:
        raw_token = token
    if not raw_token:
        raise HTTPException(status_code=401, detail="Missing auth")
    claims = decode_access_token(raw_token)
    # Use the class saved on the account, not the token's (it can be older than the class's creation)
    viewer = await db.users.find_one({"id": claims.get("sub")}, {"_id": 0, "class_id": 1, "disabled": 1})
    if not viewer or viewer.get("disabled"):
        raise HTTPException(status_code=401, detail="User not found or disabled")
    file_doc = await db.files.find_one({"path": path})
    if not file_doc:
        raise HTTPException(status_code=404, detail="File non trovato")
    if file_doc.get("class_id") and file_doc["class_id"] != viewer.get("class_id"):
        raise HTTPException(status_code=403, detail="Non autorizzato")
    if file_doc.get("url"):
        # File on Cloudinary: after the permission check, send the browser straight there (fast CDN)
        return RedirectResponse(file_doc["url"], status_code=307)
    try:
        if USE_EMERGENT_STORAGE:
            content, ct = await run_in_threadpool(_get_sync, path)
        else:
            stream = await gridfs.open_download_stream_by_name(path)
            content = await stream.read()
            ct = file_doc.get("type") or "application/octet-stream"
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Download fallito: {e}")
    name = (file_doc.get("name") or path.rsplit("/", 1)[-1]).replace('"', "")
    disposition = "inline" if ct.startswith(("image/", "video/", "audio/")) or ct == "application/pdf" else "attachment"
    ascii_name = name.encode("ascii", "ignore").decode() or "file"
    return Response(content=content, media_type=ct, headers={
        "Content-Disposition": f"{disposition}; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}",
    })


# ---------------------------------------------------------------------------
# PUSH NOTIFICATIONS (Web Push: installed app on iPhone/Android, no store needed)
# ---------------------------------------------------------------------------
NOTIFY_KINDS = ("critical", "polls", "announcements", "chat", "suggestions")
NOTIFY_DEFAULTS = {"critical": True, "polls": True, "announcements": True, "chat": False, "suggestions": True}
# Contact sent to the push services (Apple/Google). The app's address is enough: no personal email.
VAPID_SUBJECT = os.environ.get("VAPID_SUBJECT", "https://classapp-efw9.onrender.com")
_vapid_cache: dict = {}

_IT_MONTHS = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"]


def _it_date(d: str) -> str:
    try:
        y, m, dd = (int(x) for x in d.split("-"))
        return f"{dd} {_IT_MONTHS[m - 1]}"
    except Exception:
        return d


async def _vapid() -> dict:
    """VAPID keys: from env if set, else generated once and kept in the database (no setup needed)."""
    if _vapid_cache:
        return _vapid_cache
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    pem = (os.environ.get("VAPID_PRIVATE_KEY") or "").replace("\\n", "\n").strip()
    if not pem:
        new_pem = ec.generate_private_key(ec.SECP256R1()).private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
        # $setOnInsert: if two requests race, both end up with the same stored key
        await db.meta.update_one({"_id": "vapid"}, {"$setOnInsert": {"pem": new_pem}}, upsert=True)
        pem = (await db.meta.find_one({"_id": "vapid"}))["pem"]
    key = serialization.load_pem_private_key(pem.encode(), password=None)
    raw = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    import base64
    _vapid_cache.update(pem=pem, public_key=base64.urlsafe_b64encode(raw).decode().rstrip("="))
    return _vapid_cache


def _send_push_sync(sub: dict, payload: str, pem: str) -> int:
    """Sends one notification. Returns the HTTP status (410/404 = subscription expired)."""
    from py_vapid import Vapid
    from pywebpush import WebPushException, webpush
    try:
        webpush(
            subscription_info={"endpoint": sub["endpoint"], "keys": sub["keys"]},
            data=payload,
            vapid_private_key=Vapid.from_pem(pem.encode()),
            vapid_claims={"sub": VAPID_SUBJECT},
            ttl=60 * 60 * 24,
            timeout=15,
        )
        return 201
    except WebPushException as e:
        return getattr(e.response, "status_code", 0) or 0
    except Exception:
        log.exception("push failed")
        return 0


async def notify(class_id: Optional[str], kind: str, title: str, body: str, url: str = "/",
                 exclude: Optional[str] = None, only_admins: bool = False, tag: Optional[str] = None) -> int:
    """Sends a push to everyone in the class who has `kind` switched on. Returns how many were sent."""
    if not class_id:
        return 0
    filt: dict = {"class_id": class_id, "disabled": {"$ne": True}}
    if only_admins:
        filt["role"] = "ADMIN"
    users = [u async for u in db.users.find(filt, {"_id": 0, "id": 1, "notify": 1})]
    wanted = [u["id"] for u in users
              if u["id"] != exclude and {**NOTIFY_DEFAULTS, **(u.get("notify") or {})}.get(kind)]
    if not wanted:
        return 0
    subs = [s async for s in db.push_subs.find({"user_id": {"$in": wanted}}, {"_id": 0})]
    if not subs:
        return 0
    import json as _json
    payload = _json.dumps({"title": title, "body": body, "url": url, "tag": tag or kind})
    pem = (await _vapid())["pem"]
    sent = 0
    for sub in subs:
        code = await run_in_threadpool(_send_push_sync, sub, payload, pem)
        if code in (404, 410):
            await db.push_subs.delete_one({"endpoint": sub["endpoint"]})
        elif 200 <= code < 300:
            sent += 1
    return sent


class PushKeysIn(BaseModel):
    p256dh: str
    auth: str


class PushSubIn(BaseModel):
    endpoint: str = Field(min_length=10, max_length=1000)
    keys: PushKeysIn


class PushUnsubIn(BaseModel):
    endpoint: str


class NotifyPrefsIn(BaseModel):
    critical: Optional[bool] = None
    polls: Optional[bool] = None
    announcements: Optional[bool] = None
    chat: Optional[bool] = None
    suggestions: Optional[bool] = None


@api.get("/push/key")
async def push_key(_user: dict = Depends(current_user)):
    return {"public_key": (await _vapid())["public_key"]}


@api.post("/push/subscribe")
async def push_subscribe(body: PushSubIn, user: dict = Depends(current_user)):
    if not body.endpoint.startswith("https://"):
        raise HTTPException(status_code=400, detail="Iscrizione non valida")
    await db.push_subs.update_one(
        {"endpoint": body.endpoint},
        {"$set": {"endpoint": body.endpoint, "keys": body.keys.dict(), "user_id": user["id"],
                  "class_id": user["class_id"], "updated_at": iso(now_utc())}},
        upsert=True,
    )
    return {"ok": True}


@api.post("/push/unsubscribe")
async def push_unsubscribe(body: PushUnsubIn, user: dict = Depends(current_user)):
    await db.push_subs.delete_one({"endpoint": body.endpoint, "user_id": user["id"]})
    return {"ok": True}


@api.get("/push/prefs")
async def get_notify_prefs(user: dict = Depends(current_user)):
    doc = await db.users.find_one({"id": user["id"]}, {"_id": 0, "notify": 1})
    devices = await db.push_subs.count_documents({"user_id": user["id"]})
    return {"prefs": {**NOTIFY_DEFAULTS, **((doc or {}).get("notify") or {})}, "devices": devices}


@api.put("/push/prefs")
async def set_notify_prefs(body: NotifyPrefsIn, user: dict = Depends(current_user)):
    upd = {f"notify.{k}": v for k, v in body.dict().items() if v is not None}
    if upd:
        await db.users.update_one({"id": user["id"]}, {"$set": upd})
    return await get_notify_prefs(user)


@api.post("/push/test")
async def push_test(user: dict = Depends(current_user)):
    """Sends a test notification to your own devices."""
    subs = [s async for s in db.push_subs.find({"user_id": user["id"]}, {"_id": 0})]
    if not subs:
        raise HTTPException(status_code=400, detail="Notifiche non attive su questo account")
    import json as _json
    payload = _json.dumps({"title": "🔔 ClassApp", "body": "Le notifiche funzionano!", "url": "/home", "tag": "test"})
    pem = (await _vapid())["pem"]
    sent = 0
    for sub in subs:
        code = await run_in_threadpool(_send_push_sync, sub, payload, pem)
        if code in (404, 410):
            await db.push_subs.delete_one({"endpoint": sub["endpoint"]})
        elif 200 <= code < 300:
            sent += 1
    return {"sent": sent}


# ---------------------------------------------------------------------------
# ESTRATTORE CASUALE (solo rappresentanti)
# ---------------------------------------------------------------------------
_rng = secrets.SystemRandom()  # cryptographic randomness from the operating system: not predictable


class DrawIn(BaseModel):
    source: str = "numbers"        # numbers | names
    mode: str = "pick"             # pick (one or more) | groups
    min: int = 1
    max: int = 10
    count: int = 1                 # how many to pick
    unique: bool = True            # numbers: no repeats
    user_ids: Optional[List[str]] = None   # names: only these people (e.g. without absentees)
    group_by: str = "count"        # count = how many groups | size = people/numbers per group
    group_value: int = 2


def _split(pool: list, by: str, value: int) -> list:
    _rng.shuffle(pool)
    if by == "size":
        return [pool[i:i + value] for i in range(0, len(pool), value)]
    groups: list = [[] for _ in range(value)]
    for i, x in enumerate(pool):
        groups[i % value].append(x)
    return groups


@api.post("/draw")
async def draw(body: DrawIn, admin: dict = Depends(require_admin)):
    if body.source not in ("numbers", "names") or body.mode not in ("pick", "groups") or body.group_by not in ("count", "size"):
        raise HTTPException(status_code=400, detail="Parametri non validi")
    if body.source == "numbers":
        if body.min > body.max:
            raise HTTPException(status_code=400, detail="Il minimo deve essere minore o uguale al massimo")
        span = body.max - body.min + 1
        if abs(body.min) > 10**9 or abs(body.max) > 10**9:
            raise HTTPException(status_code=400, detail="Numeri troppo grandi")
        if body.mode == "groups" and span > 1000:
            raise HTTPException(status_code=400, detail="Per i gruppi l'intervallo può contenere al massimo 1000 numeri")
        pool: list = list(range(body.min, body.max + 1)) if body.mode == "groups" else []
        label = f"Numeri da {body.min} a {body.max}"
    else:
        filt: dict = {"class_id": admin["class_id"], "disabled": {"$ne": True}}
        if body.user_ids is not None:
            filt["id"] = {"$in": body.user_ids}
        people = [u async for u in db.users.find(filt, {"_id": 0, "name": 1, "surname": 1})]
        pool = [f"{u.get('name', '')} {u.get('surname', '')}".strip() for u in people]
        span = len(pool)
        if span == 0:
            raise HTTPException(status_code=400, detail="Nessun nome da estrarre")
        label = f"Nomi della classe ({span})"

    if body.mode == "pick":
        if body.count < 1 or body.count > 1000:
            raise HTTPException(status_code=400, detail="Puoi estrarre da 1 a 1000 elementi")
        unique = body.unique or body.source == "names"
        if unique and body.count > span:
            raise HTTPException(status_code=400, detail=f"Puoi estrarne al massimo {span} senza ripetizioni")
        if body.source == "names":
            items = _rng.sample(pool, body.count)
        elif unique:
            items = _rng.sample(range(body.min, body.max + 1), body.count)
        else:
            items = [_rng.randint(body.min, body.max) for _ in range(body.count)]
        result: dict = {"items": items}
        summary = f"{label}: estratti {body.count}" + ("" if unique else " (con ripetizioni)")
    else:
        v = body.group_value
        if v < 1 or v > span:
            raise HTTPException(status_code=400, detail=f"Valore dei gruppi non valido (da 1 a {span})")
        result = {"groups": _split(pool, body.group_by, v)}
        summary = f"{label}: " + (f"{v} gruppi" if body.group_by == "count" else f"gruppi da {v}")

    doc = {
        "id": new_id(), "class_id": admin["class_id"],
        "by": f"{admin.get('name', '')} {admin.get('surname', '')}".strip(),
        "summary": summary, "source": body.source, "mode": body.mode, **result,
        "created_at": iso(now_utc()),
    }
    await db.draws.insert_one(doc)
    doc.pop("_id", None)
    return {"draw": doc}


@api.get("/draws")
async def list_draws(admin: dict = Depends(require_admin)):
    cursor = db.draws.find({"class_id": admin["class_id"]}, {"_id": 0}).sort("created_at", -1).limit(20)
    return {"draws": [d async for d in cursor]}


# ---------------------------------------------------------------------------
# Mount + CORS
# ---------------------------------------------------------------------------
app.include_router(api)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("shutdown")
async def shutdown() -> None:
    client.close()
