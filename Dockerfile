FROM node:20 AS build

WORKDIR /app

COPY package.json yarn.lock .yarnrc ./
RUN yarn install --frozen-lockfile

COPY . .
# 深层路由（如 /admin/users/:id/stats）直达时，相对 base 会把 /assets 解析到子路径下，故用绝对 base
RUN NODE_OPTIONS=--max-old-space-size=4096 yarn vite build --base=/
# 源码目录的权限可能只允许所有者读取，FastAPI 会因此读不到词库
RUN chmod -R a+rX build

FROM python:3.12-alpine
WORKDIR /app
COPY server/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --break-system-packages -r /tmp/requirements.txt \
 && rm -f /tmp/requirements.txt
COPY --from=build /app/build /app
COPY server /app/server
EXPOSE 5173
CMD ["uvicorn", "app:app", "--app-dir", "/app/server", "--host", "0.0.0.0", "--port", "5173"]
