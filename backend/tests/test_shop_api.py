"""AC-1 through AC-4: auth, products, cart, and order API contracts."""

import pytest


def test_ac1_register_login_and_profile_hide_password(client, make_user):
    user, headers = make_user()
    assert user["email"] == "buyer@example.com"
    assert user["is_admin"] is False
    assert isinstance(user["id"], int)
    assert "password" not in user and "hashed_password" not in user
    profile = client.get("/api/auth/me", headers=headers)
    assert profile.status_code == 200
    assert profile.json()["id"] == user["id"]
    assert "password" not in profile.json()
    assert "hashed_password" not in profile.json()


@pytest.mark.parametrize("credentials", [
    {"email": "missing@example.com", "password": "wrong"},
    {"email": "buyer@example.com", "password": "wrong"},
])
def test_ac1_login_rejects_invalid_credentials(client, make_user, credentials):
    make_user()
    response = client.post("/api/auth/login", json=credentials)
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid credentials"


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer invalid-token"}])
def test_ac1_profile_requires_valid_token(client, headers):
    response = client.get("/api/auth/me", headers=headers)
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"


def test_ac1_duplicate_email_and_username_are_rejected(client, make_user):
    make_user()
    for payload, detail in [
        ({"email": "buyer@example.com", "username": "another"}, "Email already registered"),
        ({"email": "another@example.com", "username": "buyer"}, "Username already taken"),
    ]:
        response = client.post(
            "/api/auth/register", json={**payload, "password": "Test-only-password-123"}
        )
        assert response.status_code == 400
        assert response.json()["detail"] == detail


def test_ac1_invalid_registration_email_is_rejected(client):
    response = client.post(
        "/api/auth/register",
        json={"email": "not-an-email", "username": "buyer", "password": "test"},
    )
    assert response.status_code == 422


def test_ac2_public_catalog_filters_and_missing_product(client, make_product):
    widget = make_product(name="Blue widget", category="tools")
    make_product(name="Red widget", category="decor")
    response = client.get("/api/products/", params={"category": "tools", "search": "BLUE"})
    assert response.status_code == 200
    assert [item["id"] for item in response.json()] == [widget["id"]]
    assert client.get(f"/api/products/{widget['id']}").json()["name"] == "Blue widget"
    missing = client.get("/api/products/999999")
    assert missing.status_code == 404
    assert missing.json()["detail"] == "Product not found"


def test_ac2_admin_product_lifecycle_and_authorization(client, make_user):
    _, buyer = make_user()
    _, admin = make_user("admin", admin=True)
    payload = {"name": "A widget", "price": 9.5, "stock": 1}
    assert client.post("/api/products/", json=payload).status_code == 401
    assert client.post("/api/products/", json=payload, headers=buyer).status_code == 403
    created = client.post("/api/products/", json=payload, headers=admin)
    assert created.status_code == 201
    product_id = created.json()["id"]
    for rejected_headers, expected_status in [({}, 401), (buyer, 403)]:
        assert client.put(
            f"/api/products/{product_id}", json={"stock": 9}, headers=rejected_headers
        ).status_code == expected_status
        assert client.delete(
            f"/api/products/{product_id}", headers=rejected_headers
        ).status_code == expected_status
    assert client.get(f"/api/products/{product_id}").json()["stock"] == 1
    updated = client.put(
        f"/api/products/{product_id}", json={"stock": 0}, headers=admin
    )
    assert updated.status_code == 200
    assert client.get(f"/api/products/{product_id}").json()["stock"] == 0
    assert client.delete(f"/api/products/{product_id}", headers=admin).status_code == 204
    assert client.get(f"/api/products/{product_id}").status_code == 404
    assert client.put(f"/api/products/{product_id}", json={"stock": 1}, headers=admin).status_code == 404
    assert client.delete(f"/api/products/{product_id}", headers=admin).status_code == 404


@pytest.mark.parametrize("field,value", [("price", 0), ("price", -1), ("stock", -1)])
def test_ac2_product_rejects_out_of_range_values(client, make_user, field, value):
    _, admin = make_user("admin", admin=True)
    response = client.post(
        "/api/products/", json={"name": "Invalid", "price": 1, "stock": 0, field: value},
        headers=admin,
    )
    assert response.status_code == 422
    assert client.get("/api/products/").json() == []


