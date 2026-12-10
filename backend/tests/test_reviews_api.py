"""AC-5: proposed review API contract; these fail until reviews are implemented.

Assumed contract (no review implementation/spec exists yet):
POST /api/products/{id}/reviews with {rating: 1..5, comment: str} creates
one review per buyer/product after an order containing that product; GET on the
same path lists reviews publicly. Duplicate -> 409, no purchase -> 403.
An order with status pending counts as a purchase because payment is optional.
"""

import pytest


def purchased_product(client, make_user, make_product):
    product = make_product()
    user, headers = make_user()
    added = client.post(
        "/api/cart/items", json={"product_id": product["id"]}, headers=headers
    )
    assert added.status_code == 200, added.text
    ordered = client.post("/api/orders/", json={}, headers=headers)
    assert ordered.status_code == 201, ordered.text
    return product, user, headers


@pytest.mark.parametrize("rating", [1, 5])
def test_ac5_purchaser_can_review_product_and_reviews_are_public(client, make_user, make_product, rating):
    product, user, headers = purchased_product(client, make_user, make_product)
    url = f"/api/products/{product['id']}/reviews"
    created = client.post(url, json={"rating": rating, "comment": "Great widget"}, headers=headers)
    assert created.status_code == 201, created.text
    assert created.json()["rating"] == rating
    assert created.json()["comment"] == "Great widget"
    assert created.json()["product_id"] == product["id"]
    assert created.json()["user_id"] == user["id"]
    listed = client.get(url)
    assert listed.status_code == 200
    assert [review["id"] for review in listed.json()] == [created.json()["id"]]
    assert listed.json()[0]["rating"] == rating
    assert listed.json()[0]["comment"] == "Great widget"
    assert listed.json()[0]["product_id"] == product["id"]
    assert listed.json()[0]["user_id"] == user["id"]


def test_ac5_review_requires_authentication(client, make_product):
    product = make_product()
    response = client.post(
        f"/api/products/{product['id']}/reviews", json={"rating": 5, "comment": "Hi"}
    )
    assert response.status_code == 401


def test_ac5_review_of_missing_product_is_404(client, make_user):
    _, headers = make_user()
    response = client.post(
        "/api/products/999999/reviews",
        json={"rating": 5, "comment": "Hi"}, headers=headers,
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "Product not found"


def test_ac5_review_without_purchase_is_rejected_and_not_stored(client, make_user, make_product):
    product = make_product()
    other_product = make_product(name="Different purchased product")
    _, headers = make_user()
    assert client.post(
        "/api/cart/items", json={"product_id": other_product["id"]}, headers=headers
    ).status_code == 200
    assert client.post("/api/orders/", json={}, headers=headers).status_code == 201
    url = f"/api/products/{product['id']}/reviews"
    response = client.post(url, json={"rating": 5, "comment": "Not purchased"}, headers=headers)
    assert response.status_code == 403
    assert client.get(url).json() == []


def test_ac5_duplicate_review_is_rejected_and_first_one_remains(client, make_user, make_product):
    product, _, headers = purchased_product(client, make_user, make_product)
    url = f"/api/products/{product['id']}/reviews"
    first = client.post(url, json={"rating": 4, "comment": "Original"}, headers=headers)
    assert first.status_code == 201, first.text
    duplicate = client.post(url, json={"rating": 1, "comment": "Duplicate"}, headers=headers)
    assert duplicate.status_code == 409
    listed = client.get(url)
    assert listed.status_code == 200
    assert [(review["rating"], review["comment"]) for review in listed.json()] == [
        (4, "Original")
    ]


@pytest.mark.parametrize("rating", [0, 6])
def test_ac5_rating_outside_one_to_five_is_rejected(client, make_user, make_product, rating):
    product, _, headers = purchased_product(client, make_user, make_product)
    url = f"/api/products/{product['id']}/reviews"
    response = client.post(url, json={"rating": rating, "comment": "Invalid"}, headers=headers)
    assert response.status_code == 422
    listed = client.get(url)
    assert listed.status_code == 200
    assert listed.json() == []
