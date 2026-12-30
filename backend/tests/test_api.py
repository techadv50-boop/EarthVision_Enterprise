"""Backend test suite."""

import pytest


@pytest.mark.asyncio
async def test_health_check(client):
    response = await client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"
    assert "SatPass" in data["app"]


@pytest.mark.asyncio
async def test_login(client):
    response = await client.post(
        "/api/v1/auth/login",
        json={"username": "demo", "password": "Demo@123456"},
    )
    assert response.status_code == 200
    data = response.json()
    assert "access_token" in data
    assert "refresh_token" in data


@pytest.mark.asyncio
async def test_operator_login_and_master_reset(client):
    login = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "pak123"},
    )
    assert login.status_code == 200, login.text
    assert "access_token" in login.json()

    bad = await client.post(
        "/api/v1/auth/reset-password",
        json={
            "email": "operator@satpass.xdgen.com",
            "master_password": "wrong",
            "new_password": "newpass1",
        },
    )
    assert bad.status_code == 401

    reset = await client.post(
        "/api/v1/auth/reset-password",
        json={
            "email": "operator@satpass.xdgen.com",
            "master_password": "NTZHSS",
            "new_password": "newpass1",
        },
    )
    assert reset.status_code == 200, reset.text

    old = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "pak123"},
    )
    assert old.status_code == 401

    fresh = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "newpass1"},
    )
    assert fresh.status_code == 200

    restore = await client.post(
        "/api/v1/auth/reset-password",
        json={
            "email": "operator@satpass.xdgen.com",
            "master_password": "NTZHSS",
            "new_password": "pak123",
        },
    )
    assert restore.status_code == 200


def _bearer(response) -> dict[str, str]:
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.mark.asyncio
async def test_user_role_cannot_list_journals_but_can_open_manuscripts(client):
    registered = await client.post(
        "/api/v1/auth/register",
        json={
            "email": "writer@example.com",
            "username": "writer",
            "password": "Writer@123456",
            "full_name": "Manuscript Writer",
        },
    )
    assert registered.status_code == 201, registered.text
    assert registered.json()["roles"] == ["user"]
    assert registered.json()["is_superuser"] is False
    assert registered.json()["access_status"] == "pending"
    assert registered.json()["is_active"] is False

    pending_login = await client.post(
        "/api/v1/auth/login",
        json={"username": "writer", "password": "Writer@123456"},
    )
    assert pending_login.status_code == 403
    assert "pending" in pending_login.json()["detail"].lower()

    operator = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "pak123"},
    )
    admin_headers = _bearer(operator)
    uid = registered.json()["id"]
    approved = await client.patch(
        f"/api/v1/admin/users/{uid}",
        headers=admin_headers,
        json={"access_status": "approved", "role": "user"},
    )
    assert approved.status_code == 200, approved.text

    login = await client.post(
        "/api/v1/auth/login",
        json={"username": "writer", "password": "Writer@123456"},
    )
    assert login.status_code == 200, login.text
    headers = _bearer(login)
    journals = await client.get("/api/v1/journals", headers=headers)
    assert journals.status_code == 403
    search = await client.get("/api/v1/archive/search", headers=headers)
    assert search.status_code == 403
    manuscripts = await client.get("/api/v1/manuscripts", headers=headers)
    assert manuscripts.status_code == 200
    users = await client.get("/api/v1/admin/users", headers=headers)
    assert users.status_code == 403


@pytest.mark.asyncio
async def test_admin_assigns_user_and_admin_roles(client):
    operator = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "pak123"},
    )
    admin_headers = _bearer(operator)
    journals = await client.get("/api/v1/journals", headers=admin_headers)
    assert journals.status_code == 200, journals.text

    created = await client.post(
        "/api/v1/auth/register",
        json={
            "email": "promote@example.com",
            "username": "promote",
            "password": "Promote@123456",
        },
    )
    uid = created.json()["id"]
    listing = await client.get("/api/v1/admin/users", headers=admin_headers)
    assert listing.status_code == 200
    assert any(row["username"] == "promote" for row in listing.json())

    promoted = await client.patch(
        f"/api/v1/admin/users/{uid}",
        headers=admin_headers,
        json={"access_status": "approved", "role": "admin"},
    )
    assert promoted.status_code == 200, promoted.text
    assert "admin" in promoted.json()["roles"]

    as_admin = await client.post(
        "/api/v1/auth/login",
        json={"username": "promote", "password": "Promote@123456"},
    )
    assert (await client.get("/api/v1/journals", headers=_bearer(as_admin))).status_code == 200

    demoted = await client.patch(
        f"/api/v1/admin/users/{uid}",
        headers=admin_headers,
        json={"role": "user"},
    )
    assert demoted.status_code == 200
    assert demoted.json()["roles"] == ["user"]

    as_user = await client.post(
        "/api/v1/auth/login",
        json={"username": "promote", "password": "Promote@123456"},
    )
    assert (await client.get("/api/v1/journals", headers=_bearer(as_user))).status_code == 403

    me = await client.get("/api/v1/auth/me", headers=admin_headers)
    self_id = me.json()["id"]
    blocked = await client.patch(
        f"/api/v1/admin/users/{self_id}",
        headers=admin_headers,
        json={"role": "user"},
    )
    assert blocked.status_code == 400