@pytest.mark.parametrize("field,value", [("price", 0), ("stock", -1)])
def test_ac2_product_update_rejects_out_of_range_values(
    client, make_user, make_product, field, value
):
    product = make_product()
    _, admin = make_user("update_admin", admin=True)
    response = client.put(
        f"/api/products/{product['id']}", json={field: value}, headers=admin
    )
    assert response.status_code == 422
    assert client.get(f"/api/products/{product['id']}").json()[field] == product[field]


def test_ac3_cart_lifecycle_and_stock_boundaries(client, make_user, make_product):
    product = make_product(stock=2)
    user, headers = make_user()
    empty = client.get("/api/cart/", headers=headers)
    assert empty.status_code == 200
    assert empty.json()["user_id"] == user["id"]
    assert empty.json()["items"] == []
    added = client.post(
        "/api/cart/items", json={"product_id": product["id"], "quantity": 1}, headers=headers
    )
    assert added.status_code == 200
    item = added.json()["items"][0]
    assert item["quantity"] == 1
    assert item["product_id"] == product["id"]
    updated = client.put(f"/api/cart/items/{item['id']}", json={"quantity": 2}, headers=headers)
    assert updated.status_code == 200
    assert updated.json()["items"][0]["quantity"] == 2
    assert client.put(
        f"/api/cart/items/{item['id']}", json={"quantity": 3}, headers=headers
    ).status_code == 400
    assert client.get("/api/cart/", headers=headers).json()["items"][0]["quantity"] == 2
    removed = client.delete(f"/api/cart/items/{item['id']}", headers=headers)
    assert removed.status_code == 200
    assert removed.json()["items"] == []
    assert client.post(
        "/api/cart/items", json={"product_id": product["id"]}, headers=headers
    ).status_code == 200
    assert client.delete("/api/cart/", headers=headers).status_code == 204
    assert client.get("/api/cart/", headers=headers).json()["items"] == []


def test_ac3_cart_rejects_unauthorized_unknown_and_invalid_items(client, make_user, make_product):
    product = make_product(stock=1)
    _, headers = make_user()
    assert client.get("/api/cart/").status_code == 401
    assert client.post("/api/cart/items", json={"product_id": product["id"]}).status_code == 401
    assert client.post("/api/cart/items", json={"product_id": 999999}, headers=headers).status_code == 404
    assert client.post(
        "/api/cart/items", json={"product_id": product["id"], "quantity": 2}, headers=headers
    ).status_code == 400
    assert client.post(
        "/api/cart/items", json={"product_id": product["id"], "quantity": 0}, headers=headers
    ).status_code == 422
    assert client.get("/api/cart/", headers=headers).json()["items"] == []
    assert client.put("/api/cart/items/999999", json={"quantity": 1}, headers=headers).status_code == 404
    assert client.delete("/api/cart/items/999999", headers=headers).status_code == 404


def test_ac3_cart_items_belong_only_to_owner(client, make_user, make_product):
    product = make_product()
    _, owner = make_user()
    _, other = make_user("other")
    item = client.post(
        "/api/cart/items", json={"product_id": product["id"]}, headers=owner
    ).json()["items"][0]
    assert client.put(
        f"/api/cart/items/{item['id']}", json={"quantity": 2}, headers=other
    ).status_code == 404
    assert client.delete(f"/api/cart/items/{item['id']}", headers=other).status_code == 404
    assert client.get("/api/cart/", headers=owner).json()["items"][0]["quantity"] == 1
    assert client.get("/api/cart/", headers=other).json()["items"] == []


def test_ac3_repeated_cart_additions_cannot_exceed_stock(client, make_user, make_product):
    product = make_product(stock=2)
    _, headers = make_user()
    first = client.post(
        "/api/cart/items", json={"product_id": product["id"], "quantity": 2}, headers=headers
    )
    assert first.status_code == 200
    extra = client.post(
        "/api/cart/items", json={"product_id": product["id"], "quantity": 1}, headers=headers
    )
    assert extra.status_code == 400
    assert client.get("/api/cart/", headers=headers).json()["items"][0]["quantity"] == 2


