#!/bin/sh
set -e
python3 -m uvicorn app:app --app-dir /app/server --host 127.0.0.1 --port 8000 &
UVICORN_PID=$!
nginx -g 'daemon off;' &
NGINX_PID=$!
trap 'kill $UVICORN_PID $NGINX_PID 2>/dev/null || true; wait 2>/dev/null || true' TERM INT
while kill -0 "$UVICORN_PID" 2>/dev/null && kill -0 "$NGINX_PID" 2>/dev/null; do
  sleep 5
done
kill $UVICORN_PID $NGINX_PID 2>/dev/null || true
