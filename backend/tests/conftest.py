"""Disposable database and API-only test data for the shop backend."""

import os
import sys
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

# main.py creates tables at import time. Never let that import use a developer's .env.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_bootstrap_db = tempfile.TemporaryDirectory(prefix="qe-shop-bootstrap-")
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_bootstrap_db.name) / 'bootstrap.db'}"
os.environ["SECRET_KEY"] = "local-test-key-not-for-real-accounts"

from app.database import Base, get_db  # noqa: E402
from app.models import User  # noqa: E402
from main import app  # noqa: E402


@pytest.fixture
def db_session(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'shop.db'}", connect_args={"check_same_thread": False}
    )
    @event.listens_for(engine, "connect")
    def enforce_foreign_keys(connection, _):
        cursor = connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    Base.metadata.create_all(bind=engine)
    sessions = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    try:
        yield sessions
    finally:
        engine.dispose()


@pytest.fixture
def client(db_session):
    def override_db():
        session = db_session()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_db
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()


@pytest.fixture
def make_user(client, db_session):
    def create(label="buyer", admin=False):
        email = f"{label}@example.com"
        password = "Test-only-password-123"
        response = client.post(
            "/api/auth/register",
            json={"email": email, "username": label, "password": password},
        )
        assert response.status_code == 201, response.text
        user = response.json()
        if admin:
            # No public admin registration API; modify only this disposable test DB.
            with db_session() as session:
                db_user = session.get(User, user["id"])
                db_user.is_admin = True
                session.commit()
        login = client.post("/api/auth/login", json={"email": email, "password": password})
        assert login.status_code == 200, login.text
        return user, {"Authorization": f"Bearer {login.json()['access_token']}"}

    return create


@pytest.fixture
def make_product(client, make_user):
    _, admin_headers = make_user("product_admin", admin=True)

    def create(**fields):
        payload = {"name": "Fixture widget", "price": 12.5, "stock": 5, **fields}
        response = client.post("/api/products/", json=payload, headers=admin_headers)
        assert response.status_code == 201, response.text
        return response.json()

    return create
