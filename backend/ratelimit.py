import math
import time
from collections import deque
from threading import Lock

from fastapi import HTTPException, status


# Counts attempts per key (an IP or an email) over a sliding window, in memory.
# Counts reset on restart, and each worker process keeps its own.
class RateLimiter:
    def __init__(self, limit: int, window_seconds: int):
        self.limit = limit
        self.window = window_seconds
        self.attempts: dict[str, deque[float]] = {}
        self.lock = Lock()   # sync endpoints run in a thread pool

    def _recent(self, key: str, now: float) -> deque[float] | None:
        times = self.attempts.get(key)
        while times and times[0] <= now - self.window:
            times.popleft()
        if times is not None and not times:
            del self.attempts[key]
            return None
        return times

    # Refuse with 429 if any of the keys is at its limit
    def check(self, *keys: str):
        now = time.monotonic()
        with self.lock:
            for key in keys:
                times = self._recent(key, now)
                if times and len(times) >= self.limit:
                    wait = math.ceil(times[0] + self.window - now)
                    raise HTTPException(
                        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                        detail=f"Too many attempts. Try again in {math.ceil(wait / 60)} minute(s).",
                        headers={"Retry-After": str(wait)},
                    )

    def hit(self, *keys: str):
        now = time.monotonic()
        with self.lock:
            # Forget idle keys now and then, so the table can't grow without bound
            if len(self.attempts) > 10_000:
                for key in list(self.attempts):
                    self._recent(key, now)
            for key in keys:
                self.attempts.setdefault(key, deque()).append(now)

    def reset(self, key: str):
        with self.lock:
            self.attempts.pop(key, None)


# Failed logins: 5 per account and 20 per IP every 15 minutes
login_failures_by_email = RateLimiter(limit=5, window_seconds=15 * 60)
login_failures_by_ip = RateLimiter(limit=20, window_seconds=15 * 60)
# Sign-ups (each one hashes a password, which is deliberately slow): 10 per IP an hour
signups_by_ip = RateLimiter(limit=10, window_seconds=60 * 60)
