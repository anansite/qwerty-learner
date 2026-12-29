FROM node:20 AS build

WORKDIR /app

COPY package.json yarn.lock .yarnrc ./
RUN yarn install --frozen-lockfile

COPY . .
RUN NODE_OPTIONS=--max-old-space-size=4096 yarn build
# 源码目录的权限可能只允许所有者读取，nginx 会因此读不到词库
RUN chmod -R a+rX build

# Nginx 静态页面 + /api/ 反代到同容器 FastAPI
# 用 alpine + apk nginx 而非 nginx:alpine，避免继承其 EXPOSE 80 声明
FROM alpine:3.21
RUN apk add --no-cache nginx python3 py3-pip \
 && rm -f /etc/nginx/http.d/default.conf \
 && mkdir -p /run/nginx
COPY server/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --break-system-packages -r /tmp/requirements.txt \
 && rm -f /tmp/requirements.txt
COPY ./public/default.conf /etc/nginx/http.d/default.conf
COPY --from=build /app/build /app
COPY server /app/server
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
EXPOSE 5173
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
