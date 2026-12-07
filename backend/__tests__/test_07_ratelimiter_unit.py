"""FUNCTION: the in-memory sliding-window RateLimiter, tested on its own with a fake clock."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import ratelimit
from ratelimit import RateLimiter


@pytest.fixture
def clock(monkeypatch):
    now = {"t": 1000.0}
    monkeypatch.setattr(ratelimit, "time", SimpleNamespace(monotonic=lambda: now["t"]))
    return now


def test_allows_up_to_the_limit_then_blocks(clock):
    rl = RateLimiter(limit=3, window_seconds=60)
    for _ in range(3):
        rl.check("k")
        rl.hit("k")
    with pytest.raises(HTTPException) as err:
        rl.check("k")
    assert err.value.status_code == 429


def test_check_alone_never_counts(clock):
    rl = RateLimiter(limit=1, window_seconds=60)
    for _ in range(10):
        rl.check("k")


def test_retry_after_counts_down_from_the_oldest_hit(clock):
    rl = RateLimiter(limit=1, window_seconds=900)
    rl.hit("k")
    with pytest.raises(HTTPException) as err:
        rl.check("k")
    assert err.value.headers["Retry-After"] == "900"
    assert "15 minute(s)" in err.value.detail
    clock["t"] += 300
    with pytest.raises(HTTPException) as err:
        rl.check("k")
    assert err.value.headers["Retry-After"] == "600"
    assert "10 minute(s)" in err.value.detail


def test_window_expiry_frees_the_key(clock):
    rl = RateLimiter(limit=1, window_seconds=60)
    rl.hit("k")
    clock["t"] += 60
    rl.check("k")


def test_sliding_window_only_forgets_old_hits(clock):
    rl = RateLimiter(limit=2, window_seconds=60)
    rl.hit("k"); clock["t"] += 40
    rl.hit("k"); clock["t"] += 30     # the first hit has aged out, the second has not
    rl.check("k")
    rl.hit("k")
    with pytest.raises(HTTPException):
        rl.check("k")


def test_keys_are_independent(clock):
    rl = RateLimiter(limit=1, window_seconds=60)
    rl.hit("a")
    rl.check("b")


def test_check_blocks_if_any_of_several_keys_is_full(clock):
    rl = RateLimiter(limit=1, window_seconds=60)
    rl.hit("a")
    with pytest.raises(HTTPException):
        rl.check("b", "a")


def test_hit_counts_every_key(clock):
    rl = RateLimiter(limit=1, window_seconds=60)
    rl.hit("a", "b")
    for key in ("a", "b"):
        with pytest.raises(HTTPException):
            rl.check(key)


def test_reset_forgets_a_key(clock):
    rl = RateLimiter(limit=1, window_seconds=60)
    rl.hit("k")
    rl.reset("k")
    rl.check("k")
    rl.reset("never-seen")      # must not raise


def test_idle_keys_are_purged_so_memory_cannot_grow_forever(clock):
    rl = RateLimiter(limit=5, window_seconds=60)
    for i in range(10_001):
        rl.hit(f"k{i}")
    clock["t"] += 120
    rl.hit("fresh")             # triggers the clean-up
    assert list(rl.attempts) == ["fresh"]


def test_configured_limits():
    assert (ratelimit.login_failures_by_email.limit, ratelimit.login_failures_by_email.window) == (5, 900)
    assert (ratelimit.login_failures_by_ip.limit, ratelimit.login_failures_by_ip.window) == (20, 900)
    assert (ratelimit.signups_by_ip.limit, ratelimit.signups_by_ip.window) == (10, 3600)
