"""ClassSync backend test suite, self-contained.

Runs the real server.py against an in-memory MongoDB (mongomock-motor):
no external database, no network.

    cd backend
    python3 -m venv .venv && . .venv/bin/activate
    pip install -r requirements-dev.txt
    pytest -q
"""
import json
import os
import sys
from pathlib import Path

import pytest

os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "classsync_test")
os.environ.setdefault("JWT_SECRET", "test-secret")
os.environ["ADMIN_CODE"] = "RAPPR-TEST"
os.environ["MAX_ADMINS"] = "2"
os.environ.pop("EMERGENT_LLM_KEY", None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import server  # noqa: E402


class FakeGridFS:
    """In-memory GridFS replacement (mongomock does not provide GridFS for motor)."""

    def __init__(self):
        self.files = {}

    async def upload_from_stream(self, name, data, metadata=None):
        self.files[name] = bytes(data)

    async def open_download_stream_by_name(self, name):
        data = self.files[name]

        class _S:
            async def read(self_inner):
                return data

        return _S()


@pytest.fixture()
def client():
    server.db = AsyncMongoMockClient()["classsync_test"]
    server.gridfs = FakeGridFS()
    with TestClient(server.app) as c:
        yield c


def reg(c, username, code, name="Mario", surname="Rossi", pw="password1"):
    return c.post("/api/auth/register", json={"name": name, "surname": surname, "username": username, "password": pw, "invite_code": code})


def h(tok):
    return {"Authorization": f"Bearer {tok}"}


def setup_class(c):
    """Rappresentante 1 crea la classe, ritorna (token_admin, invite_code)."""
    r = reg(c, "rappr1", "rappr-test")  # codice non sensibile alle maiuscole
    assert r.status_code == 200, r.text
    assert r.json()["user"]["role"] == "ADMIN"
    tok = r.json()["access_token"]
    r = c.post("/api/class/setup", json={"name": "4B"}, headers=h(tok))
    assert r.status_code == 200, r.text
    return r.json()["access_token"], r.json()["invite_code"]


# --------------------------------------------------------------------------- auth / ruoli
def test_cannot_register_without_class_or_admin_code(client):
    assert reg(client, "aaa1", "").status_code == 400
    assert reg(client, "aaa1", "ABCDEF").status_code == 400


def test_admin_code_and_class_setup(client):
    admin_tok, invite = setup_class(client)
    me = client.get("/api/auth/me", headers=h(admin_tok)).json()["user"]
    assert me["role"] == "ADMIN" and me["class_id"]
    # Lo studente entra con il codice classe
    r = reg(client, "stud1", invite.lower())
    assert r.status_code == 200 and r.json()["user"]["role"] == "STUDENTE"
    assert r.json()["user"]["class_id"] == me["class_id"]
    # Codice classe visibile all'admin, non allo studente
    inv = client.get("/api/class/invite", headers=h(admin_tok)).json()
    assert inv["invite_code"] == invite and inv["admins"] == 1 and inv["max_admins"] == 2
    assert client.get("/api/class/invite", headers=h(r.json()["access_token"])).status_code == 403
    # Il codice non trapela da bootstrap
    assert "invite_code" not in (client.get("/api/bootstrap").json()["class"] or {})


def test_max_two_admins_and_claim(client):
    admin_tok, invite = setup_class(client)
    r2 = reg(client, "rappr2", "RAPPR-TEST")
    assert r2.status_code == 200 and r2.json()["user"]["role"] == "ADMIN"
    assert r2.json()["user"]["class_id"]  # entra direttamente nella classe esistente
    assert reg(client, "rappr3", "RAPPR-TEST").status_code == 409
    # claim-admin bloccato perché già 2
    s = reg(client, "stud", invite).json()["access_token"]
    assert client.post("/api/auth/claim-admin", json={"code": "RAPPR-TEST"}, headers=h(s)).status_code == 409


def test_claim_admin_from_student(client):
    admin_tok, invite = setup_class(client)
    s = reg(client, "stud", invite).json()["access_token"]
    assert client.post("/api/auth/claim-admin", json={"code": "SBAGLIATO"}, headers=h(s)).status_code == 400
    r = client.post("/api/auth/claim-admin", json={"code": "rappr-test"}, headers=h(s))
    assert r.status_code == 200 and r.json()["user"]["role"] == "ADMIN"


def test_student_cannot_setup_class(client):
    admin_tok, invite = setup_class(client)
    s = reg(client, "stud", invite).json()["access_token"]
    assert client.post("/api/class/setup", json={"name": "X"}, headers=h(s)).status_code in (403, 409)


def test_login(client):
    setup_class(client)
    assert client.post("/api/auth/login", json={"username": "rappr1", "password": "password1"}).status_code == 200
    assert client.post("/api/auth/login", json={"username": "rappr1", "password": "sbagliata"}).status_code == 401


# --------------------------------------------------------------------------- eventi
def test_events_everyone_and_importance(client):
    admin_tok, invite = setup_class(client)
    s = reg(client, "stud", invite).json()["access_token"]
    s2 = reg(client, "stud2", invite).json()["access_token"]
    ev = {"title": "Verifica", "type": "verifica", "date": "2026-12-20", "importance": "alta"}
    r = client.post("/api/events", json=ev, headers=h(s))
    assert r.status_code == 200 and r.json()["event"]["importance"] == "alta"
    eid = r.json()["event"]["id"]
    # Studente non può mettere "critica"
    assert client.post("/api/events", json={**ev, "importance": "critica"}, headers=h(s)).status_code == 403
    assert client.post("/api/events", json={**ev, "importance": "boh"}, headers=h(s)).status_code == 400
    # Admin sì
    r = client.post("/api/events", json={**ev, "importance": "critica"}, headers=h(admin_tok))
    assert r.status_code == 200 and r.json()["event"]["importance"] == "critica"
    # Altro studente non può cancellare l'evento non suo, l'autore sì
    assert client.delete(f"/api/events/{eid}", headers=h(s2)).status_code == 403
    assert client.delete(f"/api/events/{eid}", headers=h(s)).status_code == 200
    # Admin cancella qualunque evento
    crit = client.get("/api/events", headers=h(s)).json()["events"][0]["id"]
    assert client.delete(f"/api/events/{crit}", headers=h(admin_tok)).status_code == 200


# --------------------------------------------------------------------------- file / materiale / chat
def test_upload_note_with_attachments_and_download(client):
    admin_tok, invite = setup_class(client)
    s = reg(client, "stud", invite).json()["access_token"]
    r = client.post("/api/upload", files={"file": ("foto.png", b"\x89PNGdata", "image/png")}, headers=h(s))
    assert r.status_code == 200, r.text
    att = r.json()
    assert att["name"] == "foto.png" and att["type"] == "image/png" and att["size"] == 8
    subj = client.get("/api/subjects", headers=h(s)).json()["subjects"][0]["id"]
    r = client.post("/api/notes", json={"subject_id": subj, "title": "Appunti", "attachments": [att]}, headers=h(s))
    assert r.status_code == 200 and r.json()["note"]["attachments"][0]["path"] == att["path"]
    # Download con token in query (per <img> su web)
    d = client.get(f"/api/files/{att['path']}?token={s}")
    assert d.status_code == 200 and d.content == b"\x89PNGdata" and d.headers["content-type"].startswith("image/png")
    assert client.get(f"/api/files/{att['path']}").status_code == 401


def test_chat_attachments(client):
    admin_tok, invite = setup_class(client)
    s = reg(client, "stud", invite).json()["access_token"]
    att = client.post("/api/upload", files={"file": ("doc.pdf", b"%PDF-1", "application/pdf")}, headers=h(s)).json()
    assert client.post("/api/messages", json={"text": ""}, headers=h(s)).status_code == 400
    r = client.post("/api/messages", json={"text": "", "attachments": [att]}, headers=h(s))
    assert r.status_code == 200 and r.json()["message"]["attachments"][0]["name"] == "doc.pdf"
    msgs = client.get("/api/messages", headers=h(admin_tok)).json()["messages"]
    assert msgs[-1]["attachments"][0]["path"] == att["path"]


# --------------------------------------------------------------------------- proposte anonime
def test_anonymous_suggestions(client):
    admin_tok, invite = setup_class(client)
    s = reg(client, "stud", invite).json()["access_token"]
    r = client.post("/api/suggestions", json={"kind": "proposta", "text": "Gita a Roma", "importance": "urgente"}, headers=h(s))
    assert r.status_code == 200
    assert client.post("/api/suggestions", json={"kind": "x", "text": "a"}, headers=h(s)).status_code == 400
    assert client.post("/api/suggestions", json={"kind": "domanda", "text": "a", "importance": "max"}, headers=h(s)).status_code == 400
    # Lo studente non può leggerle
    assert client.get("/api/suggestions", headers=h(s)).status_code == 403
    items = client.get("/api/suggestions", headers=h(admin_tok)).json()["suggestions"]
    assert len(items) == 1
    it = items[0]
    assert it["importance"] == "urgente" and it["status"] == "nuova"
    # Anonimato: nessun riferimento all'autore
    assert not any(k in it for k in ("author_id", "author_name", "user_id"))
    assert client.get("/api/admin/dashboard", headers=h(admin_tok)).json()["suggestions_new"] == 1
    assert client.post(f"/api/suggestions/{it['id']}/status", json={"status": "risolta"}, headers=h(admin_tok)).status_code == 200
    assert client.delete(f"/api/suggestions/{it['id']}", headers=h(admin_tok)).json()["deleted"] == 1


# --------------------------------------------------------------------------- sondaggi
def test_polls_vote(client):
    admin_tok, invite = setup_class(client)
    s = reg(client, "stud", invite).json()["access_token"]
    p = client.post("/api/polls", json={"question": "Dove?", "options": ["A", "B"]}, headers=h(admin_tok)).json()["poll"]
    assert client.get("/api/polls", headers=h(s)).json()["polls"][0]["my_choice"] is None
    r = client.post(f"/api/polls/{p['id']}/vote", json={"option_index": 1}, headers=h(s))
    assert r.json()["poll"]["my_choice"] == 1 and r.json()["poll"]["results"][1]["pct"] == 100


# --------------------------------------------------------------------------- regression for bugs found in review
def test_non_ascii_code_does_not_crash(client):
    # compare_digest on non-ASCII str used to raise TypeError -> 500
    assert reg(client, "acc", "CODICEÈ").status_code == 400


def test_search_with_special_characters(client):
    admin_tok, invite = setup_class(client)
    subj = client.get("/api/subjects", headers=h(admin_tok)).json()["subjects"][0]["id"]
    client.post("/api/notes", json={"subject_id": subj, "title": "Esercizi c++ (parte 1)"}, headers=h(admin_tok))
    for q in ["c++", "(parte", "[", "*"]:
        r = client.get("/api/notes", params={"q": q}, headers=h(admin_tok))
        assert r.status_code == 200, q
    assert len(client.get("/api/notes", params={"q": "c++"}, headers=h(admin_tok)).json()["notes"]) == 1


def test_chat_returns_latest_messages(client):
    admin_tok, invite = setup_class(client)
    for i in range(205):
        client.post("/api/messages", json={"text": f"m{i:03d}"}, headers=h(admin_tok))
    msgs = client.get("/api/messages", headers=h(admin_tok)).json()["messages"]
    assert len(msgs) == 200
    assert msgs[-1]["text"] == "m204" and msgs[0]["text"] == "m005"  # the latest ones, in order


def test_second_admin_registered_before_class_sees_files(client):
    r1 = reg(client, "rappr1", "RAPPR-TEST").json()["access_token"]
    r2 = reg(client, "rappr2", "RAPPR-TEST").json()["access_token"]  # token without class
    new_tok = client.post("/api/class/setup", json={"name": "4B"}, headers=h(r1)).json()["access_token"]
    # The second one tries to create the class too: refused, but they're already in
    assert client.post("/api/class/setup", json={"name": "X"}, headers=h(r2)).status_code == 409
    assert client.get("/api/auth/me", headers=h(r2)).json()["user"]["class_id"]
    att = client.post("/api/upload", files={"file": ("a.png", b"img", "image/png")}, headers=h(new_tok)).json()
    # with the OLD token (class_id None) the file must open anyway
    assert client.get(f"/api/files/{att['path']}?token={r2}").status_code == 200


def test_validation_error_shape(client):
    # the app turns these errors into readable messages: the shape must stay the same
    r = reg(client, "ab", "RAPPR-TEST", pw="123")
    assert r.status_code == 422 and isinstance(r.json()["detail"], list)


# --------------------------------------------------------------------------- Cloudinary (simulated: no network)
def test_cloudinary_upload_and_redirect(client, monkeypatch):
    import hashlib
    calls = []

    class FakeResp:
        status_code = 200
        def __init__(self, url): self._url = url
        def json(self): return {"secure_url": self._url}

    def fake_post(url, data=None, files=None, timeout=None):
        calls.append((url, data, files))
        return FakeResp(f"https://res.cloudinary.com/demo/{data['public_id']}")

    monkeypatch.setattr(server, "CLOUDINARY_URL", "cloudinary://KEY123:SECRET456@democloud")
    monkeypatch.setattr(server, "USE_CLOUDINARY", True)
    monkeypatch.setattr(server.requests, "post", fake_post)
    admin_tok, _ = setup_class(client)

    img = client.post("/api/upload", files={"file": ("foto.jpg", b"JPEGDATA", "image/jpeg")}, headers=h(admin_tok)).json()
    pdf = client.post("/api/upload", files={"file": ("compito.pdf", b"%PDF-1.4", "application/pdf")}, headers=h(admin_tok)).json()

    (u1, d1, f1), (u2, d2, _) = calls
    assert u1 == "https://api.cloudinary.com/v1_1/democloud/image/upload"
    assert u2 == "https://api.cloudinary.com/v1_1/democloud/raw/upload"
    assert d1["api_key"] == "KEY123" and not d1["public_id"].endswith(".jpg")
    assert d2["public_id"].endswith(".pdf")
    expected = hashlib.sha1(f"public_id={d1['public_id']}&timestamp={d1['timestamp']}SECRET456".encode()).hexdigest()
    assert d1["signature"] == expected
    assert f1["file"][1] == b"JPEGDATA"

    r = client.get(f"/api/files/{img['path']}?token={admin_tok}", follow_redirects=False)
    assert r.status_code == 307 and r.headers["location"].startswith("https://res.cloudinary.com/demo/")
    assert client.get(f"/api/files/{pdf['path']}", follow_redirects=False).status_code == 401  # still protected


def test_upload_size_limits(client, monkeypatch):
    monkeypatch.setattr(server, "MAX_UPLOAD_MB", 1)
    monkeypatch.setattr(server, "MAX_VIDEO_MB", 2)
    admin_tok, _ = setup_class(client)
    mb = 1024 * 1024
    up = lambda name, data, ct: client.post("/api/upload", files={"file": (name, data, ct)}, headers=h(admin_tok)).status_code
    assert up("big.jpg", b"x" * (mb + 10), "image/jpeg") == 413
    assert up("ok.mp4", b"x" * (mb + 10), "video/mp4") == 200
    assert up("big.mp4", b"x" * (2 * mb + 10), "video/mp4") == 413
    assert up("empty.txt", b"", "text/plain") == 400


# --------------------------------------------------------------------------- open polls
def _class_with_student(client):
    admin_tok, invite = setup_class(client)
    st = reg(client, "giulia", invite, name="Giulia", surname="Verdi").json()["access_token"]
    return admin_tok, st


def test_public_poll_shows_who_voted_what(client):
    admin_tok, st = _class_with_student(client)
    pub = client.post("/api/polls", json={"question": "Gita?", "options": ["Roma", "Napoli"], "public": True}, headers=h(admin_tok)).json()["poll"]
    anon = client.post("/api/polls", json={"question": "Prof?", "options": ["A", "B"]}, headers=h(admin_tok)).json()["poll"]
    assert pub["public"] is True and anon["public"] is False
    client.post(f"/api/polls/{pub['id']}/vote", json={"option_index": 0}, headers=h(st))
    r = client.post(f"/api/polls/{pub['id']}/vote", json={"option_index": 1}, headers=h(admin_tok)).json()["poll"]
    assert r["results"][0]["voters"] == ["Giulia Verdi"] and r["results"][1]["voters"] == ["Mario Rossi"]
    client.post(f"/api/polls/{anon['id']}/vote", json={"option_index": 0}, headers=h(st))
    polls = {p["id"]: p for p in client.get("/api/polls", headers=h(st)).json()["polls"]}
    assert polls[pub["id"]]["results"][0]["voters"] == ["Giulia Verdi"]          # visible to everyone
    assert all("voters" not in r for r in polls[anon["id"]]["results"])           # anonymous: never names
    # changing vote moves the name
    client.post(f"/api/polls/{pub['id']}/vote", json={"option_index": 1}, headers=h(st))
    p = {p["id"]: p for p in client.get("/api/polls", headers=h(st)).json()["polls"]}[pub["id"]]
    assert p["results"][0]["voters"] == [] and p["results"][1]["voters"] == ["Giulia Verdi", "Mario Rossi"]


# --------------------------------------------------------------------------- push notifications
def _fake_sub(n=1):
    return {"endpoint": f"https://push.example.com/sub/{n}", "keys": {"p256dh": "BPk", "auth": "xyz"}}


def test_push_subscribe_prefs_and_who_gets_what(client, monkeypatch):
    sent = []
    monkeypatch.setattr(server, "_send_push_sync", lambda sub, payload, pem: sent.append((sub["endpoint"], json.loads(payload))) or 201)
    admin_tok, st = _class_with_student(client)
    key = client.get("/api/push/key", headers=h(st)).json()["public_key"]
    assert len(key) > 80 and key == client.get("/api/push/key", headers=h(admin_tok)).json()["public_key"]  # stable
    client.post("/api/push/subscribe", json=_fake_sub(1), headers=h(admin_tok))
    client.post("/api/push/subscribe", json=_fake_sub(2), headers=h(st))
    prefs = client.get("/api/push/prefs", headers=h(st)).json()
    assert prefs["devices"] == 1 and prefs["prefs"]["chat"] is False and prefs["prefs"]["polls"] is True

    # new poll by admin -> only the student is notified (not the author)
    client.post("/api/polls", json={"question": "Gita?", "options": ["Roma", "Napoli"]}, headers=h(admin_tok))
    assert [(e, p["title"]) for e, p in sent] == [("https://push.example.com/sub/2", "📊 Nuovo sondaggio")]
    sent.clear()
    # chat is off by default; student switches it on
    client.post("/api/messages", json={"text": "ciao"}, headers=h(admin_tok))
    assert sent == []
    client.put("/api/push/prefs", json={"chat": True}, headers=h(st))
    client.post("/api/messages", json={"text": "ciao"}, headers=h(admin_tok))
    assert sent[0][1]["title"] == "💬 Mario Rossi" and sent[0][1]["url"] == "/chat"
    sent.clear()
    # anonymous proposal -> only admins, and no name in it
    client.post("/api/suggestions", json={"kind": "proposta", "text": "Gita a Roma", "importance": "urgente"}, headers=h(st))
    assert [e for e, _ in sent] == ["https://push.example.com/sub/1"]
    assert "Giulia" not in json.dumps(sent[0][1]) and "urgente" in sent[0][1]["title"]
    sent.clear()
    # critical event by admin -> student; normal event -> nobody
    client.post("/api/events", json={"title": "Sciopero", "type": "evento", "date": "2026-12-16", "importance": "critica"}, headers=h(admin_tok))
    client.post("/api/events", json={"title": "Verifica", "type": "verifica", "date": "2026-12-17"}, headers=h(admin_tok))
    assert len(sent) == 1 and sent[0][1]["body"] == "Sciopero · 16 dic"
    sent.clear()
    client.post("/api/announcements", json={"title": "Uscita", "body": "Alle 12", "important": True}, headers=h(admin_tok))
    assert sent[0][1]["title"] == "❗ Uscita"
    sent.clear()
    # student switches polls off
    client.put("/api/push/prefs", json={"polls": False}, headers=h(st))
    client.post("/api/polls", json={"question": "X?", "options": ["a", "b"]}, headers=h(admin_tok))
    assert sent == []


def test_expired_subscription_is_removed(client, monkeypatch):
    monkeypatch.setattr(server, "_send_push_sync", lambda sub, payload, pem: 410)
    admin_tok, st = _class_with_student(client)
    client.post("/api/push/subscribe", json=_fake_sub(9), headers=h(st))
    client.post("/api/polls", json={"question": "X?", "options": ["a", "b"]}, headers=h(admin_tok))
    assert client.get("/api/push/prefs", headers=h(st)).json()["devices"] == 0


def test_push_real_encryption(client, monkeypatch):
    """Runs the real pywebpush encryption + VAPID signing; only the final HTTP call is faked."""
    import base64
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    b64 = lambda b: base64.urlsafe_b64encode(b).decode().rstrip("=")
    browser_key = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    calls = []

    class R:
        status_code = 201
        text = ""
        headers: dict = {}

    def fake_post(url, data=None, headers=None, timeout=None, **kw):
        calls.append((url, data, headers))
        return R()

    import pywebpush
    monkeypatch.setattr(pywebpush.requests, "post", fake_post)
    admin_tok, st = _class_with_student(client)
    client.post("/api/push/subscribe", json={"endpoint": "https://fcm.googleapis.com/fcm/send/abc",
                                             "keys": {"p256dh": b64(browser_key), "auth": b64(b"0123456789abcdef")}}, headers=h(st))
    assert client.post("/api/push/test", headers=h(st)).json() == {"sent": 1}
    url, data, headers = calls[0]
    assert url == "https://fcm.googleapis.com/fcm/send/abc"
    assert headers["content-encoding"] == "aes128gcm" and "vapid" in headers["authorization"].lower()
    assert b"funzionano" not in data  # the content travels encrypted


# --------------------------------------------------------------------------- random draw
def test_draw_only_admins_and_numbers(client):
    admin_tok, st = _class_with_student(client)
    assert client.post("/api/draw", json={}, headers=h(st)).status_code == 403
    d = lambda **kw: client.post("/api/draw", json=kw, headers=h(admin_tok))
    one = d(min=1, max=90).json()["draw"]["items"]
    assert len(one) == 1 and 1 <= one[0] <= 90
    five = d(min=1, max=5, count=5).json()["draw"]["items"]
    assert sorted(five) == [1, 2, 3, 4, 5]                      # no repeats
    assert d(min=1, max=5, count=6).status_code == 400
    rep = d(min=1, max=2, count=50, unique=False).json()["draw"]["items"]
    assert len(rep) == 50 and set(rep) <= {1, 2}
    assert d(min=10, max=1).status_code == 400
    g = d(mode="groups", min=1, max=10, group_by="count", group_value=3).json()["draw"]["groups"]
    assert [len(x) for x in g] == [4, 3, 3] and sorted(sum(g, [])) == list(range(1, 11))
    g = d(mode="groups", min=1, max=10, group_by="size", group_value=4).json()["draw"]["groups"]
    assert [len(x) for x in g] == [4, 4, 2] and sorted(sum(g, [])) == list(range(1, 11))
    assert d(mode="groups", min=1, max=5000, group_value=2).status_code == 400
    hist = client.get("/api/draws", headers=h(admin_tok)).json()["draws"]
    assert len(hist) == 5 and hist[0]["summary"].startswith("Numeri da 1 a 10")


def test_draw_names_and_randomness(client):
    admin_tok, invite = setup_class(client)
    ids = []
    for i in range(6):
        r = reg(client, f"stud{i}", invite, name=f"S{i}", surname="X").json()
        ids.append(r["user"]["id"])
    d = lambda **kw: client.post("/api/draw", json=kw, headers=h(admin_tok))
    allnames = d(source="names", count=7).json()["draw"]["items"]
    assert sorted(allnames) == sorted([f"S{i} X" for i in range(6)] + ["Mario Rossi"])
    only = d(source="names", count=2, user_ids=ids[:2]).json()["draw"]["items"]
    assert set(only) == {"S0 X", "S1 X"}                      # absentees excluded
    assert d(source="names", count=3, user_ids=ids[:2]).status_code == 400
    g = d(source="names", mode="groups", group_by="size", group_value=3, user_ids=ids).json()["draw"]["groups"]
    assert [len(x) for x in g] == [3, 3]
    # it really changes: 30 draws of 1..1000 are not all identical
    seen = {d(min=1, max=1000).json()["draw"]["items"][0] for _ in range(30)}
    assert len(seen) > 20


# --------------------------------------------------------------------------- rimozione persone
def test_admin_removes_member(client):
    admin_tok, invite = setup_class(client)
    a = reg(client, "stud_a", invite, name="Anna").json()
    b = reg(client, "stud_b", invite, name="Bruno").json()
    r2 = reg(client, "rappr2", "RAPPR-TEST").json()
    ta, tb = a["access_token"], b["access_token"]
    aid, bid = a["user"]["id"], b["user"]["id"]
    award = client.get("/api/awards", headers=h(admin_tok)).json()["awards"][0]["id"]
    for tok, cand in ((ta, bid), (tb, aid)):
        assert client.post(f"/api/awards/{award}/vote", json={"candidate_id": cand}, headers=h(tok)).status_code == 200
        assert client.post("/api/scores", json={"score": 5, "game": "volo"}, headers=h(tok)).status_code == 200
    client.post("/api/push/subscribe", json=_fake_sub(7), headers=h(ta))
    client.post("/api/messages", json={"text": "ciao da Anna"}, headers=h(ta))
    poll = client.post("/api/polls", json={"question": "Gita?", "options": ["Roma", "Napoli"], "public": True}, headers=h(admin_tok)).json()["poll"]
    client.post(f"/api/polls/{poll['id']}/vote", json={"option_index": 0}, headers=h(ta))

    # uno studente non può, e i rappresentanti non si tolgono tra loro né da soli
    me = client.get("/api/auth/me", headers=h(admin_tok)).json()["user"]["id"]
    assert client.delete(f"/api/users/{aid}", headers=h(tb)).status_code == 403
    assert client.delete(f"/api/users/{r2['user']['id']}", headers=h(admin_tok)).status_code == 403
    assert client.delete(f"/api/users/{me}", headers=h(admin_tok)).status_code == 400
    assert client.delete("/api/users/nessuno", headers=h(admin_tok)).status_code == 404

    assert client.delete(f"/api/users/{aid}", headers=h(admin_tok)).json()["deleted"] == 1
    # fuori subito, e non rientra
    assert client.get("/api/auth/me", headers=h(ta)).status_code == 401
    assert client.post("/api/auth/login", json={"username": "stud_a", "password": "password1"}).status_code == 401
    assert aid not in [u["id"] for u in client.get("/api/users", headers=h(tb)).json()["users"]]
    d = client.get("/api/awards", headers=h(tb)).json()
    assert d["awards"][0]["total"] == 0 and aid not in [m["id"] for m in d["members"]]
    assert [s["user_id"] for s in client.get("/api/scores?game=volo", headers=h(tb)).json()["leaderboard"]] == [bid]
    # chat e sondaggi continuano a funzionare
    assert "ciao da Anna" in client.get("/api/messages", headers=h(tb)).text
    assert client.get("/api/polls", headers=h(tb)).status_code == 200
    # col codice nuovo, quello vecchio non vale più
    new = client.post("/api/class/invite/regenerate", headers=h(admin_tok)).json()["invite_code"]
    assert reg(client, "stud_a", invite).status_code == 400
    assert reg(client, "stud_a", new).status_code == 200
