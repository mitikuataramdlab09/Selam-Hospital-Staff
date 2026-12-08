import asyncio
import json
from datetime import datetime, timezone
from typing import Any, Dict, List
import threading


class RealtimeEventBus:
    """In-process pub/sub bus for real-time Owner dashboard Server-Sent Events (SSE)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: List[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = []

    def subscribe(self, loop: asyncio.AbstractEventLoop) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=100)
        with self._lock:
            self._subscribers.append((loop, queue))
        return queue

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        with self._lock:
            self._subscribers = [(lp, q) for (lp, q) in self._subscribers if q is not queue]

    def publish(self, event_type: str, payload: Dict[str, Any]) -> None:
        event = {
            "event_type": event_type,
            "timestamp_utc": datetime.now(timezone.utc).isoformat(),
            "payload": payload,
        }
        serialized = json.dumps(event, default=str)
        with self._lock:
            subscribers = list(self._subscribers)

        for loop, queue in subscribers:
            try:
                if loop.is_running():
                    loop.call_soon_threadsafe(self._put_nowait_drop_oldest, queue, serialized)
            except RuntimeError:
                pass

    @staticmethod
    def _put_nowait_drop_oldest(queue: asyncio.Queue, item: str) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(item)
        except asyncio.QueueFull:
            pass


realtime_bus = RealtimeEventBus()