@pytest.mark.asyncio
async def test_admin_creates_user_and_can_restrict_access(client):
    operator = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "pak123"},
    )
    admin_headers = _bearer(operator)
    created = await client.post(
        "/api/v1/admin/users",
        headers=admin_headers,
        json={
            "email": "newhire@example.com",
            "username": "newhire",
            "password": "Newhire@123456",
            "full_name": "New Hire",
            "role": "user",
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["access_status"] == "approved"
    assert created.json()["roles"] == ["user"]
    uid = created.json()["id"]

    login = await client.post(
        "/api/v1/auth/login",
        json={"username": "newhire", "password": "Newhire@123456"},
    )
    assert login.status_code == 200, login.text
    assert (await client.get("/api/v1/journals", headers=_bearer(login))).status_code == 403
    assert (await client.get("/api/v1/manuscripts", headers=_bearer(login))).status_code == 200

    restricted = await client.patch(
        f"/api/v1/admin/users/{uid}",
        headers=admin_headers,
        json={"access_status": "restricted"},
    )
    assert restricted.status_code == 200
    assert restricted.json()["access_status"] == "restricted"

    blocked = await client.post(
        "/api/v1/auth/login",
        json={"username": "newhire", "password": "Newhire@123456"},
    )
    assert blocked.status_code == 403
    assert "restricted" in blocked.json()["detail"].lower()


@pytest.mark.asyncio
async def test_admin_can_add_a_user_and_set_any_password(client):
    operator = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "pak123"},
    )
    admin_headers = _bearer(operator)
    created = await client.post(
        "/api/v1/admin/users",
        headers=admin_headers,
        json={
            "email": "plain@example.com",
            "username": "plainuser",
            "password": "Plainuser@123",
            "full_name": "Plain User",
            "role": "user",
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["roles"] == ["user"]
    uid = created.json()["id"]

    first = await client.post(
        "/api/v1/auth/login",
        json={"username": "plainuser", "password": "Plainuser@123"},
    )
    assert first.status_code == 200, first.text

    changed = await client.patch(
        f"/api/v1/admin/users/{uid}",
        headers=admin_headers,
        json={"password": "AnotherPass99"},
    )
    assert changed.status_code == 200, changed.text
    assert "password" not in changed.json()

    old = await client.post(
        "/api/v1/auth/login",
        json={"username": "plainuser", "password": "Plainuser@123"},
    )
    assert old.status_code == 401
    new = await client.post(
        "/api/v1/auth/login",
        json={"username": "plainuser", "password": "AnotherPass99"},
    )
    assert new.status_code == 200, new.text


@pytest.mark.asyncio
async def test_login_accepts_username_or_email(client):
    operator = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "pak123"},
    )
    created = await client.post(
        "/api/v1/admin/users",
        headers=_bearer(operator),
        json={
            "email": "PNSSS@Example.com",
            "username": "PNSSS",
            "password": "PnsssPass99",
            "full_name": "PNSSS",
            "role": "user",
        },
    )
    assert created.status_code == 201, created.text
    for ident in ("PNSSS", "pnsss", "PNSSS@Example.com", "pnsss@example.com"):
        login = await client.post(
            "/api/v1/auth/login",
            json={"username": ident, "password": "PnsssPass99"},
        )
        assert login.status_code == 200, f"{ident}: {login.text}"


@pytest.mark.asyncio
async def test_admin_can_delete_another_account_but_not_self(client):
    operator = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "pak123"},
    )
    admin_headers = _bearer(operator)
    created = await client.post(
        "/api/v1/admin/users",
        headers=admin_headers,
        json={
            "email": "gone@example.com",
            "username": "goneuser",
            "password": "Goneuser@123",
            "full_name": "Gone User",
            "role": "user",
        },
    )
    assert created.status_code == 201, created.text
    uid = created.json()["id"]

    removed = await client.delete(f"/api/v1/admin/users/{uid}", headers=admin_headers)
    assert removed.status_code == 204, removed.text

    gone = await client.post(
        "/api/v1/auth/login",
        json={"username": "goneuser", "password": "Goneuser@123"},
    )
    assert gone.status_code == 401

    listing = await client.get("/api/v1/admin/users", headers=admin_headers)
    assert listing.status_code == 200
    assert all(row["username"] != "goneuser" for row in listing.json())

    me = await client.get("/api/v1/auth/me", headers=admin_headers)
    assert me.status_code == 200
    self_delete = await client.delete(f"/api/v1/admin/users/{me.json()['id']}", headers=admin_headers)
    assert self_delete.status_code == 400


@pytest.mark.asyncio
async def test_admin_can_block_satpass_functions(client):
    operator = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator@satpass.xdgen.com", "password": "pak123"},
    )
    admin_headers = _bearer(operator)
    created = await client.post(
        "/api/v1/admin/users",
        headers=admin_headers,
        json={
            "email": "blocked@example.com",
            "username": "blockeduser",
            "password": "Blocked@123456",
            "full_name": "Blocked User",
            "role": "user",
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["blocked_features"] == []
    uid = created.json()["id"]

    blocked = await client.patch(
        f"/api/v1/admin/users/{uid}",
        headers=admin_headers,
        json={"blocked_features": ["predict", "watch", "predict"]},
    )
    assert blocked.status_code == 200, blocked.text
    assert blocked.json()["blocked_features"] == ["predict", "watch"]

    login = await client.post(
        "/api/v1/auth/login",
        json={"username": "blockeduser", "password": "Blocked@123456"},
    )
    me = await client.get("/api/v1/auth/me", headers=_bearer(login))
    assert me.status_code == 200
    assert me.json()["blocked_features"] == ["predict", "watch"]

    unknown = await client.patch(
        f"/api/v1/admin/users/{uid}",
        headers=admin_headers,
        json={"blocked_features": ["radar"]},
    )
    assert unknown.status_code == 400

    self_id = (await client.get("/api/v1/auth/me", headers=admin_headers)).json()["id"]
    own = await client.patch(
        f"/api/v1/admin/users/{self_id}",
        headers=admin_headers,
        json={"blocked_features": ["track"]},
    )
    assert own.status_code == 400