def test_ac4_order_checkout_changes_inventory_and_preserves_ownership(client, make_user, make_product):
    product = make_product(price=12.5, stock=3)
    owner, headers = make_user()
    _, other = make_user("other")
    assert client.post("/api/orders/", json={}, headers=headers).status_code == 400
    assert client.post("/api/orders/", json={}).status_code == 401
    client.post(
        "/api/cart/items", json={"product_id": product["id"], "quantity": 2}, headers=headers
    )
    response = client.post("/api/orders/", json={}, headers=headers)
    assert response.status_code == 201, response.text
    order = response.json()
    assert order["user_id"] == owner["id"]
    assert order["status"] == "pending"
    assert order["total_amount"] == pytest.approx(25.0)
    assert [(item["product_id"], item["quantity"], item["price"]) for item in order["items"]] == [
        (product["id"], 2, 12.5)
    ]
    assert client.get(f"/api/products/{product['id']}").json()["stock"] == 1
    assert client.get("/api/cart/", headers=headers).json()["items"] == []
    assert [item["id"] for item in client.get("/api/orders/", headers=headers).json()] == [order["id"]]
    assert client.get(f"/api/orders/{order['id']}", headers=headers).status_code == 200
    assert client.get(f"/api/orders/{order['id']}", headers=other).status_code == 404
    assert client.get("/api/orders/", headers=other).json() == []
    assert client.get("/api/orders/999999", headers=headers).status_code == 404
    assert client.post("/api/orders/", json={}, headers=headers).status_code == 400


def test_ac4_admin_order_list_is_restricted(client, make_user):
    _, buyer = make_user()
    _, admin = make_user("admin", admin=True)
    assert client.get("/api/orders/").status_code == 401
    assert client.get("/api/orders/admin/all", headers=buyer).status_code == 403
    response = client.get("/api/orders/admin/all", headers=admin)
    assert response.status_code == 200
    assert response.json() == []


def test_ac4_admin_sees_all_orders_but_buyers_only_their_own(client, make_product, make_user):
    product = make_product(stock=2)
    _, first = make_user()
    _, second = make_user("other")
    _, admin = make_user("orders_admin", admin=True)
    orders = []
    for headers in (first, second):
        assert client.post(
            "/api/cart/items", json={"product_id": product["id"]}, headers=headers
        ).status_code == 200
        created = client.post("/api/orders/", json={}, headers=headers)
        assert created.status_code == 201, created.text
        orders.append(created.json()["id"])
    assert {order["id"] for order in client.get("/api/orders/admin/all", headers=admin).json()} == set(orders)
    assert [order["id"] for order in client.get("/api/orders/", headers=first).json()] == [orders[0]]
    assert [order["id"] for order in client.get("/api/orders/", headers=second).json()] == [orders[1]]


def test_ac4_payment_failure_leaves_order_cart_and_stock_unchanged(
    client, make_user, make_product, monkeypatch
):
    from app.routes import orders

    def reject_payment(amount, payment_method_id):
        assert amount == 1250
        assert payment_method_id == "test-decline"
        raise ValueError("Test payment declined")

    monkeypatch.setattr(orders, "create_payment_intent", reject_payment)
    product = make_product(stock=2)
    _, buyer = make_user()
    assert client.post(
        "/api/cart/items", json={"product_id": product["id"]}, headers=buyer
    ).status_code == 200
    response = client.post(
        "/api/orders/", json={"payment_method_id": "test-decline"}, headers=buyer
    )
    assert response.status_code == 400
    assert client.get("/api/orders/", headers=buyer).json() == []
    assert client.get("/api/cart/", headers=buyer).json()["items"][0]["quantity"] == 1
    assert client.get(f"/api/products/{product['id']}").json()["stock"] == 2


def test_ac4_checkout_rejects_stock_reduced_after_cart_add(client, make_user, make_product):
    product = make_product(stock=2)
    _, buyer = make_user()
    _, admin = make_user("stock_admin", admin=True)
    added = client.post(
        "/api/cart/items", json={"product_id": product["id"], "quantity": 2}, headers=buyer
    )
    assert added.status_code == 200
    reduced = client.put(
        f"/api/products/{product['id']}", json={"stock": 1}, headers=admin
    )
    assert reduced.status_code == 200
    rejected = client.post("/api/orders/", json={}, headers=buyer)
    assert rejected.status_code == 400
    assert client.get("/api/orders/", headers=buyer).json() == []
    assert client.get("/api/cart/", headers=buyer).json()["items"][0]["quantity"] == 2
    assert client.get(f"/api/products/{product['id']}").json()["stock"] == 1
